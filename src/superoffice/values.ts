import { z } from 'zod/v4';

/**
 * Shared input pieces and the mapping helpers for answers in a fixed form. Conventions for every fixed form:
 *
 * - Amounts as decimal strings with a dot and exactly two decimals ("12400.50"), never a float.
 * - Dates as ISO 8601 dates ("2026-11-27"); timestamps as SuperOffice gives them (local time of the tenant, no offset).
 * - A value SuperOffice did not give is `null`, never left out, so the form is the same for every record.
 * - Ids as strings, even though SuperOffice uses integers.
 */

/** A SuperOffice record id: a positive integer, given as a number or as a string of digits. */
export const recordId = z
  .union([z.number().int().positive().max(2_147_483_647), z.string().trim().regex(/^[1-9]\d{0,9}$/)])
  .describe('SuperOffice record id (a positive integer).');

export type RecordId = z.infer<typeof recordId>;

/** The id as the digits SuperOffice uses in paths and bodies. */
export function idText(value: RecordId): string {
  return String(value).trim();
}

export function idNumber(value: RecordId): number {
  return Number(idText(value));
}

/** True for a date that exists in the calendar (no 2026-02-30), from year 1900 to 9999. */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1900 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** True for a local date and time (YYYY-MM-DDTHH:MM, seconds optional) that exists. */
export function isLocalDateTime(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return false;
  return isCalendarDate(match[1]!) && Number(match[2]) < 24 && Number(match[3]) < 60 && Number(match[4] ?? 0) < 60;
}

/** A date as YYYY-MM-DD that exists in the calendar. */
export const isoDateInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD')
  .refine(isCalendarDate, 'a date that exists, as YYYY-MM-DD');

/** A local date and time as YYYY-MM-DDTHH:MM (seconds optional), in the tenant's time zone. */
export const localDateTimeInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'a local date and time as YYYY-MM-DDTHH:MM')
  .refine(isLocalDateTime, 'a date and time that exist, as YYYY-MM-DDTHH:MM');

/** An amount as a decimal string with at most two decimals ("12400.50"). */
export const amountInput = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'an amount such as "12400.50"');

/** Paging for list tools. */
export const pageShape = {
  top: z.number().int().min(1).max(200).optional().describe('Rows to return, 1-200 (default 50).'),
  skip: z.number().int().min(0).max(100_000).optional().describe('Rows to skip, for the next page (default 0).'),
};

const DECIMAL_TEXT = /^(-?\d+)(?:\.(\d{1,2}))?$/;

/**
 * An amount as a decimal string with two decimals. A number that is not a whole number of hundredths is null rather
 * than rounded.
 */
export function decimalString(value: unknown): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) >= 1e15) return null;
    const hundredths = Math.round(value * 100);
    return Math.abs(value * 100 - hundredths) < 1e-6 ? (hundredths / 100).toFixed(2) : null;
  }
  if (typeof value !== 'string') return null;
  const match = DECIMAL_TEXT.exec(value.trim());
  if (!match) return null;
  return `${match[1]}.${(match[2] ?? '').padEnd(2, '0')}`;
}

/** The date part of a SuperOffice date; null for an empty date (SuperOffice writes those as year 1 or 1753). */
export function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value.trim());
  if (!match || Number(match[1]) < 1900) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** A positive id as a string; null for 0, absent or anything else (SuperOffice uses 0 for "none"). */
export function idString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) return value.trim();
  return null;
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The values of a list of SuperOffice entity elements (phones, emails, urls): `[{ Value, Description }]`. */
export function elementValues(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(entry => text(record(entry).Value)).filter((entry): entry is string => entry !== null);
}

/**
 * What a filter value may not hold: a backslash, and control characters (C0, DEL, C1 and the Unicode line and
 * paragraph separators). How SuperOffice's archive filter parser treats a backslash is not documented, so a value with
 * one is refused rather than guessed at.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_FILTER_TEXT = /[\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * A string for an OData filter: in single quotes, a quote doubled. A value with a backslash or a control character is
 * refused before anything is sent, until the escaping of those has been tried against a tenant.
 */
export function odataString(value: string): string {
  if (UNSAFE_FILTER_TEXT.test(value)) {
    throw new Error(
      'Refused: search text may not contain a backslash, a line break or another control character. Nothing was sent.',
    );
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** The list rows of an OData answer (`{ value: [...] }`), without SuperOffice's own link fields. */
export function odataRows(answer: unknown): Array<Record<string, unknown>> {
  const rows = record(answer).value;
  if (!Array.isArray(rows)) return [];
  return rows.map(row => {
    const { _Links: _links, ...rest } = record(row);
    return rest;
  });
}

/**
 * A raw value from an archive row in full mode: SuperOffice encodes them as "[I:12]", "[F:1.5]", "[DT:...]" or gives
 * them plain. Numbers only; anything else is null.
 */
export function rawNumber(value: unknown): number | null {
  const cell = record(value);
  const raw = 'RawValue' in cell ? cell.RawValue : value;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const match = /^\[(?:I|F|D|M):(-?\d+(?:\.\d+)?)\]$/.exec(raw.trim()) ?? /^(-?\d+(?:\.\d+)?)$/.exec(raw.trim());
  return match ? Number(match[1]) : null;
}

/** The display value of a cell in an archive row (full mode), or the value itself (slim mode). */
export function displayText(value: unknown): string | null {
  const cell = record(value);
  if ('DisplayValue' in cell) return text(cell.DisplayValue);
  return text(value);
}

/**
 * SuperOffice's own bookkeeping on an entity, which says nothing about the record: its links (`_Links`), the user's
 * rights on the table and its fields (`TableRight`, `FieldProperties`). Left out of every answer: they cost many tokens
 * and only describe SuperOffice's own screens.
 */
const ENTITY_METADATA = new Set(['_Links', 'TableRight', 'FieldProperties']);

/** The value without SuperOffice's entity metadata, at any depth (at most 64 levels; deeper is passed on as it is). */
export function withoutEntityMetadata(value: unknown, depth = 0): unknown {
  if (depth > 64 || typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(entry => withoutEntityMetadata(entry, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !ENTITY_METADATA.has(key))
      .map(([key, entry]) => [key, withoutEntityMetadata(entry, depth + 1)]),
  );
}
