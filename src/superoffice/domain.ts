import { z } from 'zod/v4';
import { nestedFailuresAsStatus, nestedFailureText } from '../errors.js';
import { encodePathParam } from '../path-params.js';
import type { QueryValue, UpstreamClient } from './client.js';
import {
  addToMoneySum,
  amountsIn,
  amountsInShape,
  byCurrencyRow,
  emptyMoneySum,
  LIST_COLUMNS,
  moneyIn,
  SALE_STATUS_IDS,
  TICKET_STATUSES,
  type AmountsIn,
  type MoneySum,
  type TicketStatus,
} from './resources.js';
import { decimalString, displayText, idString, idText, odataRows, odataString, rawNumber, record, text, type RecordId } from './values.js';

/**
 * Answers to the questions of a working day, each in one call: what is on my plate today, how the months look, which
 * sales have stalled, what has happened with a customer, and the queue of requests. Every one is built from list reads
 * with filters made here from validated input. A part that cannot be read is reported as its status, never as empty.
 */

/** Today as YYYY-MM-DD in UTC, unless the caller gives the date (the tenant's own "today"). */
function todayOr(value: string | undefined): string {
  return value ?? new Date().toISOString().slice(0, 10);
}

export function shiftDay(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** A date cell read: the date, empty (no date set), or unreadable (a value that is there but is no date we know). */
export type CellDateRead = { kind: 'date'; date: string } | { kind: 'empty' } | { kind: 'unreadable' };

function dateOfText(raw: string): CellDateRead {
  if (raw === '') return { kind: 'empty' };
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(raw);
  if (iso) return Number(iso[1]) >= 1900 ? { kind: 'date', date: `${iso[1]}-${iso[2]}-${iso[3]}` } : { kind: 'empty' };
  const dt = /^\[DT:(\d{2})\/(\d{2})\/(\d{4})[ \]]/.exec(raw);
  if (dt) return Number(dt[3]) >= 1900 ? { kind: 'date', date: `${dt[3]}-${dt[1]}-${dt[2]}` } : { kind: 'empty' };
  return { kind: 'unreadable' };
}

/**
 * The date of a cell in a list row: an ISO date or timestamp, SuperOffice's raw "[DT:MM/DD/YYYY ...]" form, or its
 * display value as an ISO date. Empty for a cell without a value and for SuperOffice's empty date (a year before 1900);
 * unreadable for any other value, which is never taken as empty.
 */
export function readCellDate(value: unknown): CellDateRead {
  if (value === undefined || value === null) return { kind: 'empty' };
  const cell = record(value);
  const candidates = 'RawValue' in cell || 'DisplayValue' in cell ? [cell.RawValue, cell.DisplayValue] : [value];
  let unreadable = false;
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    if (typeof candidate !== 'string') {
      unreadable = true;
      continue;
    }
    const read = dateOfText(candidate.trim());
    if (read.kind === 'date') return read;
    if (read.kind === 'unreadable') unreadable = true;
  }
  return unreadable ? { kind: 'unreadable' } : { kind: 'empty' };
}

/** The date of a cell, or null when it is empty or unreadable. Only for showing a date, never for sorting rows into groups. */
export function cellDate(value: unknown): string | null {
  const read = readCellDate(value);
  return read.kind === 'date' ? read.date : null;
}

/**
 * The date of a cell that decides which group a row goes in: the date, or null when it is empty. An unreadable date
 * fails the tool with a clear text, so a row is never put under "overdue" or "no next activity" because its date could
 * not be read.
 */
export function decidingCellDate(value: unknown, what: string): string | null {
  const read = readCellDate(value);
  if (read.kind === 'unreadable') {
    throw new Error(
      `SuperOffice gave a ${what} in a form this server cannot read, so the answer would be wrong; nothing is shown. ` +
        'Use the list tools (find_followups, find_sales) instead.',
    );
  }
  return read.kind === 'date' ? read.date : null;
}

/** A part of a combined answer: the rows, or the failure as its status. */
async function part(
  client: UpstreamClient,
  path: string,
  query: Record<string, QueryValue>,
): Promise<Array<Record<string, unknown>> | { error: string }> {
  return client.get(path, { $jsonSafe: true, ...query }).then(
    answer => odataRows(nestedFailuresAsStatus(answer)),
    (error: unknown) => ({ error: nestedFailureText(error) }),
  );
}

const isRows = (value: unknown): value is Array<Record<string, unknown>> => Array.isArray(value);

/** The signed-in user's associate id, when the caller did not name one. */
async function associateOr(client: UpstreamClient, value: RecordId | undefined): Promise<string> {
  if (value !== undefined) return idText(value);
  const principal = record(nestedFailuresAsStatus(await client.get('/v1/User/currentPrincipal')));
  const id = idString(principal.AssociateId);
  if (!id) throw new Error('The signed-in user has no associate id in SuperOffice; name the user with ownerAssociateId.');
  return id;
}

// ---- Fixed forms --------------------------------------------------------------------------------------------------

/** List rows as SuperOffice's archive gives them (its own column names), passed on as they are. */
const archiveRows = z.array(z.record(z.string(), z.unknown()));
/** A part of a combined answer: the rows, or the failure of that part as its status. */
const rowsOrFailure = z.union([archiveRows, z.strictObject({ error: z.string() })]);

export const myDayOutputShape = {
  ownerAssociateId: z.string(),
  today: z.string().describe('YYYY-MM-DD.'),
  followUpsToday: rowsOrFailure,
  followUpsOverdue: rowsOrFailure.describe('Follow-ups not done dated before today (or without a date).'),
  salesPastClosingDate: rowsOrFailure,
  openRequests: rowsOrFailure,
  truncated: z.boolean().describe('True when a part had more rows than the 200 read.'),
};

export const staleSalesOutputShape = {
  today: z.string(),
  openSalesChecked: z.number().int(),
  stale: z.array(z.record(z.string(), z.unknown())).describe('Archive rows of the sales, each with nextActivity (YYYY-MM-DD or null).'),
  count: z.number().int(),
  truncated: z.boolean().describe('True when there were more open sales than the 500 checked.'),
};

const historyEvent = z.strictObject({
  date: z.string().nullable(),
  kind: z.enum(['followUp', 'sale', 'request']),
  id: z.string().nullable(),
  title: z.string().nullable(),
  status: z.string().nullable(),
  owner: z.string().nullable(),
});

export const customerHistoryOutputShape = {
  company: z.strictObject({ id: z.string(), name: z.string().nullable() }),
  timeline: z.array(historyEvent),
  count: z.number().int(),
  failedParts: z.strictObject({
    followUps: z.strictObject({ error: z.string() }).optional(),
    sales: z.strictObject({ error: z.string() }).optional(),
    requests: z.strictObject({ error: z.string() }).optional(),
  }),
  truncated: z.boolean().describe('True when a part had more rows than the 100 read.'),
};

export const ticketQueueOutputShape = {
  today: z.string(),
  requests: z.array(z.record(z.string(), z.unknown())).describe('Archive rows of the requests, each with ageDays (or null).'),
  count: z.number().int(),
  more: z.boolean(),
  messageMatchesCapped: z.boolean().optional(),
};

// ---- My day -------------------------------------------------------------------------------------------------------

const MY_DAY_LIMIT = 200;

/**
 * One user's day: follow-ups today and overdue ones not done, open sales whose closing date has passed, and the user's
 * active requests. Default: the signed-in user, today.
 */
export async function myDay(client: UpstreamClient, input: { ownerAssociateId?: RecordId; today?: string }): Promise<unknown> {
  const today = todayOr(input.today);
  const owner = await associateOr(client, input.ownerAssociateId);
  const [followUps, sales, tickets] = await Promise.all([
    part(client, '/v1/Appointment', {
      $select: LIST_COLUMNS.Appointment,
      $filter: `associateId associateIsOneOf (${owner}) and completed eq 0 and date before ${odataString(shiftDay(today, 1))}`,
      $orderBy: 'date asc',
      $top: MY_DAY_LIMIT,
    }),
    part(client, '/v1/Sale', {
      $select: LIST_COLUMNS.Sale,
      $filter: `associateId associateIsOneOf (${owner}) and saleStatus oneOf (${SALE_STATUS_IDS.open}) and date before ${odataString(today)}`,
      $orderBy: 'date asc',
      $top: MY_DAY_LIMIT,
    }),
    part(client, '/v1/Ticket', {
      $select: LIST_COLUMNS.Ticket,
      $filter: `ownedBy associateIsOneOf (${owner}) and status oneOf (1)`,
      $orderBy: 'createdAt asc',
      $top: MY_DAY_LIMIT,
    }),
  ]);
  // Every row of the list is dated before tomorrow; one dated today is today's, any other (also one without a date) is
  // overdue. A date that cannot be read fails the tool rather than being counted as overdue.
  let todays: typeof followUps = followUps;
  let overdue: typeof followUps = followUps;
  if (isRows(followUps)) {
    const dated = followUps.map(row => ({ row, date: decidingCellDate(row.date, 'follow-up date') }));
    todays = dated.filter(entry => entry.date === today).map(entry => entry.row);
    overdue = dated.filter(entry => entry.date !== today).map(entry => entry.row);
  }
  return {
    ownerAssociateId: owner,
    today,
    followUpsToday: todays,
    followUpsOverdue: overdue,
    salesPastClosingDate: sales,
    openRequests: tickets,
    truncated: [followUps, sales, tickets].some(rows => isRows(rows) && rows.length >= MY_DAY_LIMIT),
  };
}

// ---- Sales forecast -----------------------------------------------------------------------------------------------

const FORECAST_LIMIT = 2000;

const STATUS_BY_ID: Record<number, 'open' | 'sold' | 'lost' | 'stalled'> = { 1: 'open', 2: 'sold', 3: 'lost', 4: 'stalled' };
function saleStatusOf(value: unknown): 'open' | 'sold' | 'lost' | 'stalled' | null {
  const id = rawNumber(value);
  if (id !== null && STATUS_BY_ID[id]) return STATUS_BY_ID[id];
  const shown = (displayText(value) ?? '').toLowerCase();
  if (shown === 'open' || shown === 'sold' || shown === 'lost' || shown === 'stalled') return shown;
  return null;
}

const monthSums = z.strictObject({
  won: z.strictObject({ count: z.number().int(), amount: z.string().nullable() }),
  lost: z.strictObject({ count: z.number().int(), amount: z.string().nullable() }),
  open: z.strictObject({ count: z.number().int(), amount: z.string().nullable(), weighted: z.string().nullable() }),
  stalled: z.strictObject({ count: z.number().int(), amount: z.string().nullable() }),
});

export const forecastOutputShape = {
  dateFrom: z.string(),
  dateTo: z.string(),
  currency: z.string().nullable().describe('The currency of the sales when every sale has the same one; else null.'),
  amountsIn: amountsInShape,
  sales: z.number().int().describe('Sales counted.'),
  byMonth: z.array(
    z.strictObject({ month: z.string().describe('YYYY-MM of the closing date; none for a sale without one.') }).extend(monthSums.shape),
  ),
  byOwner: z.array(z.strictObject({ owner: z.string().nullable() }).extend(monthSums.shape)),
  byCurrency: z
    .array(z.strictObject({ ...byCurrencyRow }).extend(monthSums.shape))
    .describe('The sales in each currency, summed in that currency as entered on the sales.'),
  truncated: z.boolean().describe('True when there were more sales than the 2000 counted.'),
};

const FORECAST_BASE_COLUMNS = ['amountInBaseCurrency', 'amountWeightedInBaseCurrency'] as const;

/**
 * Won, lost, open (with weighted amount) and stalled sales by month of the closing date, by owner and by currency, for
 * a period of at most 24 months. Amounts are in the tenant's base currency when SuperOffice gives them for every sale.
 */
export async function salesForecast(
  client: UpstreamClient,
  input: { dateFrom: string; dateTo: string; ownerAssociateId?: RecordId },
): Promise<unknown> {
  if (input.dateTo < input.dateFrom) throw new Error('Refused: dateTo is before dateFrom. Nothing was sent.');
  if (daysBetween(input.dateFrom, input.dateTo) > 731) throw new Error('Refused: the period is longer than 24 months. Nothing was sent.');
  const filters = [`date after ${odataString(shiftDay(input.dateFrom, -1))}`, `date before ${odataString(shiftDay(input.dateTo, 1))}`];
  if (input.ownerAssociateId !== undefined) filters.unshift(`associateId associateIsOneOf (${idText(input.ownerAssociateId)})`);
  const answer = await client.get('/v1/Sale', {
    $select: `saleId,amount,amountWeighted,${FORECAST_BASE_COLUMNS.join(',')},currency,date,saleStatus,associateId`,
    $filter: filters.join(' and '),
    $top: FORECAST_LIMIT + 1,
    $mode: 'Full',
    $jsonSafe: true,
  });
  const rows = odataRows(nestedFailuresAsStatus(answer));
  const counted = rows.slice(0, FORECAST_LIMIT);
  const currencies = new Set(counted.map(row => displayText(row.currency) ?? ''));
  const unit = amountsIn(counted, FORECAST_BASE_COLUMNS, currencies);
  type Group = { won: MoneySum; lost: MoneySum; open: MoneySum; weighted: MoneySum; stalled: MoneySum };
  const group = (): Group => ({ won: emptyMoneySum(), lost: emptyMoneySum(), open: emptyMoneySum(), weighted: emptyMoneySum(), stalled: emptyMoneySum() });
  const months = new Map<string, Group>();
  const owners = new Map<string, Group>();
  const byCurrency = new Map<string, Group>();
  const add = (g: Group, row: Record<string, unknown>) => {
    const status = saleStatusOf(row.saleStatus);
    const amount = rawNumber(row.amount);
    const base = rawNumber(row.amountInBaseCurrency);
    if (status === 'sold') addToMoneySum(g.won, amount, base);
    else if (status === 'lost') addToMoneySum(g.lost, amount, base);
    else if (status === 'stalled') addToMoneySum(g.stalled, amount, base);
    else if (status === 'open') {
      addToMoneySum(g.open, amount, base);
      addToMoneySum(g.weighted, rawNumber(row.amountWeighted), rawNumber(row.amountWeightedInBaseCurrency));
    }
  };
  const into = (map: Map<string, Group>, key: string) => map.get(key) ?? map.set(key, group()).get(key)!;
  for (const row of counted) {
    const month = decidingCellDate(row.date, "sale's closing date")?.slice(0, 7) ?? 'none';
    add(into(months, month), row);
    add(into(owners, displayText(row.associateId) ?? ''), row);
    add(into(byCurrency, displayText(row.currency) ?? ''), row);
  }
  const shown = (g: Group, in_: AmountsIn) => ({
    won: { count: g.won.count, amount: moneyIn(g.won, in_) },
    lost: { count: g.lost.count, amount: moneyIn(g.lost, in_) },
    open: { count: g.open.count, amount: moneyIn(g.open, in_), weighted: moneyIn(g.weighted, in_) },
    stalled: { count: g.stalled.count, amount: moneyIn(g.stalled, in_) },
  });
  const count = (g: Group) => g.won.count + g.lost.count + g.open.count + g.stalled.count;
  return {
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    currency: currencies.size === 1 ? [...currencies][0] || null : null,
    amountsIn: unit,
    sales: counted.length,
    byMonth: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, g]) => ({ month, ...shown(g, unit) })),
    byOwner: [...owners.entries()].map(([owner, g]) => ({ owner: owner || null, ...shown(g, unit) })),
    byCurrency: [...byCurrency.entries()].map(([currency, g]) => ({ currency: currency || null, count: count(g), ...shown(g, 'saleCurrency') })),
    truncated: rows.length > FORECAST_LIMIT,
  };
}

// ---- Stale sales --------------------------------------------------------------------------------------------------

const STALE_LIMIT = 500;

/**
 * Open sales with no next activity planned: no follow-up ahead (the sale's next due date is empty or has passed).
 * Optionally for one owner, and only those whose closing date is before a date. Largest amounts first.
 */
export async function staleSales(
  client: UpstreamClient,
  input: { ownerAssociateId?: RecordId; closingBefore?: string; today?: string },
): Promise<unknown> {
  const today = todayOr(input.today);
  const filters = [`saleStatus oneOf (${SALE_STATUS_IDS.open})`];
  if (input.ownerAssociateId !== undefined) filters.push(`associateId associateIsOneOf (${idText(input.ownerAssociateId)})`);
  if (input.closingBefore) filters.push(`date before ${odataString(input.closingBefore)}`);
  const answer = await client.get('/v1/Sale', {
    $select: LIST_COLUMNS.Sale,
    $filter: filters.join(' and '),
    $top: STALE_LIMIT + 1,
    $jsonSafe: true,
  });
  const rows = odataRows(nestedFailuresAsStatus(answer));
  const open = rows.slice(0, STALE_LIMIT);
  const stale = open
    .map(row => ({ row, next: decidingCellDate(row.nextDueDate, "sale's next activity date") }))
    .filter(({ next }) => next === null || next < today)
    .sort((a, b) => (rawNumber(b.row.amount) ?? 0) - (rawNumber(a.row.amount) ?? 0))
    .map(({ row, next }) => ({ ...row, nextActivity: next }));
  return { today, openSalesChecked: open.length, stale, count: stale.length, truncated: rows.length > STALE_LIMIT };
}

// ---- Customer history ---------------------------------------------------------------------------------------------

const HISTORY_PART = 100;

/**
 * What has happened with one company over time, newest first: its follow-ups (done and planned), sales and requests
 * as one timeline. Optionally from a date. A part that cannot be read is reported in its place.
 */
export async function customerHistory(client: UpstreamClient, input: { companyId: RecordId; dateFrom?: string }): Promise<unknown> {
  const id = encodePathParam(idText(input.companyId), 'companyId');
  const company = record(nestedFailuresAsStatus(await client.get(`/v1/Contact/${id}`)));
  const query = (select: string, orderBy: string) => ({ $select: select, $orderBy: orderBy, $top: HISTORY_PART });
  const [followUps, sales, tickets] = await Promise.all([
    part(client, `/v1/Contact/${id}/Appointments`, query(LIST_COLUMNS.Appointment, 'date desc')),
    part(client, `/v1/Contact/${id}/Sales`, query(LIST_COLUMNS.Sale, 'date desc')),
    part(client, `/v1/Contact/${id}/Tickets`, query(LIST_COLUMNS.Ticket, 'createdAt desc')),
  ]);
  type Event = { date: string | null; kind: 'followUp' | 'sale' | 'request'; id: string | null; title: string | null; status: string | null; owner: string | null };
  const events: Event[] = [];
  if (isRows(followUps)) {
    for (const row of followUps) {
      events.push({
        date: cellDate(row.date),
        kind: 'followUp',
        id: displayText(row.appointmentId),
        title: displayText(row.text),
        status: displayText(row.completed),
        owner: displayText(row.associateId),
      });
    }
  }
  if (isRows(sales)) {
    for (const row of sales) {
      events.push({
        date: cellDate(row.date),
        kind: 'sale',
        id: displayText(row.saleId),
        title: displayText(row.heading),
        status: displayText(row.saleStatus),
        owner: displayText(row.associateId),
      });
    }
  }
  if (isRows(tickets)) {
    for (const row of tickets) {
      events.push({
        date: cellDate(row.createdAt),
        kind: 'request',
        id: displayText(row.ticketId),
        title: displayText(row.title),
        status: displayText(row.ticketStatusName) ?? displayText(row.status),
        owner: displayText(row.ownedBy),
      });
    }
  }
  const from = input.dateFrom;
  const timeline = events
    .filter(event => !from || (event.date !== null && event.date >= from))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const failed = (value: unknown) => (isRows(value) ? undefined : value);
  return {
    company: { id: idString(company.ContactId) ?? idText(input.companyId), name: text(company.Name) },
    timeline,
    count: timeline.length,
    failedParts: {
      ...(failed(followUps) ? { followUps: failed(followUps) } : {}),
      ...(failed(sales) ? { sales: failed(sales) } : {}),
      ...(failed(tickets) ? { requests: failed(tickets) } : {}),
    },
    truncated: [followUps, sales, tickets].some(rows => isRows(rows) && rows.length >= HISTORY_PART),
  };
}

// ---- Ticket queue -------------------------------------------------------------------------------------------------

const TICKET_STATUS_IDS: Record<TicketStatus, number> = { active: 1, closed: 2, postponed: 3 };
const MESSAGE_MATCH_LIMIT = 200;

/**
 * The queue of requests: by owner, priority, status (default active) and age, and optionally only those whose title or
 * messages contain a text. Oldest first, each with its age in days.
 */
export async function ticketQueue(
  client: UpstreamClient,
  input: {
    ownerAssociateId?: RecordId;
    priorityId?: RecordId;
    status?: TicketStatus;
    olderThanDays?: number;
    text?: string;
    today?: string;
    top?: number;
  },
): Promise<unknown> {
  const today = todayOr(input.today);
  const top = input.top ?? 50;
  const filters = [`status oneOf (${TICKET_STATUS_IDS[input.status ?? 'active']})`];
  if (input.ownerAssociateId !== undefined) filters.push(`ownedBy associateIsOneOf (${idText(input.ownerAssociateId)})`);
  if (input.priorityId !== undefined) filters.push(`priorityId oneOf (${idText(input.priorityId)})`);
  if (input.olderThanDays !== undefined) filters.push(`createdAt before ${odataString(shiftDay(today, -input.olderThanDays))}`);
  const list = async (extra: string[]) => {
    const answer = await client.get('/v1/Ticket', {
      $select: LIST_COLUMNS.Ticket,
      $filter: [...filters, ...extra].join(' and '),
      $orderBy: 'createdAt asc',
      $top: top,
      $jsonSafe: true,
    });
    return odataRows(nestedFailuresAsStatus(answer));
  };
  let found: Array<Record<string, unknown>>;
  let matchedInMessages: string[] | undefined;
  if (input.text) {
    // Requests whose title contains the text, and those whose messages do (from the messages list), merged.
    const matches = await client.get('/v1/TicketMessage', {
      $select: 'ticketId',
      $filter: `body contains ${odataString(input.text)}`,
      $top: MESSAGE_MATCH_LIMIT,
      $jsonSafe: true,
    });
    matchedInMessages = [
      ...new Set(
        odataRows(nestedFailuresAsStatus(matches))
          .map(row => idString(rawNumber(row.ticketId) ?? displayText(row.ticketId)))
          .filter((id): id is string => id !== null),
      ),
    ];
    const byTitle = await list([`title contains ${odataString(input.text)}`]);
    const byMessage = matchedInMessages.length > 0 ? await list([`ticketId oneOf (${matchedInMessages.join(',')})`]) : [];
    const seen = new Set<string>();
    found = [...byTitle, ...byMessage]
      .filter(row => {
        const id = displayText(row.ticketId) ?? '';
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .sort((a, b) => (cellDate(a.createdAt) ?? '').localeCompare(cellDate(b.createdAt) ?? ''))
      .slice(0, top);
  } else {
    found = await list([]);
  }
  const rows = found.map(row => {
    const created = cellDate(row.createdAt);
    return { ...row, ageDays: created ? daysBetween(created, today) : null };
  });
  return {
    today,
    requests: rows,
    count: rows.length,
    more: rows.length === top,
    ...(matchedInMessages !== undefined ? { messageMatchesCapped: matchedInMessages.length >= MESSAGE_MATCH_LIMIT } : {}),
  };
}

export { TICKET_STATUSES };
