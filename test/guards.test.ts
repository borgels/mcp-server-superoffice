// Guards on changes and answers: the date activities move from with a person, the not-done and repeating checks on
// follow-ups, notify set on every saved request and message, the project member types, loopback addresses in the
// gateway, and SuperOffice's entity metadata left out of answers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSuperofficeGateway } from '../src/gateway.js';
import { SuperofficeClient } from '../src/superoffice/client.js';
import { withoutEntityMetadata } from '../src/superoffice/values.js';
import { BASE, gateway, stubFetch } from './helpers.js';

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

describe('move_person', () => {
  it('sends the date activities move from, the given one or today', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Person/21/MoveTo/12`]: { status: 204 } });
    const given = await gw.callTool('move_person', { personId: 21, toCompanyId: 12, moveActivitiesFrom: '2026-11-01' });
    expect(given.isError).toBeUndefined();
    expect(given.structuredContent).toMatchObject({ activitiesMovedFrom: '2026-11-01' });
    expect(calls(fetchImpl)[0]!.url.searchParams.get('moveAfterDate')).toBe('2026-11-01T00:00:00');
    await gw.callTool('move_person', { personId: 21, toCompanyId: 12 });
    const today = new Date().toISOString().slice(0, 10);
    expect(calls(fetchImpl)[1]!.url.searchParams.get('moveAfterDate')).toBe(`${today}T00:00:00`);
    expect((await gw.callTool('move_person', { personId: 21, toCompanyId: 12, moveActivitiesFrom: '2026-02-30' })).isError).toBe(true);
    expect(calls(fetchImpl)).toHaveLength(2);
  });
});

describe('participants of a follow-up', () => {
  it('are added only to one SuperOffice says is not done, that does not repeat and is not an invitation from someone else', async () => {
    for (const current of [
      { AppointmentId: 21, Completed: 'NotStarted', Status: 'Completed', Participants: [] },
      { AppointmentId: 21, Participants: [] },
      { AppointmentId: 21, Completed: 'NotStarted', Recurrence: { RecurrenceId: 4 }, Participants: [] },
      { AppointmentId: 21, Completed: 'NotStarted', BookingType: 'Participant', Participants: [] },
    ]) {
      const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/Appointment/21`]: { body: current } });
      const result = await gw.callTool('add_followup_participants', { appointmentId: 21, participants: [{ personId: 12 }] });
      expect(result.isError, JSON.stringify(current)).toBe(true);
      expect(calls(fetchImpl).filter(call => call.method === 'PATCH')).toEqual([]);
    }
  });
});

describe('update_followup', () => {
  it('does not move a repeating follow-up or change its owner, and still changes its title', async () => {
    const routes = {
      [`GET ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21, Completed: 'NotStarted', Recurrence: { RecurrenceId: 4 } } },
      [`PATCH ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21 } },
    };
    const { gw, fetchImpl } = gateway(routes);
    for (const change of [{ start: '2026-12-20T09:00', end: '2026-12-20T10:00' }, { ownerAssociateId: 7 }] as Array<Record<string, string | number>>) {
      const result = await gw.callTool('update_followup', { appointmentId: 21, ...change });
      expect(result.isError, JSON.stringify(change)).toBe(true);
    }
    expect(calls(fetchImpl).filter(call => call.method === 'PATCH')).toEqual([]);
    expect((await gw.callTool('update_followup', { appointmentId: 21, title: 'Ny titel' })).isError).toBeUndefined();
    expect(calls(fetchImpl).filter(call => call.method === 'PATCH')).toHaveLength(1);
  });

  it('moves a follow-up that does not repeat, after reading it', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21, Completed: 'NotStarted' } },
      [`PATCH ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21 } },
    });
    expect((await gw.callTool('update_followup', { appointmentId: 21, start: '2026-12-20T09:00', end: '2026-12-20T10:00' })).isError).toBeUndefined();
    expect(calls(fetchImpl).map(call => call.method)).toEqual(['GET', 'PATCH']);
  });
});

describe('notify', () => {
  it('is false on a new request, its first note, an internal note and a saved reply', async () => {
    const { gw, fetchImpl } = gateway({
      [`POST ${BASE}/v1/Ticket`]: { status: 201, body: { TicketId: 51 } },
      [`POST ${BASE}/v1/TicketMessage`]: { status: 201, body: { EjMessageId: 71 } },
      [`GET ${BASE}/v1/Ticket/51`]: { body: { TicketId: 51, Title: 'Levering', Person: { Email: 'ida@nordlys.example' } } },
      [`POST ${BASE}/v1/TicketMessage/71/Send`]: { body: true },
    });
    await gw.callTool('create_ticket', { title: 'Levering', message: 'Kunden ringede' });
    await gw.callTool('add_ticket_note', { ticketId: 51, text: 'Intern' });
    await gw.callTool('send_ticket_reply', { ticketId: 51, text: 'Hej Ida' });
    const saves = calls(fetchImpl).filter(call => call.method === 'POST' && /\/v1\/(Ticket|TicketMessage)$/.test(call.url.pathname));
    expect(saves).toHaveLength(4);
    for (const save of saves) expect(save.url.searchParams.get('notify'), save.url.pathname).toBe('false');
  });
});

describe('list_values', () => {
  it('reads the project member types from the MDO list', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/MDOList/pmembtype`]: { body: [{ Id: 1, Name: 'Projektleder' }] } });
    const result = await gw.callTool('list_values', { list: 'PMembType' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ list: 'PMembType', items: [{ Id: 1, Name: 'Projektleder' }] });
    expect(calls(fetchImpl)[0]!.url.searchParams.get('flat')).toBe('true');
  });
});

describe('a loopback base URL', () => {
  const local = 'http://127.0.0.1:8080/Cust12345/api';

  it('is refused by the gateway unless the host allows it', () => {
    const fetchImpl = stubFetch({}) as unknown as typeof fetch;
    const accessToken = 'Zq7pX2vK9mWb4TnR8yLc3HdJ6fGs1QeU';
    expect(() => createSuperofficeGateway({ accessToken, baseUrl: local, fetchImpl })).toThrow(/loopback/);
    expect(() => createSuperofficeGateway({ accessToken, baseUrl: 'http://localhost/Cust12345/api', fetchImpl })).toThrow(/loopback/);
    expect(() => createSuperofficeGateway({ accessToken, baseUrl: local, fetchImpl, allowLoopbackBaseUrl: true })).not.toThrow();
  });

  it('is still allowed in the standalone server, for local mocks', () => {
    expect(() => new SuperofficeClient({ accessToken: 'k', baseUrl: local })).not.toThrow();
    expect(() => new SuperofficeClient({ accessToken: 'k', baseUrl: local, allowLoopbackBaseUrl: false })).toThrow(/loopback/);
  });
});

describe('entity metadata', () => {
  it('is left out of every answer: links, table rights and field properties, at any depth', async () => {
    const sale = {
      SaleId: 901,
      Heading: 'Licenser',
      TableRight: { Mask: 'FULL', Reason: '' },
      FieldProperties: { Amount: { FieldRight: { Mask: 'FULL' }, FieldType: 'System.Decimal', FieldLength: 0 } },
      _Links: { Self: 'x' },
      Contact: { ContactId: 11, TableRight: { Mask: 'Read' }, FieldProperties: {} },
    };
    const { gw } = gateway({ [`GET ${BASE}/v1/Sale/901`]: { body: sale } });
    const result = await gw.callTool('get_sale', { saleId: 901 });
    expect(result.structuredContent).toEqual({ SaleId: 901, Heading: 'Licenser', Contact: { ContactId: 11 } });
    expect(withoutEntityMetadata([{ _Links: 1, a: [{ TableRight: 2, b: 3 }] }])).toEqual([{ a: [{ b: 3 }] }]);
  });
});
