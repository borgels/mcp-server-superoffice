// The answers to the questions of a working day: which lists each tool reads with which filters, and how it puts the
// rows together.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cellDate, readCellDate } from '../src/superoffice/domain.js';
import { BASE, gateway, texts } from './helpers.js';

const originalEnv = { ...process.env };
beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('SUPEROFFICE_')) delete process.env[name];
  }
  process.env.SUPEROFFICE_ENABLE_WRITES = 'true';
});
afterEach(() => {
  process.env = { ...originalEnv };
});

type Call = { method: string; url: URL; body: unknown };
function calls(fetchImpl: { mock: { calls: unknown[][] } }): Call[] {
  return (fetchImpl.mock.calls as Array<[string, RequestInit | undefined]>).map(([url, init]) => ({
    method: init?.method ?? 'GET',
    url: new URL(url),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }));
}
/** The answer in the tool's fixed form: structuredContent must be there (the answer fits the declared output form). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function inForm(result: { structuredContent?: unknown; isError?: boolean }): any {
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toBeDefined();
  return result.structuredContent;
}
const filterOf = (list: Call[], path: string) => list.find(call => call.url.pathname.endsWith(path))?.url.searchParams.get('$filter');

describe('dates in list rows', () => {
  it('reads ISO, raw and display dates, and an empty date as null', () => {
    expect(cellDate('2026-12-08T10:00:00')).toBe('2026-12-08');
    expect(cellDate({ RawValue: '[DT:12/31/2026 00:00:00.0000000]', DisplayValue: '31.12.2026' })).toBe('2026-12-31');
    expect(cellDate('1753-01-01T00:00:00')).toBeNull();
    expect(cellDate('')).toBeNull();
  });

  it('tells an empty date from one that cannot be read', () => {
    expect(readCellDate(undefined)).toEqual({ kind: 'empty' });
    expect(readCellDate('')).toEqual({ kind: 'empty' });
    expect(readCellDate({ RawValue: '', DisplayValue: '' })).toEqual({ kind: 'empty' });
    expect(readCellDate('1753-01-01T00:00:00')).toEqual({ kind: 'empty' });
    expect(readCellDate('[DT:01/01/1753 00:00:00.0000000]')).toEqual({ kind: 'empty' });
    expect(readCellDate('8. december 2026')).toEqual({ kind: 'unreadable' });
    expect(readCellDate({ RawValue: '', DisplayValue: '08.12.2026' })).toEqual({ kind: 'unreadable' });
    expect(readCellDate(20261208)).toEqual({ kind: 'unreadable' });
  });

  it('fails my_day, stale_sales and sales_forecast on a date that cannot be read, instead of calling it overdue', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/User/currentPrincipal`]: { body: { AssociateId: 5 } },
      [`GET ${BASE}/v1/Appointment`]: { body: { value: [{ appointmentId: 1, date: '8. december 2026' }] } },
      [`GET ${BASE}/v1/Sale`]: { body: { value: [{ saleId: 1, amount: 10, nextDueDate: 'snart', date: 'snart', saleStatus: 1 }] } },
      [`GET ${BASE}/v1/Ticket`]: { body: { value: [] } },
    });
    for (const [tool, input] of [
      ['my_day', { today: '2026-12-08' }],
      ['stale_sales', { today: '2026-12-08' }],
      ['sales_forecast', { dateFrom: '2026-01-01', dateTo: '2026-12-31' }],
    ] as const) {
      const result = await gw.callTool(tool, input);
      expect(result.isError, tool).toBe(true);
      expect(texts(result)[0], tool).toContain('cannot read');
    }
  });
});

describe('my day', () => {
  it("reads the signed-in user's follow-ups, overdue sales and active requests, and splits today from overdue", async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/User/currentPrincipal`]: { body: { AssociateId: 5 } },
      [`GET ${BASE}/v1/Appointment`]: {
        body: { value: [{ appointmentId: 1, date: '2026-12-01T09:00:00' }, { appointmentId: 2, date: '2026-12-08T13:00:00' }] },
      },
      [`GET ${BASE}/v1/Sale`]: { body: { value: [{ saleId: 31, date: '2026-11-30' }] } },
      [`GET ${BASE}/v1/Ticket`]: { status: 500, body: {} },
    });
    const result = await gw.callTool('my_day', { today: '2026-12-08' });
    const data = inForm(result);
    expect(data).toMatchObject({
      ownerAssociateId: '5',
      followUpsToday: [{ appointmentId: 2 }],
      followUpsOverdue: [{ appointmentId: 1 }],
      salesPastClosingDate: [{ saleId: 31 }],
      openRequests: { error: expect.stringContaining('HTTP 500') },
    });
    const list = calls(fetchImpl);
    expect(filterOf(list, '/v1/Appointment')).toBe("associateId associateIsOneOf (5) and completed eq 0 and date before '2026-12-09'");
    expect(filterOf(list, '/v1/Sale')).toBe("associateId associateIsOneOf (5) and saleStatus oneOf (1) and date before '2026-12-08'");
    expect(filterOf(list, '/v1/Ticket')).toBe('ownedBy associateIsOneOf (5) and status oneOf (1)');
  });
});

describe('sales forecast', () => {
  it('sums won, lost, open and stalled by month and salesperson', async () => {
    const row = (id: number, date: string, status: number, amount: number, weighted: number, owner: string) => ({
      saleId: id,
      date: { RawValue: `[DT:${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)} 00:00:00]`, DisplayValue: date },
      saleStatus: { RawValue: `[I:${status}]`, DisplayValue: '' },
      amount: { RawValue: `[F:${amount}]` },
      amountWeighted: { RawValue: `[F:${weighted}]` },
      currency: { DisplayValue: 'DKK' },
      associateId: { DisplayValue: owner },
    });
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Sale`]: {
        body: {
          value: [
            row(1, '2026-01-10', 2, 1000, 1000, 'Kim'),
            row(2, '2026-01-20', 3, 500, 0, 'Kim'),
            row(3, '2026-02-05', 1, 2000, 1000, 'Ida'),
            row(4, '2026-02-06', 4, 300, 0, 'Ida'),
          ],
        },
      },
    });
    const result = await gw.callTool('sales_forecast', { dateFrom: '2026-01-01', dateTo: '2026-03-31' });
    expect(result.isError).toBeUndefined();
    const data = result.structuredContent as Record<string, unknown>;
    expect(data.currency).toBe('DKK');
    expect(data.byMonth).toEqual([
      { month: '2026-01', won: { count: 1, amount: '1000.00' }, lost: { count: 1, amount: '500.00' }, open: { count: 0, amount: '0.00', weighted: '0.00' }, stalled: { count: 0, amount: '0.00' } },
      { month: '2026-02', won: { count: 0, amount: '0.00' }, lost: { count: 0, amount: '0.00' }, open: { count: 1, amount: '2000.00', weighted: '1000.00' }, stalled: { count: 1, amount: '300.00' } },
    ]);
    expect(filterOf(calls(fetchImpl), '/v1/Sale')).toBe("date after '2025-12-31' and date before '2026-04-01'");
  });

  it('sums mixed currencies in the base currency, and each currency as entered', async () => {
    const cell = (value: string) => ({ RawValue: value, DisplayValue: value });
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Sale`]: {
        body: {
          value: [
            { date: '2026-01-10', saleStatus: { RawValue: '[I:2]' }, amount: cell('[F:1000]'), amountInBaseCurrency: cell('[F:1000]'), amountWeighted: cell('[F:1000]'), amountWeightedInBaseCurrency: cell('[F:1000]'), currency: cell('DKK'), associateId: cell('Kim') },
            { date: '2026-01-20', saleStatus: { RawValue: '[I:2]' }, amount: cell('[F:100]'), amountInBaseCurrency: cell('[F:746]'), amountWeighted: cell('[F:100]'), amountWeightedInBaseCurrency: cell('[F:746]'), currency: cell('EUR'), associateId: cell('Kim') },
          ],
        },
      },
    });
    const data = inForm(await gw.callTool('sales_forecast', { dateFrom: '2026-01-01', dateTo: '2026-03-31' }));
    expect(data).toMatchObject({ currency: null, amountsIn: 'baseCurrency' });
    expect(data.byMonth[0].won).toEqual({ count: 2, amount: '1746.00' });
    expect(data.byCurrency).toEqual([
      expect.objectContaining({ currency: 'DKK', count: 1, won: { count: 1, amount: '1000.00' } }),
      expect.objectContaining({ currency: 'EUR', count: 1, won: { count: 1, amount: '100.00' } }),
    ]);
    expect(calls(fetchImpl)[0]!.url.searchParams.get('$select')).toContain('amountInBaseCurrency');
  });

  it('refuses a period that is reversed or longer than 24 months before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    expect((await gw.callTool('sales_forecast', { dateFrom: '2026-12-01', dateTo: '2026-01-01' })).isError).toBe(true);
    expect((await gw.callTool('sales_forecast', { dateFrom: '2024-01-01', dateTo: '2026-12-31' })).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('stale sales', () => {
  it('keeps open sales with no next activity ahead, largest first', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/Sale`]: {
        body: {
          value: [
            { saleId: 1, amount: 100, nextDueDate: '2026-12-20' },
            { saleId: 2, amount: 300, nextDueDate: '' },
            { saleId: 3, amount: 900, nextDueDate: '2026-11-01' },
          ],
        },
      },
    });
    const result = await gw.callTool('stale_sales', { today: '2026-12-08' });
    const data = inForm(result);
    expect(data.stale.map((sale: { saleId: number }) => sale.saleId)).toEqual([3, 2]);
    expect(data.openSalesChecked).toBe(3);
  });
});

describe('customer history', () => {
  it('puts follow-ups, sales and requests in one timeline, newest first, and reports a part that failed', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/Contact/11`]: { body: { ContactId: 11, Name: 'Nordlys' } },
      [`GET ${BASE}/v1/Contact/11/Appointments`]: { body: { value: [{ appointmentId: 1, date: '2026-10-01T09:00:00', text: 'Møde' }] } },
      [`GET ${BASE}/v1/Contact/11/Sales`]: { body: { value: [{ saleId: 31, date: '2026-12-01', heading: 'Licenser' }] } },
    });
    const result = await gw.callTool('customer_history', { companyId: 11 });
    const data = inForm(result);
    expect(data.company).toEqual({ id: '11', name: 'Nordlys' });
    expect(data.timeline.map((event: { kind: string }) => event.kind)).toEqual(['sale', 'followUp']);
    expect(data.failedParts.requests).toMatchObject({ error: expect.stringContaining('HTTP 404') });
  });
});

describe('request queue', () => {
  it('filters by owner, priority and age, and finds a text in titles and messages', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/TicketMessage`]: { body: { value: [{ ticketId: 52 }, { ticketId: 52 }, { ticketId: 53 }] } },
      [`GET ${BASE}/v1/Ticket`]: { body: { value: [{ ticketId: 52, createdAt: '2026-12-01T08:00:00' }] } },
    });
    const result = await gw.callTool('ticket_queue', { ownerAssociateId: 5, priorityId: 2, olderThanDays: 3, text: 'faktura', today: '2026-12-08' });
    expect(result.isError).toBeUndefined();
    const data = inForm(result);
    expect(data.requests).toEqual([{ ticketId: 52, createdAt: '2026-12-01T08:00:00', ageDays: 7 }]);
    const tickets = calls(fetchImpl).filter(call => call.url.pathname.endsWith('/v1/Ticket')).map(call => call.url.searchParams.get('$filter'));
    const base = "status oneOf (1) and ownedBy associateIsOneOf (5) and priorityId oneOf (2) and createdAt before '2026-12-05'";
    expect(tickets).toEqual([`${base} and title contains 'faktura'`, `${base} and ticketId oneOf (52,53)`]);
  });
});

describe('postponing a request', () => {
  it('sets the status and the time it becomes active again, and refuses one without the other', async () => {
    const { gw, fetchImpl } = gateway({ [`PATCH ${BASE}/v1/Ticket/51`]: { body: { TicketId: 51 } } });
    const ok = await gw.callTool('update_ticket', { ticketId: 51, status: 'postponed', postponeUntil: '2026-12-15T08:00' });
    expect(ok.isError).toBeUndefined();
    expect(calls(fetchImpl)[0]!.body).toEqual([
      // PostponedSpecific: SuperOffice keeps the Activate time given and stores the status as Postponed.
      { op: 'replace', path: '/BaseStatus', value: 'PostponedSpecific' },
      { op: 'replace', path: '/Activate', value: '2026-12-15T08:00:00' },
    ]);
    expect((await gw.callTool('update_ticket', { ticketId: 51, status: 'postponed' })).isError).toBe(true);
    expect((await gw.callTool('update_ticket', { ticketId: 51, postponeUntil: '2026-12-15T08:00' })).isError).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
