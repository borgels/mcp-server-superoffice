import { z } from 'zod/v4';
import { nestedFailuresAsStatus } from '../errors.js';
import { encodePathParam } from '../path-params.js';
import type { UpstreamClient } from './client.js';
import { idNumber, idText, odataRows, odataString, recordId, type RecordId } from './values.js';

/**
 * Who is on a project, the documents on a sale or a customer, and selections (SuperOffice's saved lists of companies
 * or persons, used for mailings and campaigns). Reads go through the entities' OData lists; the only writes add a
 * person to a project and add companies or persons to a static selection.
 */

function page(input: { top?: number; skip?: number }) {
  return { top: input.top ?? 50, skip: input.skip ?? 0 };
}

function listAnswer(kind: string, rows: Array<Record<string, unknown>>, top: number, skip: number) {
  return { [kind]: rows, count: rows.length, nextSkip: rows.length === top ? skip + top : null };
}

// ---- Project members ----------------------------------------------------------------------------------------------

export async function projectMembers(client: UpstreamClient, input: { projectId: RecordId; top?: number; skip?: number }): Promise<unknown> {
  const { top, skip } = page(input);
  const answer = await client.get(`/v1/Project/${encodePathParam(idText(input.projectId), 'projectId')}/Members`, {
    $top: top,
    $skip: skip > 0 ? skip : undefined,
    $jsonSafe: true,
  });
  return listAnswer('members', odataRows(nestedFailuresAsStatus(answer)), top, skip);
}

export const projectMemberInput = {
  projectId: recordId.describe('Project id.'),
  personId: recordId.describe('The person to add (a contact person; a colleague is added by their own person id).'),
  companyId: recordId.optional().describe("The person's company. Default: the company SuperOffice has for the person."),
  memberTypeId: recordId.optional().describe('Role on the project (list_values with list PMembType).'),
  comment: z.string().trim().max(500).optional(),
};

export async function addProjectMember(
  client: UpstreamClient,
  input: { projectId: RecordId; personId: RecordId; companyId?: RecordId; memberTypeId?: RecordId; comment?: string },
): Promise<unknown> {
  return nestedFailuresAsStatus(
    await client.post('/v1/ProjectMember', {
      ProjectId: idNumber(input.projectId),
      PersonId: idNumber(input.personId),
      ...(input.companyId !== undefined ? { ContactId: idNumber(input.companyId) } : {}),
      ...(input.memberTypeId !== undefined ? { ProjectMemberTypeId: idNumber(input.memberTypeId) } : {}),
      ...(input.comment !== undefined ? { Comment: input.comment } : {}),
    }),
  );
}

// ---- Documents ----------------------------------------------------------------------------------------------------

export const DOCUMENT_COLUMNS = 'documentId,name,subject,date,associateId,contactId,personId,saleId,projectId';

export async function findDocuments(
  client: UpstreamClient,
  input: { saleId?: RecordId; companyId?: RecordId; personId?: RecordId; projectId?: RecordId; query?: string; top?: number; skip?: number },
): Promise<unknown> {
  const filters: string[] = [];
  if (input.saleId !== undefined) filters.push(`saleId eq ${idText(input.saleId)}`);
  if (input.companyId !== undefined) filters.push(`contactId eq ${idText(input.companyId)}`);
  if (input.personId !== undefined) filters.push(`personId eq ${idText(input.personId)}`);
  if (input.projectId !== undefined) filters.push(`projectId eq ${idText(input.projectId)}`);
  if (input.query) filters.push(`name contains ${odataString(input.query)}`);
  if (filters.length === 0) throw new Error('Refused: name a sale, company, person, project or a text to search for. Nothing was sent.');
  const { top, skip } = page(input);
  const answer = await client.get('/v1/Document', {
    $select: DOCUMENT_COLUMNS,
    $filter: filters.join(' and '),
    $orderBy: 'date desc',
    $top: top,
    $skip: skip > 0 ? skip : undefined,
    $jsonSafe: true,
  });
  return listAnswer('documents', odataRows(nestedFailuresAsStatus(answer)), top, skip);
}

/** One document's card (name, subject, template, links), not its content. */
export async function getDocument(client: UpstreamClient, input: { documentId: RecordId }): Promise<unknown> {
  return nestedFailuresAsStatus(await client.get(`/v1/Document/${encodePathParam(idText(input.documentId), 'documentId')}`));
}

// ---- Selections ---------------------------------------------------------------------------------------------------

export async function findSelections(client: UpstreamClient, input: { query?: string; top?: number; skip?: number }): Promise<unknown> {
  const { top, skip } = page(input);
  const answer = await client.get('/v1/Selection', {
    $filter: input.query ? `name contains ${odataString(input.query)}` : undefined,
    $top: top,
    $skip: skip > 0 ? skip : undefined,
    $jsonSafe: true,
  });
  return listAnswer('selections', odataRows(nestedFailuresAsStatus(answer)), top, skip);
}

export async function selectionMembers(client: UpstreamClient, input: { selectionId: RecordId; top?: number; skip?: number }): Promise<unknown> {
  const { top, skip } = page(input);
  const answer = await client.get(`/v1/Selection/${encodePathParam(idText(input.selectionId), 'selectionId')}/Members`, {
    $top: top,
    $skip: skip > 0 ? skip : undefined,
    $jsonSafe: true,
  });
  return listAnswer('members', odataRows(nestedFailuresAsStatus(answer)), top, skip);
}

export const selectionMemberRow = z.strictObject({
  companyId: recordId.describe('The company (contact) id.'),
  personId: recordId.optional().describe('A person at the company. Without it the company is added.'),
});

/** Add companies or persons to a static selection (a dynamic one is defined by its criteria and cannot take members). */
export async function addSelectionMembers(
  client: UpstreamClient,
  input: { selectionId: RecordId; members: Array<z.infer<typeof selectionMemberRow>> },
): Promise<unknown> {
  const path = `/v1/Selection/${encodePathParam(idText(input.selectionId), 'selectionId')}/Members/AddPerson`;
  const body = input.members.map(member => ({
    ContactId: idNumber(member.companyId),
    ...(member.personId !== undefined ? { PersonId: idNumber(member.personId) } : {}),
  }));
  await client.post(path, body);
  return { selectionId: idText(input.selectionId), added: body.length };
}
