// The SuperOffice tools against answers shaped like SuperOffice's published REST reference (made-up values): which
// requests each tool sends, the bodies of changes, the checks before a delete, and the writes the client refuses.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { superofficeToolCatalog } from '../src/gateway.js';
import { SuperofficeClient } from '../src/superoffice/client.js';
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

describe('the client', () => {
  it('refuses every write outside the fixed list before anything is sent', async () => {
    let sent = 0;
    const client = new SuperofficeClient({
      accessToken: 'token-0123456789abcdef',
      baseUrl: BASE,
      fetchImpl: async () => {
        sent += 1;
        return Response.json({});
      },
    });
    for (const attempt of [
      () => client.post('/v1/User', {}),
      () => client.put('/v1/User/5', {}),
      () => client.put('/v1/Contact/5', {}),
      () => client.patch('/v1/User/5', []),
      () => client.delete('/v1/Contact/5'),
      () => client.delete('/v1/Sale/5'),
      () => client.post('/v1/List/Category/Items', {}),
      () => client.put('/v1/Contact/UdefLayout', {}),
      () => client.post('/v1/Contact/5/MergeTo/6', {}),
      () => client.post('/../../Cust99999/api/v1/Contact', {}),
    ]) {
      await expect(attempt()).rejects.toThrow('not among the writes');
    }
    expect(sent).toBe(0);
  });

  it('takes only a tenant web API address on superoffice.com', () => {
    const make = (baseUrl: string) => () => new SuperofficeClient({ accessToken: 'k', baseUrl });
    expect(make('https://online3.superoffice.com/Cust98765/api')).not.toThrow();
    expect(make('https://sod.superoffice.com/Cust12345/api/')).not.toThrow();
    expect(make('https://sod.superoffice.com/Cust12345')).toThrow('tenant web API address');
    expect(make('https://sod.superoffice.com/Cust12345/api/v1')).toThrow('tenant web API address');
    expect(make('https://superoffice.example.com/Cust12345/api')).toThrow('superoffice.com');
  });
});

describe('reads', () => {
  it('builds the list filter from the input, with quotes doubled', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/Contact`]: { body: { value: [{ contactId: 1, name: "Bager O'Hara" }] } } });
    const result = await gw.callTool('find_companies', { query: "O'Hara", ownerAssociateId: 5, top: 1 });
    expect(result.isError).toBeUndefined();
    const url = calls(fetchImpl)[0]!.url;
    expect(url.searchParams.get('$filter')).toBe("name contains 'O''Hara' and associateId associateIsOneOf (5)");
    expect(url.searchParams.get('$top')).toBe('1');
    expect(url.searchParams.get('$select')).toContain('contactId,name');
    expect(result.structuredContent).toEqual({ companies: [{ contactId: 1, name: "Bager O'Hara" }], count: 1, nextSkip: 1 });
  });

  it('filters sales by status and closing period, the period inclusive', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/Sale`]: { body: { value: [] } } });
    await gw.callTool('find_sales', { status: 'stalled', dateFrom: '2027-01-01', dateTo: '2027-03-31' });
    expect(calls(fetchImpl)[0]!.url.searchParams.get('$filter')).toBe(
      "saleStatus oneOf (4) and date after '2026-12-31' and date before '2027-04-01'",
    );
  });

  it('gives the overview of a company even when a part cannot be read', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/Contact/11`]: { body: { ContactId: 11, Name: 'Nordlys' } },
      [`GET ${BASE}/v1/Contact/11/Persons`]: { body: { value: [{ personId: 21 }] } },
      [`GET ${BASE}/v1/Contact/11/Sales`]: { body: { value: [] } },
      [`GET ${BASE}/v1/Contact/11/Appointments`]: { body: { value: [] } },
      [`GET ${BASE}/v1/Contact/11/Tickets`]: { status: 403, body: { Message: 'no service licence' } },
      [`GET ${BASE}/v1/Contact/11/Activities`]: { body: { value: [] } },
    });
    const result = await gw.callTool('company_overview', { companyId: '11' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      company: { id: '11', name: 'Nordlys' },
      persons: [{ personId: 21 }],
      tickets: { error: 'SuperOffice API request failed with HTTP 403' },
    });
    expect(JSON.stringify(result)).not.toContain('licence');
  });

  it('reads a request with its messages', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/Ticket/51`]: { body: { TicketId: 51, Title: 'Levering' } },
      [`GET ${BASE}/v1/Ticket/51/Messages`]: {
        body: { value: [{ ticketMessageId: 1, createdAt: '2026-12-01T09:00:00', author: 'ida@nordlys.example', slevel: 'External', body: 'Hej' }] },
      },
    });
    const result = await gw.callTool('get_ticket', { ticketId: 51 });
    const answer = result.structuredContent as { ticket: Record<string, unknown>; messages: unknown[]; notice: string };
    expect(answer.ticket).toMatchObject({ id: '51', title: 'Levering' });
    expect(answer.messages).toEqual([
      { id: '1', createdAt: '2026-12-01T09:00:00', author: 'ida@nordlys.example', visibility: 'external', outsideSender: true, text: 'Hej' },
    ]);
    expect(answer.notice).toContain('outside the company');
    expect(answer.notice).toContain("request's title");
  });

  it('reads only the lists it names', async () => {
    const { gw } = gateway({});
    const result = await gw.callTool('list_values', { list: 'UserGroup' });
    expect(result.isError).toBe(true);
  });
});

describe('changes', () => {
  it('creates a company from the fields given', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Contact`]: { status: 201, body: { ContactId: 12 } } });
    const result = await gw.callTool('create_company', {
      name: 'Fjordhus A/S',
      orgNr: '87654321',
      phone: '+45 11 22 33 44',
      email: 'post@fjordhus.example',
      categoryId: '2',
      ownerAssociateId: 5,
    });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl)[0]!.body).toEqual({
      Name: 'Fjordhus A/S',
      OrgNr: '87654321',
      Phones: [{ Value: '+45 11 22 33 44' }],
      Emails: [{ Value: 'post@fjordhus.example' }],
      Category: { Id: 2 },
      Associate: { AssociateId: 5 },
    });
  });

  it('changes only the fields given, and replaces the first phone number', async () => {
    const current = {
      ContactId: 11,
      Name: 'Nordlys',
      Phones: [{ Value: '+45 70 20 30 40', Description: 'Hovednummer' }, { Value: '+45 70 20 30 49', Description: 'Fax' }],
      Description: 'Gammel tekst',
    };
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Contact/11`]: { body: current },
      [`PATCH ${BASE}/v1/Contact/11`]: { body: current },
      [`GET ${BASE}/v1/Contact/12`]: { body: { ContactId: 12, Phones: [] } },
      [`PATCH ${BASE}/v1/Contact/12`]: { body: { ContactId: 12 } },
    });
    const result = await gw.callTool('update_company', { companyId: '11', phone: '+45 70 20 30 41', name: 'Nordlys A/S' });
    expect(result.isError).toBeUndefined();
    const patch = calls(fetchImpl).find(call => call.method === 'PATCH')!;
    expect(patch.body).toEqual([
      { op: 'replace', path: '/Name', value: 'Nordlys A/S' },
      { op: 'replace', path: '/Phones/0/Value', value: '+45 70 20 30 41' },
    ]);
    // Without a first phone number one is added.
    await gw.callTool('update_company', { companyId: '12', phone: '+45 70 20 30 42' });
    expect(calls(fetchImpl).filter(call => call.method === 'PATCH')[1]!.body).toEqual([
      { op: 'add', path: '/Phones/-', value: { Value: '+45 70 20 30 42' } },
    ]);
  });

  it('changes a field with one PATCH and no read, so a colleague\'s change to another field is kept', async () => {
    const { gw, fetchImpl } = gateway({ [`PATCH ${BASE}/v1/Person/21`]: { body: { PersonId: 21, Title: 'Indkøber' } } });
    const result = await gw.callTool('update_person', { personId: 21, title: 'Indkøber', retired: false });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl).map(call => call.method)).toEqual(['PATCH']);
    expect(calls(fetchImpl)[0]!.body).toEqual([
      { op: 'replace', path: '/Title', value: 'Indkøber' },
      { op: 'replace', path: '/Retired', value: false },
    ]);
  });

  it('reads a follow-up first only when one end of its time moves, and refuses an end before the start', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/41`]: { body: { AppointmentId: 41, StartDate: '2026-12-10T10:00:00', EndDate: '2026-12-10T11:00:00' } },
      [`PATCH ${BASE}/v1/Appointment/41`]: { body: { AppointmentId: 41 } },
    });
    const done = await gw.callTool('update_followup', { appointmentId: 41, completed: true });
    expect(done.isError).toBeUndefined();
    expect(calls(fetchImpl).map(call => call.method)).toEqual(['PATCH']);
    const refused = await gw.callTool('update_followup', { appointmentId: 41, end: '2026-12-10T09:00' });
    expect(refused.isError).toBe(true);
    expect(calls(fetchImpl).map(call => call.method)).toEqual(['PATCH', 'GET']);
  });

  it('never marks a follow-up that is done as not done again, checked right before the change', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/41`]: { body: { AppointmentId: 41, Completed: 'Started' } },
      [`PATCH ${BASE}/v1/Appointment/41`]: { body: { AppointmentId: 41 } },
      [`GET ${BASE}/v1/Appointment/42`]: { body: { AppointmentId: 42, Completed: 'Completed' } },
      [`GET ${BASE}/v1/Appointment/43`]: { body: { AppointmentId: 43 } },
      [`GET ${BASE}/v1/Appointment/44`]: { body: { AppointmentId: 44, Completed: 'NotStarted', Status: 'Completed' } },
    });
    expect((await gw.callTool('update_followup', { appointmentId: 41, completed: false })).isError).toBeUndefined();
    for (const id of [42, 43, 44]) {
      const result = await gw.callTool('update_followup', { appointmentId: id, completed: false, title: 'x' });
      expect(result.isError, String(id)).toBe(true);
      expect(texts(result)[0]).toContain('is done');
    }
    expect(calls(fetchImpl).map(call => call.method)).toEqual(['GET', 'PATCH', 'GET', 'GET', 'GET']);
  });

  it('marks get_table_row as broad: any own table, chosen by the input', () => {
    const entry = superofficeToolCatalog.find(tool => tool.name === 'get_table_row');
    expect(entry?.broad).toBe(true);
  });

  it('refuses a change with no field to change before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('update_company', { companyId: '11' });
    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toContain('Nothing was sent');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('creates a meeting of one hour, and a task at its start, by default', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Appointment`]: { status: 201, body: { AppointmentId: 41 } } });
    await gw.callTool('create_followup', { kind: 'meeting', title: 'Gennemgang', start: '2026-12-10T23:30', companyId: 11, saleId: '31' });
    await gw.callTool('create_followup', { kind: 'task', title: 'Ring tilbage', start: '2026-12-11T09:00', completed: true, taskTypeId: 3 });
    const [meeting, task] = calls(fetchImpl).map(call => call.body);
    expect(meeting).toEqual({
      Title: 'Gennemgang',
      Description: 'Gennemgang',
      StartDate: '2026-12-10T23:30:00',
      EndDate: '2026-12-11T00:30:00',
      Type: 'inDiary',
      Completed: 'NotStarted',
      Contact: { ContactId: 11 },
      Sale: { SaleId: 31 },
    });
    expect(task).toMatchObject({ Type: 'inChecklist', Completed: 'Completed', StartDate: '2026-12-11T09:00:00', EndDate: '2026-12-11T09:00:00', Task: { TaskListItemId: 3 } });
  });

  it('refuses a follow-up that ends before it starts', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('create_followup', { kind: 'meeting', title: 'x', start: '2026-12-10T10:00', end: '2026-12-10T09:00' });
    expect(result.isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('deletes a planned follow-up only, checked right before the delete', async () => {
    const planned = { AppointmentId: 41, Type: 'inDiary', Completed: 'NotStarted', Participants: [{ AssociateId: 5 }] };
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/41`]: { body: planned },
      [`DELETE ${BASE}/v1/Appointment/41`]: { body: true },
      [`GET ${BASE}/v1/Appointment/42`]: { body: { ...planned, AppointmentId: 42, Completed: 'Completed' } },
      [`GET ${BASE}/v1/Appointment/43`]: { body: { ...planned, AppointmentId: 43, Participants: [{ AssociateId: 5 }, { PersonId: 21 }] } },
      [`GET ${BASE}/v1/Appointment/44`]: { body: { ...planned, AppointmentId: 44, Type: 'Document' } },
      [`GET ${BASE}/v1/Appointment/45`]: { body: { ...planned, AppointmentId: 45, MotherId: 40 } },
      [`GET ${BASE}/v1/Appointment/46`]: { body: { ...planned, AppointmentId: 46, BookingType: 'Participant' } },
      [`GET ${BASE}/v1/Appointment/47`]: { body: { ...planned, AppointmentId: 47, Recurrence: { RecurrenceId: 9 } } },
      [`GET ${BASE}/v1/Appointment/48`]: { body: { ...planned, AppointmentId: 48, Completed: undefined } },
      [`GET ${BASE}/v1/Appointment/49`]: { body: { ...planned, AppointmentId: 49, Completed: 'Unknown' } },
      [`GET ${BASE}/v1/Appointment/50`]: { body: { ...planned, AppointmentId: 50, Status: 'BookingCompleted' } },
    });
    expect((await gw.callTool('delete_followup', { appointmentId: 41 })).structuredContent).toEqual({ appointmentId: '41', deleted: true });
    for (const [id, reason] of [
      [42, 'is done'],
      [43, 'other participants'],
      [44, 'only a planned meeting or task'],
      [45, 'other participants'],
      [46, 'other participants'],
      [47, 'repeats'],
      [48, 'is done'],
      [49, 'is done'],
      [50, 'is done'],
    ] as const) {
      const result = await gw.callTool('delete_followup', { appointmentId: id });
      expect(result.isError).toBe(true);
      expect(texts(result)[0]).toContain(reason);
    }
    expect(calls(fetchImpl).filter(call => call.method === 'DELETE')).toHaveLength(1);
  });

  it('marks a sale lost with the reason, and won with its reason and amount', async () => {
    const sale = { SaleId: 31, Status: 'Open', Amount: 1000, Heading: 'Licenser' };
    const { gw, fetchImpl } = gateway({
      [`PATCH ${BASE}/v1/Sale/31`]: { body: sale },
    });
    await gw.callTool('set_sale_status', { saleId: 31, status: 'lost', reasonId: 2 });
    await gw.callTool('set_sale_status', { saleId: 31, status: 'sold', reasonId: '7', amount: '1250.50', saleDate: '2026-12-08' });
    expect(calls(fetchImpl).map(call => call.method)).toEqual(['PATCH', 'PATCH']);
    const patches = calls(fetchImpl).map(call => call.body);
    expect(patches[0]).toEqual([
      { op: 'replace', path: '/Status', value: 'Lost' },
      { op: 'replace', path: '/Reason', value: { Id: 2 } },
    ]);
    expect(patches[1]).toEqual([
      { op: 'replace', path: '/Amount', value: 1250.5 },
      { op: 'replace', path: '/Saledate', value: '2026-12-08T00:00:00' },
      { op: 'replace', path: '/Status', value: 'Sold' },
      { op: 'replace', path: '/ReasonSold', value: { Id: 7 } },
    ]);
  });

  it('creates a sale as open on the company, with the stage', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Sale`]: { status: 201, body: { SaleId: 32 } } });
    await gw.callTool('create_sale', { companyId: 11, heading: 'Service', saleDate: '2027-01-31', amount: '125000', stageId: 3, currencyId: 1 });
    expect(calls(fetchImpl)[0]!.body).toEqual({
      Contact: { ContactId: 11 },
      Status: 'Open',
      Heading: 'Service',
      Amount: 125000,
      Currency: { Id: 1 },
      Saledate: '2027-01-31T00:00:00',
      Rating: { Id: 3 },
    });
  });

  it('moves a person to another company', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Person/21/MoveTo/12`]: { body: true } });
    const result = await gw.callTool('move_person', { personId: 21, toCompanyId: 12 });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl)).toHaveLength(1);
    expect(calls(fetchImpl)[0]!.url.searchParams.get('moveAfterDate')).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00$/);
  });

  it('sends a reply only to the customer of the request, read from SuperOffice, with empty Cc and Bcc', async () => {
    const saved = { EjMessageId: 71, Body: 'Tak' };
    const ticket = { TicketId: 51, Title: 'Levering', Person: { PersonId: 21, Email: 'ida@nordlys.example' }, FromAddress: 'other@nordlys.example' };
    const ok = gateway({
      [`GET ${BASE}/v1/Ticket/51`]: { body: ticket },
      [`POST ${BASE}/v1/TicketMessage`]: { status: 201, body: saved },
      [`POST ${BASE}/v1/TicketMessage/71/Send`]: { body: true },
    });
    const sent = await ok.gw.callTool('send_ticket_reply', { ticketId: 51, text: 'Tak' });
    expect(sent.structuredContent).toEqual({ message: saved, sent: true });
    const [read, save, send] = calls(ok.fetchImpl);
    expect(read!.method).toBe('GET');
    expect(save!.body).toEqual({ Ticket: { TicketId: 51 }, Body: 'Tak', Type: 'Plain', Slevel: 'External' });
    expect(send!.url.searchParams.get('to')).toBe('ida@nordlys.example');
    expect(send!.url.searchParams.get('cc')).toBe('');
    expect(send!.url.searchParams.get('bcc')).toBe('');
    expect(send!.url.searchParams.get('subject')).toBe('Levering');
  });

  it('falls back to the address the request came from, and refuses before saving when there is none', async () => {
    const fallback = gateway({
      [`GET ${BASE}/v1/Ticket/51`]: { body: { TicketId: 51, Title: 'X', Person: { PersonId: 0, Email: '' }, FromAddress: 'kunde@example.test' } },
      [`POST ${BASE}/v1/TicketMessage`]: { status: 201, body: { EjMessageId: 72 } },
      [`POST ${BASE}/v1/TicketMessage/72/Send`]: { body: true },
    });
    await fallback.gw.callTool('send_ticket_reply', { ticketId: 51, text: 'Tak' });
    expect(calls(fallback.fetchImpl)[2]!.url.searchParams.get('to')).toBe('kunde@example.test');

    const none = gateway({ [`GET ${BASE}/v1/Ticket/52`]: { body: { TicketId: 52, Title: 'X' } } });
    const refused = await none.gw.callTool('send_ticket_reply', { ticketId: 52, text: 'Tak' });
    expect(refused.isError).toBe(true);
    expect(texts(refused)[0]).toContain('no customer e-mail address');
    expect(calls(none.fetchImpl)).toHaveLength(1);
  });

  it('says a refused send was not sent, and a send without a clear answer may have been sent', async () => {
    const saved = { EjMessageId: 71 };
    const routes = (status: number) => ({
      [`GET ${BASE}/v1/Ticket/51`]: { body: { TicketId: 51, FromAddress: 'kunde@example.test' } },
      [`POST ${BASE}/v1/TicketMessage`]: { status: 201, body: saved },
      [`POST ${BASE}/v1/TicketMessage/71/Send`]: { status, body: {} },
    });
    const refused = await gateway(routes(400)).gw.callTool('send_ticket_reply', { ticketId: 51, text: 'Tak' });
    expect(refused.isError).toBeUndefined();
    expect(refused.structuredContent).toMatchObject({ sent: false, sendError: expect.stringContaining('was not sent') });
    const unclear = await gateway(routes(502)).gw.callTool('send_ticket_reply', { ticketId: 51, text: 'Tak' });
    expect(unclear.structuredContent).toMatchObject({ sent: null, sendError: expect.stringContaining('may have been sent') });
    expect((unclear.structuredContent as { sendError: string }).sendError).not.toContain('..');
  });

  it('writes an internal note without reading the request or sending anything', async () => {
    const saved = { EjMessageId: 71, Body: 'Intern' };
    const note = gateway({ [`POST ${BASE}/v1/TicketMessage`]: { status: 201, body: saved } });
    const internal = await note.gw.callTool('add_ticket_note', { ticketId: 51, text: 'Intern' });
    expect(internal.structuredContent).toEqual({ message: saved, sent: false, internalNote: true });
    expect(calls(note.fetchImpl)[0]!.body).toMatchObject({ Slevel: 'Internal' });
    expect(calls(note.fetchImpl)).toHaveLength(1);
  });

  it('keeps a request that was created when its first text fails', async () => {
    const { gw } = gateway({
      [`POST ${BASE}/v1/Ticket`]: { status: 201, body: { TicketId: 51, Title: 'Fejl' } },
      [`POST ${BASE}/v1/TicketMessage`]: { status: 400, body: {} },
    });
    const result = await gw.callTool('create_ticket', { title: 'Fejl', message: 'Kunden ringede.' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      ticket: { TicketId: 51, Title: 'Fejl' },
      message: { error: 'SuperOffice API request failed with HTTP 400' },
    });
  });

  it('closes a request', async () => {
    const { gw, fetchImpl } = gateway({
      [`PATCH ${BASE}/v1/Ticket/51`]: { body: { TicketId: 51, BaseStatus: 'Closed' } },
    });
    await gw.callTool('update_ticket', { ticketId: 51, status: 'closed', ownerAssociateId: 5 });
    expect(calls(fetchImpl)).toHaveLength(1);
    expect(calls(fetchImpl)[0]!.body).toEqual([
      { op: 'replace', path: '/BaseStatus', value: 'Closed' },
      { op: 'replace', path: '/OwnedBy', value: { AssociateId: 5 } },
    ]);
  });
});
