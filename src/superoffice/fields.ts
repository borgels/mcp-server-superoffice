import { z } from 'zod/v4';
import { nestedFailuresAsStatus } from '../errors.js';
import { encodePathParam } from '../path-params.js';
import type { UpstreamClient } from './client.js';
import { record, text } from './values.js';

/**
 * The tenant's own fields and tables. SuperOffice keeps a company's, person's, sale's, project's, follow-up's and
 * request's own fields (user-defined fields, keyed by ProgId or "SuperOffice:<id>", and extra fields, "x_name") together
 * in `CustomFields` on the entity. Their definitions are read from `/v1/{Entity}/CustomField`; the rows of an extra
 * table (a custom object, "y_name") from `/v1/CustomObject/{table}/{id}`.
 */

export const FIELD_ENTITIES = {
  company: 'Contact',
  person: 'Person',
  sale: 'Sale',
  project: 'Project',
  followup: 'Appointment',
  ticket: 'Ticket',
} as const;
export type FieldEntity = keyof typeof FIELD_ENTITIES;
export const FIELD_ENTITY_NAMES = Object.keys(FIELD_ENTITIES) as [FieldEntity, ...FieldEntity[]];

/** A field's key: "SuperOffice:12", a ProgId, or an extra field "x_name". No slash, so it cannot change a patch path. */
const FIELD_KEY = /^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/;

/** A value for one of the tenant's own fields: text, a number, true/false, or null to empty it. */
export const customFieldValue = z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()]);

export const customFieldsInput = z
  .record(z.string().regex(FIELD_KEY, 'a field key such as "SuperOffice:12" or "x_region" (see describe_fields)'), customFieldValue)
  .refine(value => Object.keys(value).length >= 1 && Object.keys(value).length <= 50, '1 to 50 fields')
  .optional()
  .describe(
    "The tenant's own fields to set, by key as describe_fields gives it (\"SuperOffice:12\", \"x_region\"): text, a number, true/false, or null to empty one. Fields not named are left as they are.",
  );

/** The entity's own fields as a flat record of text values (numbers and true/false written out); anything else is left out. */
export function customFieldsInForm(raw: Record<string, unknown>): Record<string, string | null> {
  const merged: Record<string, unknown> = {
    ...record(raw.UserDefinedFields),
    ...record(raw.ExtraFields),
    ...record(raw.CustomFields),
  };
  const out: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (!FIELD_KEY.test(key)) continue;
    if (value === null || typeof value === 'string') out[key] = value;
    else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = String(value);
  }
  return out;
}

export const fieldDefinitionShape = z.strictObject({
  key: z.string().describe('The key to read and set the field by (in customFields).'),
  label: z.string().nullable(),
  type: z.string().nullable().describe('SuperOffice field type: text, number, decimal, date, checkbox, list and so on.'),
  description: z.string().nullable(),
  mandatory: z.boolean().nullable(),
  readOnly: z.boolean().nullable(),
  hidden: z.boolean().nullable(),
  list: z.string().nullable().describe('For a list field: the list its values come from.'),
});

export const describeFieldsOutputShape = {
  entity: z.string(),
  fields: z.array(fieldDefinitionShape),
};

const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

function fieldInForm(raw: Record<string, unknown>): z.infer<typeof fieldDefinitionShape> | undefined {
  const key = text(raw.FieldName) ?? text(raw.ProgId) ?? text(raw.Name);
  if (!key) return undefined;
  return {
    key,
    label: text(raw.DisplayName) ?? text(raw.FieldLabel) ?? text(raw.ShortLabel),
    type: text(raw.FieldType),
    description: text(raw.Description) ?? text(raw.Tooltip),
    mandatory: bool(raw.IsMandatory),
    readOnly: bool(raw.IsReadOnly),
    hidden: bool(raw.HideField) ?? bool(raw.IsHidden),
    list: text(raw.MdoListName) ?? text(raw.ListName) ?? text(raw.ListTableName),
  };
}

/** The tenant's own fields on one kind of record: key, label, type and whether it must be filled. */
export async function describeFields(client: UpstreamClient, input: { entity: FieldEntity }): Promise<unknown> {
  const answer = nestedFailuresAsStatus(await client.get(`/v1/${FIELD_ENTITIES[input.entity]}/CustomField`));
  const rows = Array.isArray(answer) ? answer : Array.isArray(record(answer).value) ? (record(answer).value as unknown[]) : [];
  const fields = rows.map(row => fieldInForm(record(row))).filter((field): field is NonNullable<typeof field> => field !== undefined);
  return { entity: input.entity, fields };
}

/** An extra table (custom object) name: "y_" and lower-case letters, digits or underscores. */
export const customObjectName = z
  .string()
  .regex(/^y_[a-z0-9_]{1,60}$/, 'an extra table name such as "y_equipment"')
  .describe('The extra table (custom object), such as "y_equipment".');

/** The columns of an extra table, from its definition. */
export async function describeCustomObject(client: UpstreamClient, input: { table: string }): Promise<unknown> {
  return nestedFailuresAsStatus(await client.get(`/v1/CustomObjectDefinition/${encodePathParam(input.table, 'table')}`));
}

/** One row of an extra table by id. */
export async function getCustomObjectRow(client: UpstreamClient, input: { table: string; rowId: string | number }): Promise<unknown> {
  const table = encodePathParam(input.table, 'table');
  return nestedFailuresAsStatus(await client.get(`/v1/CustomObject/${table}/${encodePathParam(String(input.rowId).trim(), 'rowId')}`));
}
