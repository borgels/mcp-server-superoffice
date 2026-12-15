import { z } from 'zod/v4';
import { rowWrite, runBatch, type BatchOutcome } from '../batch.js';
import { formatUnknownError, nestedFailuresAsStatus, nestedFailureText, SuperofficeHttpError } from '../errors.js';
import { encodePathParam } from '../path-params.js';
import type { UpstreamClient } from './client.js';
import { redactInScope } from './policy.js';
import { SALE_STATUSES, TICKET_STATUSES, type SaleStatus, type TicketStatus } from './resources.js';
import { customFieldsInput } from './fields.js';
import { amountInput, idNumber, idText, isoDateInput, localDateTimeInput, recordId, record, text } from './values.js';

/**
 * Changes. A new record is posted as the fields given (SuperOffice fills in its own defaults); a change is a JSON Patch
 * (RFC 6902) of only the fields given, sent with PATCH as SuperOffice's REST API documents for its entities, so a
 * colleague's change to another field at the same time is kept, and a change costs one request. Only a change of a
 * phone, e-mail or web address reads the record first, to know whether there is a first one to replace. Nothing here
 * deletes a company, a person, a sale, a project or a request, and nothing touches users, roles, lists or settings
 * (the client refuses every other write, see ALLOWED_WRITES). The only delete is of a planned follow-up that is not
 * done and has no other participants, checked right before the delete.
 */

const shortText = (max: number) => z.string().trim().min(1).max(max);

// ---- Addresses ----------------------------------------------------------------------------------------------------

/** A postal or street address, as SuperOffice structures it. Only the parts given are set. */
export const addressInput = z
  .strictObject({
    address1: z.string().trim().max(200).optional().describe('First address line.'),
    address2: z.string().trim().max(200).optional(),
    address3: z.string().trim().max(200).optional(),
    zipcode: z.string().trim().max(20).optional().describe('Postcode.'),
    city: z.string().trim().max(100).optional(),
    county: z.string().trim().max(100).optional(),
    state: z.string().trim().max(100).optional(),
  })
  .refine(value => Object.values(value).some(part => part !== undefined), 'at least one part of the address');

export type AddressInput = z.infer<typeof addressInput>;

const ADDRESS_PARTS: Record<keyof AddressInput, string> = {
  address1: 'Address1',
  address2: 'Address2',
  address3: 'Address3',
  zipcode: 'Zipcode',
  city: 'City',
  county: 'County',
  state: 'State',
};

/** The structured address of a new record: `{ Postal: {...}, Street: {...} }` with the parts given. */
function addressBody(postal?: AddressInput, street?: AddressInput): Record<string, unknown> | undefined {
  const part = (value?: AddressInput) =>
    value === undefined
      ? undefined
      : Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [ADDRESS_PARTS[k as keyof AddressInput], v]));
  const body = { ...(postal ? { Postal: part(postal) } : {}), ...(street ? { Street: part(street) } : {}) };
  return Object.keys(body).length > 0 ? body : undefined;
}

/** A replace per address part given, so the other parts and the other address stay as they are. */
function addressOps(postal?: AddressInput, street?: AddressInput): Array<{ op: 'replace'; path: string; value: unknown }> {
  const ops: Array<{ op: 'replace'; path: string; value: unknown }> = [];
  for (const [kind, value] of [['Postal', postal], ['Street', street]] as const) {
    if (!value) continue;
    for (const [key, part] of Object.entries(value)) {
      if (part !== undefined) ops.push({ op: 'replace', path: `/Address/${kind}/${ADDRESS_PARTS[key as keyof AddressInput]}`, value: part });
    }
  }
  return ops;
}
const optionalText = (max: number) => z.string().trim().max(max).optional();

// ---- Companies ----------------------------------------------------------------------------------------------------

export const companyFields = {
  department: optionalText(200).describe('Department or second name line.'),
  orgNr: optionalText(40).describe('Organisation number (CVR in Denmark).'),
  phone: optionalText(60).describe('Main phone number. On a change it replaces the first phone number.'),
  email: optionalText(200).describe('Main email address. On a change it replaces the first email address.'),
  website: optionalText(500).describe('Website. On a change it replaces the first web address.'),
  categoryId: recordId.optional().describe('Category id (list Category).'),
  businessId: recordId.optional().describe('Business (industry) id (list Business).'),
  ownerAssociateId: recordId.optional().describe('Our responsible user, as an associate id (see list_users).'),
  description: optionalText(4000).describe('Free-text information on the company. On a change it replaces the text.'),
  postalAddress: addressInput.optional().describe('Postal address. On a change only the parts given change.'),
  streetAddress: addressInput.optional().describe('Street (visiting) address. On a change only the parts given change.'),
  customFields: customFieldsInput,
};

export const companyRow = z.strictObject({
  name: shortText(200).describe('Company name.'),
  ...companyFields,
});

type CompanyFields = {
  name?: string;
  department?: string;
  orgNr?: string;
  phone?: string;
  email?: string;
  website?: string;
  categoryId?: z.infer<typeof recordId>;
  businessId?: z.infer<typeof recordId>;
  ownerAssociateId?: z.infer<typeof recordId>;
  description?: string;
  postalAddress?: AddressInput;
  streetAddress?: AddressInput;
  customFields?: Record<string, string | number | boolean | null>;
};

/** Replace the first element of a list of entity elements (phones, emails, urls), or add one. */
function withFirstElement(list: unknown, value: string): unknown[] {
  const elements = Array.isArray(list) ? [...list] : [];
  if (elements.length === 0) return [{ Value: value }];
  elements[0] = { ...record(elements[0]), Value: value };
  return elements;
}

/** One operation of a JSON Patch (RFC 6902). SuperOffice takes paths with a leading slash, case insensitive. */
export type PatchOperation = { op: 'replace' | 'add'; path: string; value: unknown };

/** A replace for every top-level field of a partial entity body. */
function replaceOps(body: Record<string, unknown>): PatchOperation[] {
  return Object.entries(body).flatMap(([field, value]): PatchOperation[] =>
    field === 'CustomFields' && typeof value === 'object' && value !== null
      ? customFieldOps(value as Record<string, unknown>)
      : [{ op: 'replace', path: `/${field}`, value }],
  );
}

/** A JSON Pointer segment (RFC 6901): "~" and "/" escaped. */
function pointerSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * One replace per own field named, at /CustomFields/<key>, never the whole CustomFields object: replacing the object
 * would empty every own field not named in the change.
 */
export function customFieldOps(fields: Record<string, unknown>): PatchOperation[] {
  return Object.entries(fields).map(([key, value]) => ({ op: 'replace', path: `/CustomFields/${pointerSegment(key)}`, value }));
}

/** Replace the value of the first element of a list of entity elements (phones, emails, urls), or add one. */
function firstElementOp(field: string, current: unknown, value: string): PatchOperation {
  return Array.isArray(current) && current.length > 0
    ? { op: 'replace', path: `/${field}/0/Value`, value }
    : { op: 'add', path: `/${field}/-`, value: { Value: value } };
}

/**
 * Change an entity with one PATCH of the fields in `body`, plus the first element of each list in `lists` that has a
 * value. Only when a list is to change is the entity read first (one GET), to know whether it has a first element.
 */
async function patchEntity(
  client: UpstreamClient,
  path: string,
  body: Record<string, unknown>,
  lists: Array<[field: string, value: string | undefined]> = [],
  extraOps: PatchOperation[] = [],
): Promise<unknown> {
  const ops = [...replaceOps(body), ...extraOps];
  const changedLists = lists.filter((entry): entry is [string, string] => entry[1] !== undefined);
  if (changedLists.length > 0) {
    const current = record(nestedFailuresAsStatus(await client.get(path)));
    for (const [field, value] of changedLists) ops.push(firstElementOp(field, current[field], value));
  }
  if (ops.length === 0) throw new Error('Refused: no field to change was given. Nothing was sent.');
  return nestedFailuresAsStatus(await client.patch(path, ops));
}

function applyCompanyFields(entity: Record<string, unknown>, input: CompanyFields): Record<string, unknown> {
  const next = { ...entity };
  if (input.name !== undefined) next.Name = input.name;
  if (input.department !== undefined) next.Department = input.department;
  if (input.orgNr !== undefined) next.OrgNr = input.orgNr;
  if (input.phone !== undefined) next.Phones = withFirstElement(entity.Phones, input.phone);
  if (input.email !== undefined) next.Emails = withFirstElement(entity.Emails, input.email);
  if (input.website !== undefined) next.Urls = withFirstElement(entity.Urls, input.website);
  if (input.categoryId !== undefined) next.Category = { Id: idNumber(input.categoryId) };
  if (input.businessId !== undefined) next.Business = { Id: idNumber(input.businessId) };
  if (input.ownerAssociateId !== undefined) next.Associate = { AssociateId: idNumber(input.ownerAssociateId) };
  if (input.description !== undefined) next.Description = input.description;
  if (input.customFields !== undefined) next.CustomFields = input.customFields;
  const address = addressBody(input.postalAddress, input.streetAddress);
  if (address !== undefined) next.Address = address;
  return next;
}

export async function createCompany(client: UpstreamClient, input: z.infer<typeof companyRow>): Promise<unknown> {
  return nestedFailuresAsStatus(await client.post('/v1/Contact', applyCompanyFields({}, input)));
}

export async function updateCompany(
  client: UpstreamClient,
  input: CompanyFields & { companyId: z.infer<typeof recordId> },
): Promise<unknown> {
  const path = `/v1/Contact/${encodePathParam(idText(input.companyId), 'companyId')}`;
  const { phone, email, website, postalAddress, streetAddress, ...fields } = input;
  return patchEntity(
    client,
    path,
    applyCompanyFields({}, fields),
    [
      ['Phones', phone],
      ['Emails', email],
      ['Urls', website],
    ],
    addressOps(postalAddress, streetAddress),
  );
}

/** Our text for a row's error, redacted with the call's redactor. */
const describeError = (error: unknown): string => redactInScope(formatUnknownError(error));

export async function createCompanies(client: UpstreamClient, input: { items: Array<z.infer<typeof companyRow>> }): Promise<BatchOutcome> {
  return runBatch(input.items, {
    check: (item, index) =>
      input.items.findIndex(other => other.name.toLowerCase() === item.name.toLowerCase() && (other.department ?? '') === (item.department ?? '')) !==
      index
        ? 'the same name as an earlier row'
        : undefined,
    sendOne: item => rowWrite(createCompany(client, item)),
    describeError,
  });
}

// ---- Persons ------------------------------------------------------------------------------------------------------

export const personFields = {
  title: optionalText(200).describe('Job title.'),
  email: optionalText(200).describe('Email address. On a change it replaces the first email address.'),
  phone: optionalText(60).describe('Direct (office) phone. On a change it replaces the first office phone.'),
  mobile: optionalText(60).describe('Mobile phone. On a change it replaces the first mobile phone.'),
  ownerAssociateId: recordId.optional().describe('Our responsible user, as an associate id.'),
  description: optionalText(4000).describe('Free-text information on the person. On a change it replaces the text.'),
  postalAddress: addressInput.optional().describe("The person's own postal address. On a change only the parts given change."),
  customFields: customFieldsInput,
};

type PersonFields = {
  firstName?: string;
  lastName?: string;
  title?: string;
  email?: string;
  phone?: string;
  mobile?: string;
  ownerAssociateId?: z.infer<typeof recordId>;
  description?: string;
  retired?: boolean;
  postalAddress?: AddressInput;
  customFields?: Record<string, string | number | boolean | null>;
};

function applyPersonFields(entity: Record<string, unknown>, input: PersonFields): Record<string, unknown> {
  const next = { ...entity };
  if (input.firstName !== undefined) next.Firstname = input.firstName;
  if (input.lastName !== undefined) next.Lastname = input.lastName;
  if (input.title !== undefined) next.Title = input.title;
  if (input.email !== undefined) next.Emails = withFirstElement(entity.Emails, input.email);
  if (input.phone !== undefined) next.OfficePhones = withFirstElement(entity.OfficePhones, input.phone);
  if (input.mobile !== undefined) next.MobilePhones = withFirstElement(entity.MobilePhones, input.mobile);
  if (input.ownerAssociateId !== undefined) next.Associate = { AssociateId: idNumber(input.ownerAssociateId) };
  if (input.description !== undefined) next.Description = input.description;
  if (input.retired !== undefined) next.Retired = input.retired;
  const address = addressBody(input.postalAddress);
  if (address !== undefined) next.Address = address;
  if (input.customFields !== undefined) next.CustomFields = input.customFields;
  return next;
}

export async function createPerson(
  client: UpstreamClient,
  input: PersonFields & { companyId?: z.infer<typeof recordId>; firstName: string; lastName: string },
): Promise<unknown> {
  const body = applyPersonFields(input.companyId === undefined ? {} : { Contact: { ContactId: idNumber(input.companyId) } }, input);
  return nestedFailuresAsStatus(await client.post('/v1/Person', body));
}

export async function updatePerson(client: UpstreamClient, input: PersonFields & { personId: z.infer<typeof recordId> }): Promise<unknown> {
  const path = `/v1/Person/${encodePathParam(idText(input.personId), 'personId')}`;
  const { email, phone, mobile, postalAddress, ...fields } = input;
  return patchEntity(
    client,
    path,
    applyPersonFields({}, fields),
    [
      ['Emails', email],
      ['OfficePhones', phone],
      ['MobilePhones', mobile],
    ],
    addressOps(postalAddress),
  );
}

/**
 * Move a person to another company. SuperOffice requires moveAfterDate: the person's activities (follow-ups, sales,
 * documents) dated on or after it move with the person, those before it stay with the old company
 * (POST /api/v1/Person/{personId}/MoveTo/{destinationContactId}?moveAfterDate=..., see
 * https://docs.superoffice.com/en/api/reference/restful/rest/person/move).
 */
export async function movePerson(
  client: UpstreamClient,
  input: { personId: z.infer<typeof recordId>; toCompanyId: z.infer<typeof recordId>; moveActivitiesFrom?: string },
): Promise<unknown> {
  const person = encodePathParam(idText(input.personId), 'personId');
  const company = encodePathParam(idText(input.toCompanyId), 'toCompanyId');
  const from = input.moveActivitiesFrom ?? new Date().toISOString().slice(0, 10);
  await client.post(`/v1/Person/${person}/MoveTo/${company}`, undefined, { moveAfterDate: `${from}T00:00:00` });
  return { personId: idText(input.personId), movedToCompanyId: idText(input.toCompanyId), activitiesMovedFrom: from };
}

// ---- Follow-ups ---------------------------------------------------------------------------------------------------

export const followUpRow = z.strictObject({
  kind: z.enum(['meeting', 'task']).describe('meeting: in the diary at a time. task: on the to-do list.'),
  title: shortText(200).describe('Short title.'),
  text: optionalText(4000).describe('The text: agenda, what to do, or what happened.'),
  start: localDateTimeInput.describe('Start, local time of the tenant: YYYY-MM-DDTHH:MM.'),
  end: localDateTimeInput.optional().describe('End, local time. Default: one hour after the start for a meeting, the start for a task.'),
  completed: z
    .boolean()
    .optional()
    .describe('True to register something that already happened (a call made, a meeting held). Default false.'),
  companyId: recordId.optional().describe('The company it concerns.'),
  personId: recordId.optional().describe('The person it concerns.'),
  saleId: recordId.optional().describe('The sale it belongs to.'),
  projectId: recordId.optional().describe('The project it belongs to.'),
  taskTypeId: recordId.optional().describe('Type of follow-up (list Task: phone call, meeting, email ...).'),
  ownerAssociateId: recordId.optional().describe('Whose diary or list it goes in, as an associate id. Default: the connected user.'),
  location: optionalText(200),
  participants: z
    .array(
      z
        .strictObject({
          associateId: recordId.optional().describe('A colleague (associate id).'),
          personId: recordId.optional().describe('A contact person.'),
        })
        .refine(value => (value.associateId === undefined) !== (value.personId === undefined), 'either associateId or personId'),
    )
    .min(1)
    .max(50)
    .optional()
    .describe('Others taking part: colleagues or contact persons. Recorded as participants; no invitation e-mail is sent (invite_followup_participants sends invitations).'),
  customFields: customFieldsInput,
});

export type FollowUpRow = z.infer<typeof followUpRow>;

function plusHour(value: string): string {
  const [date, time] = value.split('T') as [string, string];
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  const at = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), hours + 1, minutes));
  return at.toISOString().slice(0, 16);
}

function seconds(value: string): string {
  return value.length === 16 ? `${value}:00` : value;
}

type ParticipantInput = { associateId?: z.infer<typeof recordId>; personId?: z.infer<typeof recordId> };

/**
 * Participants as SuperOffice takes them. SendEmail is always set, false unless invitations were asked for in so many
 * words, so no e-mail leaves the company by a default of SuperOffice's.
 */
function participantList(list: ParticipantInput[], sendInvitations: boolean | undefined): Array<Record<string, number | boolean>> {
  const SendEmail = sendInvitations === true;
  return list.map((entry): Record<string, number | boolean> =>
    entry.associateId !== undefined
      ? { AssociateId: idNumber(entry.associateId), SendEmail }
      : { PersonId: idNumber(entry.personId!), SendEmail },
  );
}

/**
 * Add participants to a follow-up: the current ones are read, the new ones added after them (one already there is not
 * added twice), and the list is put back with one PATCH of the participants only.
 */
export async function addFollowUpParticipants(
  client: UpstreamClient,
  input: { appointmentId: z.infer<typeof recordId>; participants: ParticipantInput[]; sendInvitations?: boolean },
): Promise<unknown> {
  const path = `/v1/Appointment/${encodePathParam(idText(input.appointmentId), 'appointmentId')}`;
  const current = record(nestedFailuresAsStatus(await client.get(path)));
  // The same check as before a delete: only a follow-up SuperOffice says is not done takes new participants.
  if (!isNotDone(current)) {
    throw new Error('Refused: the follow-up is done and is part of the history. Nothing was sent.');
  }
  if (isRepeating(current)) {
    throw new Error('Refused: the follow-up repeats; change its participants in SuperOffice. Nothing was sent.');
  }
  if (current.BookingType === 'Participant') {
    throw new Error("Refused: the meeting is someone else's invitation; its owner changes the participants. Nothing was sent.");
  }
  const existing = Array.isArray(current.Participants) ? current.Participants.map(record) : [];
  const has = (entry: Record<string, number | boolean>) =>
    existing.some(old => (entry.AssociateId !== undefined ? old.AssociateId === entry.AssociateId : old.PersonId === entry.PersonId));
  const added = participantList(input.participants, input.sendInvitations).filter(entry => !has(entry));
  if (added.length === 0) return { appointmentId: idText(input.appointmentId), added: 0, note: 'Everyone named already takes part. Nothing was sent.' };
  const answer = nestedFailuresAsStatus(
    await client.patch(path, added.map(entry => ({ op: 'add', path: '/Participants/-', value: entry }))),
  );
  return { appointmentId: idText(input.appointmentId), added: added.length, invitationsSent: input.sendInvitations === true, followUp: answer };
}

export function followUpBody(input: FollowUpRow): Record<string, unknown> {
  const end = input.end ?? (input.kind === 'meeting' ? plusHour(input.start) : input.start);
  if (end < input.start) throw new Error('Refused: the end is before the start. Nothing was sent.');
  return {
    Title: input.title,
    Description: input.text ?? input.title,
    StartDate: seconds(input.start),
    EndDate: seconds(end),
    Type: input.kind === 'meeting' ? 'inDiary' : 'inChecklist',
    Completed: input.completed ? 'Completed' : 'NotStarted',
    ...(input.companyId !== undefined ? { Contact: { ContactId: idNumber(input.companyId) } } : {}),
    ...(input.personId !== undefined ? { Person: { PersonId: idNumber(input.personId) } } : {}),
    ...(input.saleId !== undefined ? { Sale: { SaleId: idNumber(input.saleId) } } : {}),
    ...(input.projectId !== undefined ? { Project: { ProjectId: idNumber(input.projectId) } } : {}),
    ...(input.taskTypeId !== undefined ? { Task: { TaskListItemId: idNumber(input.taskTypeId) } } : {}),
    ...(input.ownerAssociateId !== undefined ? { Associate: { AssociateId: idNumber(input.ownerAssociateId) } } : {}),
    ...(input.location !== undefined ? { Location: input.location } : {}),
    ...(input.customFields !== undefined ? { CustomFields: input.customFields } : {}),
    ...(input.participants !== undefined ? { Participants: participantList(input.participants, false) } : {}),
  };
}

export async function createFollowUp(client: UpstreamClient, input: FollowUpRow): Promise<unknown> {
  return nestedFailuresAsStatus(await client.post('/v1/Appointment', followUpBody(input)));
}

export async function createFollowUps(client: UpstreamClient, input: { items: FollowUpRow[] }): Promise<BatchOutcome> {
  return runBatch(input.items, {
    check: item => {
      const end = item.end ?? item.start;
      return end < item.start ? 'the end is before the start' : undefined;
    },
    sendOne: item => rowWrite(createFollowUp(client, item)),
    describeError,
  });
}

export async function updateFollowUp(
  client: UpstreamClient,
  input: {
    appointmentId: z.infer<typeof recordId>;
    title?: string;
    text?: string;
    start?: string;
    end?: string;
    completed?: boolean;
    ownerAssociateId?: z.infer<typeof recordId>;
    location?: string;
    customFields?: Record<string, string | number | boolean | null>;
  },
): Promise<unknown> {
  const path = `/v1/Appointment/${encodePathParam(idText(input.appointmentId), 'appointmentId')}`;
  const body: Record<string, unknown> = {};
  if (input.title !== undefined) body.Title = input.title;
  if (input.text !== undefined) body.Description = input.text;
  if (input.start !== undefined) body.StartDate = seconds(input.start);
  if (input.end !== undefined) body.EndDate = seconds(input.end);
  if (input.completed !== undefined) body.Completed = input.completed ? 'Completed' : 'NotStarted';
  if (input.ownerAssociateId !== undefined) body.Associate = { AssociateId: idNumber(input.ownerAssociateId) };
  if (input.location !== undefined) body.Location = input.location;
  if (input.customFields !== undefined) body.CustomFields = input.customFields;
  if (input.start !== undefined && input.end !== undefined && seconds(input.end) < seconds(input.start)) {
    throw new Error('Refused: the end is before the start. Nothing was sent.');
  }
  const oneEnd = (input.start === undefined) !== (input.end === undefined);
  const moves = input.start !== undefined || input.end !== undefined || input.ownerAssociateId !== undefined;
  if (input.completed === false || moves) {
    // Read right before the change: a follow-up that is done is history and is never marked not done again; when only
    // one end of the time moves the other is read, so a follow-up never ends before it starts; and a repeating
    // follow-up is not moved, since a change of one occurrence's time or owner cannot be told apart from the series'.
    const current = record(nestedFailuresAsStatus(await client.get(path)));
    if (input.completed === false && !isNotDone(current)) {
      throw new Error('Refused: the follow-up is done and is part of the history, so it is not marked not done again. Nothing was sent.');
    }
    if (moves && isRepeating(current)) {
      throw new Error('Refused: the follow-up repeats; move it or change its owner in SuperOffice. Nothing was sent.');
    }
    if (!oneEnd) return patchEntity(client, path, body);
    const start = text(body.StartDate) ?? text(current.StartDate);
    const end = text(body.EndDate) ?? text(current.EndDate);
    if (start && end && end < start) throw new Error('Refused: the end is before the start. Nothing was sent.');
  }
  return patchEntity(client, path, body);
}

/**
 * True only when SuperOffice says the follow-up is not done: its activity status is not started or started, and its
 * appointment status (when given) is not a completed one. A status that is missing or unknown counts as done, so a
 * check on it refuses rather than touches history.
 */
export function isNotDone(current: Record<string, unknown>): boolean {
  if (current.Completed !== 'NotStarted' && current.Completed !== 'Started') return false;
  return !(typeof current.Status === 'string' && /completed/i.test(current.Status));
}

/** True when the follow-up is one of a series that repeats (a recurrence id, or SuperOffice marks it recurring). */
export function isRepeating(current: Record<string, unknown>): boolean {
  const recurrence = current.Recurrence && typeof current.Recurrence === 'object' ? (current.Recurrence as Record<string, unknown>) : {};
  return (typeof recurrence.RecurrenceId === 'number' && recurrence.RecurrenceId !== 0) || current.IsRecurrence === true || recurrence.IsRecurrence === true;
}

/**
 * Delete a planned follow-up. Refused, with nothing deleted, when it is done (it is history), when it has other
 * participants (an invitation may have gone out), or when it is not a diary or to-do entry.
 */
export async function deleteFollowUp(client: UpstreamClient, input: { appointmentId: z.infer<typeof recordId> }): Promise<unknown> {
  const path = `/v1/Appointment/${encodePathParam(idText(input.appointmentId), 'appointmentId')}`;
  const current = record(nestedFailuresAsStatus(await client.get(path)));
  if (!isNotDone(current)) {
    throw new Error('Refused: the follow-up is done and is part of the history, so it is not deleted. Nothing was deleted.');
  }
  if (current.Type !== 'inDiary' && current.Type !== 'inChecklist') {
    throw new Error('Refused: only a planned meeting or task can be deleted. Nothing was deleted.');
  }
  // A booking (an invitation sent to others, or one this user was invited to) or a repeated follow-up is not deleted.
  if ((typeof current.MotherId === 'number' && current.MotherId !== 0) || current.BookingType === 'Participant') {
    throw new Error('Refused: the follow-up has other participants, who may have been invited. Nothing was deleted.');
  }
  if (isRepeating(current)) {
    throw new Error('Refused: the follow-up repeats; delete it in SuperOffice. Nothing was deleted.');
  }
  const participants = Array.isArray(current.Participants) ? current.Participants.length : 0;
  if (participants > 1) {
    throw new Error('Refused: the follow-up has other participants, who may have been invited. Nothing was deleted.');
  }
  await client.delete(path);
  return { appointmentId: idText(input.appointmentId), deleted: true };
}

// ---- Sales --------------------------------------------------------------------------------------------------------

export const saleFields = {
  heading: optionalText(200).describe('What the sale is (its heading).'),
  amount: amountInput.optional().describe('Amount as a decimal string, e.g. "125000.00".'),
  currencyId: recordId.optional().describe('Currency id (list Currency). Default: the tenant default.'),
  saleDate: isoDateInput.optional().describe('Expected (or actual) closing date, YYYY-MM-DD.'),
  stageId: recordId.optional().describe('Sale stage id (list Rating holds the sale stages).'),
  probability: z.number().int().min(0).max(100).optional().describe('Probability in percent, when it differs from the stage default.'),
  personId: recordId.optional().describe('Contact person on the customer side.'),
  saleTypeId: recordId.optional().describe('Sale type id (list SaleType).'),
  sourceId: recordId.optional().describe('Lead source id (list Source).'),
  ownerAssociateId: recordId.optional().describe('Our salesperson, as an associate id.'),
  description: optionalText(4000).describe('Sale text. On a change it replaces the text.'),
  customFields: customFieldsInput,
};

type SaleFields = {
  heading?: string;
  amount?: string;
  currencyId?: z.infer<typeof recordId>;
  saleDate?: string;
  stageId?: z.infer<typeof recordId>;
  probability?: number;
  personId?: z.infer<typeof recordId>;
  saleTypeId?: z.infer<typeof recordId>;
  sourceId?: z.infer<typeof recordId>;
  ownerAssociateId?: z.infer<typeof recordId>;
  description?: string;
  customFields?: Record<string, string | number | boolean | null>;
};

function applySaleFields(entity: Record<string, unknown>, input: SaleFields): Record<string, unknown> {
  const next = { ...entity };
  if (input.heading !== undefined) next.Heading = input.heading;
  if (input.amount !== undefined) next.Amount = Number(input.amount);
  if (input.currencyId !== undefined) next.Currency = { Id: idNumber(input.currencyId) };
  if (input.saleDate !== undefined) next.Saledate = `${input.saleDate}T00:00:00`;
  if (input.stageId !== undefined) next.Rating = { Id: idNumber(input.stageId) };
  if (input.probability !== undefined) next.Probability = input.probability;
  if (input.personId !== undefined) next.Person = { PersonId: idNumber(input.personId) };
  if (input.saleTypeId !== undefined) next.SaleType = { Id: idNumber(input.saleTypeId) };
  if (input.sourceId !== undefined) next.Source = { Id: idNumber(input.sourceId) };
  if (input.ownerAssociateId !== undefined) next.Associate = { AssociateId: idNumber(input.ownerAssociateId) };
  if (input.description !== undefined) next.SaleText = input.description;
  if (input.customFields !== undefined) next.CustomFields = input.customFields;
  return next;
}

export async function createSale(
  client: UpstreamClient,
  input: SaleFields & { companyId: z.infer<typeof recordId>; heading: string; saleDate: string },
): Promise<unknown> {
  const body = applySaleFields({ Contact: { ContactId: idNumber(input.companyId) }, Status: 'Open' }, input);
  return nestedFailuresAsStatus(await client.post('/v1/Sale', body));
}

export const saleUpdateRow = z.strictObject({ saleId: recordId.describe('Sale id.'), ...saleFields });

export async function updateSale(client: UpstreamClient, input: z.infer<typeof saleUpdateRow>): Promise<unknown> {
  const path = `/v1/Sale/${encodePathParam(idText(input.saleId), 'saleId')}`;
  const { saleId: _saleId, ...fields } = input;
  return patchEntity(client, path, applySaleFields({}, fields));
}

export async function updateSales(client: UpstreamClient, input: { items: Array<z.infer<typeof saleUpdateRow>> }): Promise<BatchOutcome> {
  return runBatch(input.items, {
    check: (item, index) => {
      if (input.items.findIndex(other => idText(other.saleId) === idText(item.saleId)) !== index) return 'the same sale as an earlier row';
      const { saleId: _saleId, ...fields } = item;
      return Object.values(fields).every(value => value === undefined) ? 'no field to change' : undefined;
    },
    // One PATCH per row, of the row's fields only: no read first.
    sendOne: async item => {
      const path = `/v1/Sale/${encodePathParam(idText(item.saleId), 'saleId')}`;
      const { saleId: _saleId, ...fields } = item;
      return rowWrite(client.patch(path, replaceOps(applySaleFields({}, fields)))).then(nestedFailuresAsStatus);
    },
    describeError,
  });
}

const SALE_STATUS_TEXT: Record<SaleStatus, string> = { open: 'Open', sold: 'Sold', lost: 'Lost', stalled: 'Stalled' };

export const saleStatusInput = {
  saleId: recordId.describe('Sale id.'),
  status: z.enum(SALE_STATUSES).describe('open, sold (won), lost or stalled.'),
  reasonId: recordId
    .optional()
    .describe('Why: for sold a ReasonSold id, for lost a Reason id, for stalled a ReasonStalled id (see list_values).'),
  saleDate: isoDateInput.optional().describe('The date it was won or lost, YYYY-MM-DD. Default: unchanged.'),
  amount: amountInput.optional().describe('The final amount, when it differs.'),
};

export async function setSaleStatus(
  client: UpstreamClient,
  input: { saleId: z.infer<typeof recordId>; status: SaleStatus; reasonId?: z.infer<typeof recordId>; saleDate?: string; amount?: string },
): Promise<unknown> {
  const path = `/v1/Sale/${encodePathParam(idText(input.saleId), 'saleId')}`;
  const body = applySaleFields({}, { saleDate: input.saleDate, amount: input.amount });
  body.Status = SALE_STATUS_TEXT[input.status];
  if (input.reasonId !== undefined) {
    const reason = { Id: idNumber(input.reasonId) };
    if (input.status === 'sold') body.ReasonSold = reason;
    else if (input.status === 'lost') body.Reason = reason;
    else if (input.status === 'stalled') body.ReasonStalled = reason;
  }
  return patchEntity(client, path, body);
}

// ---- Projects -----------------------------------------------------------------------------------------------------

export const projectFields = {
  typeId: recordId.optional().describe('Project type id (list ProjectType).'),
  statusId: recordId.optional().describe('Project status id (list ProjectStatus).'),
  ownerAssociateId: recordId.optional().describe('Project manager, as an associate id.'),
  endDate: isoDateInput.optional().describe('Planned end date, YYYY-MM-DD.'),
  description: optionalText(4000),
  customFields: customFieldsInput,
};

type ProjectFields = {
  name?: string;
  typeId?: z.infer<typeof recordId>;
  statusId?: z.infer<typeof recordId>;
  ownerAssociateId?: z.infer<typeof recordId>;
  endDate?: string;
  description?: string;
  customFields?: Record<string, string | number | boolean | null>;
};

function applyProjectFields(entity: Record<string, unknown>, input: ProjectFields): Record<string, unknown> {
  const next = { ...entity };
  if (input.name !== undefined) next.Name = input.name;
  if (input.typeId !== undefined) next.ProjectType = { Id: idNumber(input.typeId) };
  if (input.statusId !== undefined) next.ProjectStatus = { Id: idNumber(input.statusId) };
  if (input.ownerAssociateId !== undefined) next.Associate = { AssociateId: idNumber(input.ownerAssociateId) };
  if (input.endDate !== undefined) next.EndDate = `${input.endDate}T00:00:00`;
  if (input.description !== undefined) next.Description = input.description;
  if (input.customFields !== undefined) next.CustomFields = input.customFields;
  return next;
}

export async function createProject(client: UpstreamClient, input: ProjectFields & { name: string }): Promise<unknown> {
  return nestedFailuresAsStatus(await client.post('/v1/Project', applyProjectFields({}, input)));
}

export async function updateProject(client: UpstreamClient, input: ProjectFields & { projectId: z.infer<typeof recordId> }): Promise<unknown> {
  const path = `/v1/Project/${encodePathParam(idText(input.projectId), 'projectId')}`;
  return patchEntity(client, path, applyProjectFields({}, input));
}

// ---- Requests (tickets) -------------------------------------------------------------------------------------------

/**
 * The base status sent for each status. Postponing to a time of our own is PostponedSpecific: SuperOffice's
 * TicketBaseStatus enum has it for a postponement to a specific time and stores it as Postponed, keeping the Activate
 * time given, where plain Postponed lets SuperOffice work out Activate again
 * (https://docs.superoffice.com/en/database/tables/enums/ticketbasestatus: "PostponedSpecific = 1001, should only be
 * used for UI, when saved to DB it will be converted to Postponed").
 */
const TICKET_STATUS_TEXT: Record<TicketStatus, string> = { active: 'Active', closed: 'Closed', postponed: 'PostponedSpecific' };

/**
 * The notify query parameter of POST /api/v1/Ticket and POST /api/v1/TicketMessage: "If true, then the notification(s)
 * will be sent along with the save" (https://docs.superoffice.com/en/api/reference/restful/rest/Ticket/v1TicketEntity_HttpPostSaveTicketEntityWithNotify
 * and .../TicketMessage/v1TicketMessageEntity_HttpPostSaveTicketMessageEntityWithNotify). Always set, never left to
 * SuperOffice's default: false for a new request, an internal note and the saved reply. A reply reaches the customer
 * only through its own Send call (POST /api/v1/TicketMessage/{id}/Send), never as a side effect of the save.
 */
const NO_NOTIFY = { notify: false } as const;
export { TICKET_STATUSES };

export async function createTicket(
  client: UpstreamClient,
  input: {
    title: string;
    message: string;
    personId?: z.infer<typeof recordId>;
    categoryId?: z.infer<typeof recordId>;
    priorityId?: z.infer<typeof recordId>;
    ownerAssociateId?: z.infer<typeof recordId>;
    customFields?: Record<string, string | number | boolean | null>;
  },
): Promise<unknown> {
  const ticket = record(
    nestedFailuresAsStatus(
      await client.post('/v1/Ticket', {
        Title: input.title,
        ...(input.personId !== undefined ? { Person: { PersonId: idNumber(input.personId) } } : {}),
        ...(input.categoryId !== undefined ? { Category: { TicketCategoryId: idNumber(input.categoryId) } } : {}),
        ...(input.priorityId !== undefined ? { Priority: { TicketPriorityId: idNumber(input.priorityId) } } : {}),
        ...(input.ownerAssociateId !== undefined ? { OwnedBy: { AssociateId: idNumber(input.ownerAssociateId) } } : {}),
        ...(input.customFields !== undefined ? { CustomFields: input.customFields } : {}),
      }, NO_NOTIFY),
    ),
  );
  const ticketId = typeof ticket.TicketId === 'number' ? ticket.TicketId : undefined;
  if (ticketId === undefined) return { ticket, message: { error: 'The request was created, but SuperOffice gave no id for it, so the text was not added.' } };
  // The request exists now: a failure on its first message is kept in the answer, never thrown as "nothing happened".
  const message = await client
    .post('/v1/TicketMessage', { Ticket: { TicketId: ticketId }, Body: input.message, Type: 'Plain', Slevel: 'Internal' }, NO_NOTIFY)
    .then(nestedFailuresAsStatus, (error: unknown) => ({ error: nestedFailureText(error) }));
  return { ticket, message };
}

export async function updateTicket(
  client: UpstreamClient,
  input: {
    ticketId: z.infer<typeof recordId>;
    title?: string;
    status?: TicketStatus;
    postponeUntil?: string;
    categoryId?: z.infer<typeof recordId>;
    priorityId?: z.infer<typeof recordId>;
    ownerAssociateId?: z.infer<typeof recordId>;
    customFields?: Record<string, string | number | boolean | null>;
  },
): Promise<unknown> {
  const path = `/v1/Ticket/${encodePathParam(idText(input.ticketId), 'ticketId')}`;
  const body: Record<string, unknown> = {};
  if (input.title !== undefined) body.Title = input.title;
  if (input.status === 'postponed' && input.postponeUntil === undefined) {
    throw new Error('Refused: postponing needs postponeUntil, the time the request becomes active again. Nothing was sent.');
  }
  if (input.postponeUntil !== undefined && input.status !== 'postponed') {
    throw new Error('Refused: postponeUntil is only for status postponed. Nothing was sent.');
  }
  if (input.status !== undefined) body.BaseStatus = TICKET_STATUS_TEXT[input.status];
  if (input.postponeUntil !== undefined) body.Activate = seconds(input.postponeUntil);
  if (input.categoryId !== undefined) body.Category = { TicketCategoryId: idNumber(input.categoryId) };
  if (input.priorityId !== undefined) body.Priority = { TicketPriorityId: idNumber(input.priorityId) };
  if (input.ownerAssociateId !== undefined) body.OwnedBy = { AssociateId: idNumber(input.ownerAssociateId) };
  if (input.customFields !== undefined) body.CustomFields = input.customFields;
  return patchEntity(client, path, body);
}

/**
 * Add a message to a request: an internal note, or a reply to the customer. A reply is saved and then sent; if the send
 * fails, the saved message is in the answer with the failure, so it is never sent twice by a retry.
 */
/** A plain e-mail address, as SuperOffice keeps it on a person or as the address a request came from. */
const EMAIL = /^[^\s@<>",;]{1,64}@[^\s@<>",;]{1,253}\.[A-Za-z]{2,63}$/;

/**
 * The customer's address for a reply: the e-mail of the request's contact person, else the address the request came
 * from, as SuperOffice has them when the reply is sent. Never taken from the caller. It is only as right as SuperOffice's
 * data: a change of the contact person or of the person's e-mail (by anyone, with any tool) changes where the reply goes.
 */
function replyAddress(ticket: Record<string, unknown>): string | undefined {
  const person = ticket.Person && typeof ticket.Person === 'object' ? (ticket.Person as Record<string, unknown>) : {};
  for (const candidate of [person.Email, ticket.FromAddress]) {
    if (typeof candidate === 'string' && EMAIL.test(candidate.trim())) return candidate.trim();
  }
  return undefined;
}

/** An internal note on a request: only colleagues see it, and nothing is sent to anyone. */
export async function addTicketNote(client: UpstreamClient, input: { ticketId: z.infer<typeof recordId>; text: string }): Promise<unknown> {
  return addTicketMessage(client, { ...input, sendToCustomer: false });
}

/** A reply e-mailed to the request's own customer address, read from SuperOffice. */
export async function sendTicketReply(client: UpstreamClient, input: { ticketId: z.infer<typeof recordId>; text: string }): Promise<unknown> {
  return addTicketMessage(client, { ...input, sendToCustomer: true });
}

async function addTicketMessage(
  client: UpstreamClient,
  input: { ticketId: z.infer<typeof recordId>; text: string; sendToCustomer: boolean },
): Promise<unknown> {
  const ticketPath = `/v1/Ticket/${encodePathParam(idText(input.ticketId), 'ticketId')}`;
  const toCustomer = input.sendToCustomer;
  let to: string | undefined;
  let subject: string | undefined;
  if (toCustomer) {
    // Who gets the reply is read from the request first; without an address nothing is saved or sent.
    const ticket = record(nestedFailuresAsStatus(await client.get(ticketPath)));
    to = replyAddress(ticket);
    if (!to) throw new Error('Refused: the request has no customer e-mail address to reply to. Nothing was sent.');
    subject = typeof ticket.Title === 'string' ? ticket.Title.slice(0, 200) : undefined;
  }
  const message = record(
    nestedFailuresAsStatus(
      await client.post('/v1/TicketMessage', {
        Ticket: { TicketId: idNumber(input.ticketId) },
        Body: input.text,
        Type: 'Plain',
        Slevel: toCustomer ? 'External' : 'Internal',
      }, NO_NOTIFY),
    ),
  );
  if (!toCustomer) return { message, sent: false, internalNote: true };
  const messageId = typeof message.EjMessageId === 'number' ? message.EjMessageId : undefined;
  if (messageId === undefined) {
    return { message, sent: false, sendError: 'The reply was saved, but SuperOffice gave no id for it, so it was not sent. Send it from SuperOffice; do not add it again.' };
  }
  const sent = await client
    .post(`/v1/TicketMessage/${encodePathParam(String(messageId), 'messageId')}/Send`, undefined, { to, cc: '', bcc: '', subject })
    .then(
      () => ({ sent: true as boolean | null }),
      (error: unknown) => {
        const status = error instanceof SuperofficeHttpError ? error.status : undefined;
        // A 4xx other than 408: SuperOffice refused the send, so nothing went out. Anything else (a timeout, a lost
        // answer, a 5xx) may come after the mail was sent: it is unknown, and sending again could send it twice.
        if (status !== undefined && status >= 400 && status < 500 && status !== 408) {
          return { sent: false, sendError: `${nestedFailureText(error)}. The reply is saved but was not sent; send it from SuperOffice, do not add it again.` };
        }
        return { sent: null, sendError: `${nestedFailureText(error).replace(/\.$/, '')}. The reply is saved and may have been sent; check in SuperOffice before sending it, and do not add it again.` };
      },
    );
  return { message, ...sent };
}
