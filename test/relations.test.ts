// Participants, project members, addresses, documents and selections: what is sent, and what is refused.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { superofficeToolCatalog } from '../src/gateway.js';
import { BASE, gateway } from './helpers.js';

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

describe('participants', () => {
  it('are sent with a new follow-up', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Appointment`]: { body: { AppointmentId: 21 } } });
    const result = await gw.callTool('create_followup', {
      kind: 'meeting',
      title: 'Gennemgang',
      start: '2026-12-10T10:00',
      companyId: 11,
      participants: [{ associateId: 7 }, { personId: 12 }],
    });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl)[0]!.body).toMatchObject({
      Participants: [
        { AssociateId: 7, SendEmail: false },
        { PersonId: 12, SendEmail: false },
      ],
    });
  });

  it('are added to a meeting once each, after the ones already there', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21, Completed: 'NotStarted', Participants: [{ AssociateId: 7 }] } },
      [`PATCH ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21 } },
    });
    const result = await gw.callTool('add_followup_participants', { appointmentId: 21, participants: [{ associateId: 7 }, { personId: 12 }] });
    expect(result.isError).toBeUndefined();
    const patch = calls(fetchImpl).find(call => call.method === 'PATCH')!;
    expect(patch.body).toEqual([{ op: 'add', path: '/Participants/-', value: { PersonId: 12, SendEmail: false } }]);
    expect(result.structuredContent ?? {}).toMatchObject({ added: 1, invitationsSent: false });
  });

  it('get an invitation e-mail only through invite_followup_participants, the one marked as sending outside', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21, Completed: 'NotStarted', Participants: [] } },
      [`PATCH ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21 } },
    });
    const invited = await gw.callTool('invite_followup_participants', { appointmentId: 21, participants: [{ personId: 12 }] });
    expect(invited.isError).toBeUndefined();
    const patch = calls(fetchImpl).find(call => call.method === 'PATCH')!;
    expect(patch.body).toEqual([{ op: 'add', path: '/Participants/-', value: { PersonId: 12, SendEmail: true } }]);

    // The tools that never send refuse an argument that would.
    expect((await gw.callTool('add_followup_participants', { appointmentId: 21, participants: [{ personId: 12 }], sendInvitations: true })).isError).toBe(true);
    const created = await gw.callTool('create_followup', {
      kind: 'meeting',
      title: 'Opstart',
      start: '2026-12-11T09:00',
      participants: [{ personId: 12 }],
      sendInvitations: true,
    });
    expect(created.isError).toBe(true);
    expect(calls(fetchImpl).filter(call => call.method !== 'GET')).toHaveLength(1);

    const outside = superofficeToolCatalog.filter(tool => tool.sendsToOutside).map(tool => tool.name);
    expect(outside).toEqual(expect.arrayContaining(['invite_followup_participants']));
    for (const name of ['add_followup_participants', 'create_followup', 'create_followups']) expect(outside).not.toContain(name);
  });

  it('are not added to a follow-up that is done, and one participant needs exactly one id', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Appointment/21`]: { body: { AppointmentId: 21, Completed: 'Completed', Participants: [] } },
    });
    expect((await gw.callTool('add_followup_participants', { appointmentId: 21, participants: [{ personId: 12 }] })).isError).toBe(true);
    expect((await gw.callTool('add_followup_participants', { appointmentId: 21, participants: [{ personId: 12, associateId: 7 }] })).isError).toBe(true);
    expect(calls(fetchImpl).filter(call => call.method === 'PATCH')).toEqual([]);
  });

  it('can be filtered on by person and project', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/Appointment`]: { body: { value: [] } } });
    await gw.callTool('find_followups', { personId: 12, projectId: 61 });
    expect(calls(fetchImpl)[0]!.url.searchParams.get('$filter')).toBe('personId oneOf (12) and projectId oneOf (61)');
  });
});

describe('addresses', () => {
  it('are sent structured on a new company', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Contact`]: { body: { ContactId: 11 } } });
    await gw.callTool('create_company', { name: 'Nordlys', postalAddress: { address1: 'Havnegade 1', zipcode: '8000', city: 'Aarhus' } });
    expect(calls(fetchImpl)[0]!.body).toMatchObject({ Address: { Postal: { Address1: 'Havnegade 1', Zipcode: '8000', City: 'Aarhus' } } });
  });

  it('change only the parts given, without reading the company first', async () => {
    const { gw, fetchImpl } = gateway({ [`PATCH ${BASE}/v1/Contact/11`]: { body: { ContactId: 11 } } });
    await gw.callTool('update_company', { companyId: 11, streetAddress: { city: 'Odense' } });
    const list = calls(fetchImpl);
    expect(list.map(call => call.method)).toEqual(['PATCH']);
    expect(list[0]!.body).toEqual([{ op: 'replace', path: '/Address/Street/City', value: 'Odense' }]);
  });

  it('are refused when empty', async () => {
    const { gw, fetchImpl } = gateway({});
    expect((await gw.callTool('update_person', { personId: 12, postalAddress: {} })).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('project members', () => {
  it('are listed and added', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Project/61/Members`]: { body: { value: [{ personId: 12 }] } },
      [`POST ${BASE}/v1/ProjectMember`]: { body: { ProjectmemberId: 3 } },
    });
    expect((await gw.callTool('project_members', { projectId: 61 })).isError).toBeUndefined();
    await gw.callTool('add_project_member', { projectId: 61, personId: 12, memberTypeId: 2, comment: 'Kontakt' });
    expect(calls(fetchImpl)[1]!.body).toEqual({ ProjectId: 61, PersonId: 12, ProjectMemberTypeId: 2, Comment: 'Kontakt' });
  });
});

describe('documents', () => {
  it('are found on a sale, newest first', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/Document`]: { body: { value: [{ documentId: 81 }] } } });
    await gw.callTool('find_documents', { saleId: 31, query: 'tilbud' });
    const url = calls(fetchImpl)[0]!.url;
    expect(url.searchParams.get('$filter')).toBe("saleId eq 31 and name contains 'tilbud'");
    expect(url.searchParams.get('$orderBy')).toBe('date desc');
  });

  it('need something to search by', async () => {
    const { gw, fetchImpl } = gateway({});
    expect((await gw.callTool('find_documents', {})).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('selections', () => {
  it('take companies and persons', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Selection/91/Members/AddPerson`]: { body: true } });
    const result = await gw.callTool('add_to_selection', { selectionId: 91, members: [{ companyId: 11, personId: 12 }, { companyId: 13 }] });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl)[0]!.body).toEqual([{ ContactId: 11, PersonId: 12 }, { ContactId: 13 }]);
  });
});
