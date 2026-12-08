import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY_HEADER, SuperofficeClient } from '../src/superoffice/client.js';
import { createSuperofficeGateway, superofficeGatewayTools, superofficeToolCatalog, type GatewayJsonObject } from '../src/gateway.js';
import { SUPEROFFICE_TOOLS } from '../src/tools/superoffice.js';
import { BASE, auditLines, connect, stubFetch, texts } from './helpers.js';

const originalEnv = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'superoffice-mcp-'));
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('SUPEROFFICE_')) {
      delete process.env[name];
    }
  }
});

afterEach(() => {
  process.env = { ...originalEnv };
  rmSync(dir, { recursive: true, force: true });
});

/** Placeholder credentials, built at runtime: long enough to be redacted by value. */
const fakeKey = (label: string) => `${label}-${'x'.repeat(12)}`;
// Keys with no piece of six characters in common: the redactor also removes any such piece of its own key.
const KEY_A = 'alpha-0123456789-kq';
const KEY_B = 'bravo-zyxwvutsrq-MP';
const ENV_KEY = 'envkey-ABCDEFGHIJ-77';

/** Upstream that answers every request with an error body echoing `echo`. */
function echoingFetch(echo: string) {
  return vi.fn(
    async () =>
      new Response(`upstream rejected credentials ${echo}`, { status: 400, headers: { 'content-type': 'text/plain' } }),
  ) as unknown as typeof fetch;
}

function headersOf(init?: RequestInit): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

describe('explicit gateway credentials', () => {
  it('requires accessToken and baseUrl and ignores the environment', () => {
    process.env.SUPEROFFICE_ACCESS_TOKEN = ENV_KEY;
    process.env.SUPEROFFICE_BASE_URL = BASE;

    expect(() => createSuperofficeGateway({ baseUrl: BASE } as never)).toThrow(/requires options\.accessToken/);
    expect(() => createSuperofficeGateway({ accessToken: KEY_A } as never)).toThrow(/requires options\.baseUrl/);
    expect(() => createSuperofficeGateway({ accessToken: '  ', baseUrl: BASE })).toThrow(/requires options\.accessToken/);
    expect(() => createSuperofficeGateway(undefined as never)).toThrow(/requires options\.accessToken/);
  });

  it('never reads credential variables from process.env, even when they are set', async () => {
    const reads = new Set<string>();
    const env = { ...process.env, SUPEROFFICE_ACCESS_TOKEN: ENV_KEY, SUPEROFFICE_BASE_URL: BASE };
    process.env = new Proxy(env, {
      get(target, property, receiver) {
        if (typeof property === 'string') {
          reads.add(property);
        }
        return Reflect.get(target, property, receiver);
      },
    });

    expect(() => createSuperofficeGateway({ baseUrl: BASE } as never)).toThrow(/requires options\.accessToken/);

    const fetchImpl = stubFetch({ [`GET ${BASE}/v1/Sale/901`]: { body: { id: 'i1' } } });
    const gw = createSuperofficeGateway({ accessToken: KEY_A, baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const result = await gw.callTool('get_sale', { saleId: '901' });
    expect(result.isError).toBeUndefined();
    expect(headersOf(fetchImpl.mock.calls[0]?.[1])[API_KEY_HEADER]).toBe(`Bearer ${KEY_A}`);

    expect(reads.has('SUPEROFFICE_ACCESS_TOKEN')).toBe(false);
    expect(reads.has('SUPEROFFICE_BASE_URL')).toBe(false);
  });

  it('still reads credentials from the environment in the standalone client', async () => {
    process.env.SUPEROFFICE_ACCESS_TOKEN = ENV_KEY;
    process.env.SUPEROFFICE_BASE_URL = BASE;
    const fetchImpl = vi.fn(async () => Response.json({})) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    await new SuperofficeClient({ fetchImpl }).get('/v1/Sale/1');
    expect(headersOf(fetchImpl.mock.calls[0]?.[1] as RequestInit)[API_KEY_HEADER]).toBe(`Bearer ${ENV_KEY}`);
  });
});

describe('per-instance redaction', () => {
  it('redacts each instance’s own key in its tool results', async () => {
    const a = createSuperofficeGateway({ accessToken: KEY_A, baseUrl: BASE, fetchImpl: echoingFetch(KEY_A) });
    const b = createSuperofficeGateway({ accessToken: KEY_B, baseUrl: BASE, fetchImpl: echoingFetch(KEY_B) });

    const resultA = texts(await a.callTool('get_sale', { saleId: '901' })).join(' ');
    const resultB = texts(await b.callTool('get_sale', { saleId: '901' })).join(' ');
    // The echoing error body is never read into the result; the key is not there in any form.
    expect(resultA).not.toContain(KEY_A);
    expect(resultB).not.toContain(KEY_B);
  });

  it('keeps redactors separate: an instance holds only its own secrets', () => {
    const a = new SuperofficeClient({ accessToken: KEY_A, baseUrl: BASE, credentialEnv: {} });
    const b = new SuperofficeClient({ accessToken: KEY_B, baseUrl: BASE, credentialEnv: {} });
    expect(a.redactor.hasSecret(KEY_A)).toBe(true);
    expect(a.redactor.hasSecret(KEY_B)).toBe(false);
    expect(b.redactor.hasSecret(KEY_B)).toBe(true);
    expect(b.redactor.hasSecret(KEY_A)).toBe(false);
    // B neither knows nor needs A's key: its text is only redacted for its own.
    expect(b.redactor.redact(`a=${KEY_A} b ${KEY_B}`)).toBe(`a=${KEY_A} b ‹redacted›`);
  });

  it('does not accumulate keys of earlier instances', () => {
    for (let index = 0; index < 200; index += 1) {
      createSuperofficeGateway({ accessToken: `short-lived-key-${index}`, baseUrl: BASE });
    }
    const fresh = new SuperofficeClient({ accessToken: KEY_A, baseUrl: BASE, credentialEnv: {} });
    expect(fresh.redactor.redact('short-lived-key-7')).toBe('short-lived-key-7');
  });

  it('redacts audit records with the key of the instance that ran the call', async () => {
    process.env.SUPEROFFICE_AUDIT_LOG = join(dir, 'audit.jsonl');
    const failing = (key: string) =>
      vi.fn(async () => {
        throw new TypeError(`connection refused while sending ${key}`);
      }) as unknown as typeof fetch;
    const a = createSuperofficeGateway({ accessToken: KEY_A, baseUrl: BASE, fetchImpl: failing(KEY_A), maxAttempts: 1 });
    const b = createSuperofficeGateway({ accessToken: KEY_B, baseUrl: BASE, fetchImpl: failing(KEY_B), maxAttempts: 1 });
    await a.callTool('get_sale', { saleId: '901' }, { requestId: 'a' });
    await b.callTool('get_sale', { saleId: '901' }, { requestId: 'b' });

    const errors = auditLines(process.env.SUPEROFFICE_AUDIT_LOG).filter(line => line.action === 'error');
    expect(errors.map(line => line.requestId)).toEqual(['a', 'b']);
    const log = JSON.stringify(errors);
    expect(log).not.toContain(KEY_A);
    expect(log).not.toContain(KEY_B);
  });

  it('redacts with the server client’s key on the MCP path', async () => {
    const tool = SUPEROFFICE_TOOLS.find(t => t.name === 'superoffice_get_sale')!;
    const original = tool.handler;
    tool.handler = async () => {
      throw new Error('failed with test-api-key');
    };
    try {
      const { mcpClient } = await connect();
      const result = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '901' } });
      expect(texts(result).join(' ')).not.toContain('test-api-key');
    } finally {
      tool.handler = original;
    }
  });

  it('lets a dropped instance and its key be garbage collected', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    let gateway: ReturnType<typeof createSuperofficeGateway> | undefined = createSuperofficeGateway({
      accessToken: fakeKey('collectable'),
      baseUrl: BASE,
    });
    const ref = new WeakRef(gateway);
    gateway = undefined;
    for (let attempt = 0; attempt < 10 && ref.deref(); attempt += 1) {
      await new Promise(resolve => setImmediate(resolve));
      gc();
    }
    expect(ref.deref()).toBeUndefined();
  });
});

/** Sample input per tool, used to check each tool's declared upstream requests. */
const SAMPLE_INPUTS: Record<string, GatewayJsonObject> = {
  whoami: {},
  find_companies: { query: 'Blå', orgNr: '12345678', ownerAssociateId: 5, categoryId: '2', top: 10, skip: 10 },
  get_company: { companyId: '11' },
  company_overview: { companyId: 11 },
  find_persons: { query: 'Hansen', email: 'a@', companyId: '11' },
  get_person: { personId: '21' },
  find_sales: { status: 'open', ownerAssociateId: '5', companyId: '11', stageId: '3', dateFrom: '2026-01-01', dateTo: '2026-12-31' },
  get_sale: { saleId: '31', includeHistory: true },
  pipeline_summary: { ownerAssociateId: '5' },
  find_followups: { ownerAssociateId: '5', dateFrom: '2026-12-01', dateTo: '2026-12-07', completed: false },
  get_followup: { appointmentId: '41' },
  find_tickets: { status: 'active', companyId: '11' },
  get_ticket: { ticketId: '51' },
  find_projects: { query: 'Ny' },
  get_project: { projectId: '61' },
  list_users: {},
  list_values: { list: 'Rating' },
  describe_fields: { entity: 'sale' },
  my_day: {},
  project_members: { projectId: '61' },
  find_documents: { saleId: '31' },
  get_document: { documentId: '81' },
  find_selections: { query: 'nyhedsbrev' },
  selection_members: { selectionId: '91' },
  add_followup_participants: { appointmentId: '21', participants: [{ personId: '12' }] },
  invite_followup_participants: { appointmentId: '21', participants: [{ personId: '12' }] },
  add_project_member: { projectId: '61', personId: '12' },
  add_to_selection: { selectionId: '91', members: [{ companyId: '11', personId: '12' }] },
  sales_forecast: { dateFrom: '2026-01-01', dateTo: '2026-12-31' },
  stale_sales: { ownerAssociateId: '5' },
  customer_history: { companyId: '11' },
  ticket_queue: { text: 'faktura', olderThanDays: 3 },
  describe_table: { table: 'y_equipment' },
  get_table_row: { table: 'y_equipment', rowId: '7' },
  create_company: { name: 'Nyt Firma ApS' },
  create_companies: { items: [{ name: 'Nyt Firma ApS' }] },
  update_company: { companyId: '11', phone: '+45 12 34 56 78' },
  create_person: { companyId: '11', firstName: 'Ida', lastName: 'Holm' },
  update_person: { personId: '21', title: 'Indkøber' },
  move_person: { personId: '21', toCompanyId: '12' },
  create_followup: { kind: 'meeting', title: 'Opfølgning', start: '2026-12-10T10:00', companyId: '11' },
  create_followups: { items: [{ kind: 'task', title: 'Ring', start: '2026-12-10T09:00', companyId: '11' }] },
  update_followup: { appointmentId: '41', completed: true },
  delete_followup: { appointmentId: '41' },
  create_sale: { companyId: '11', heading: 'Licenser', saleDate: '2027-01-31', amount: '125000.00' },
  update_sale: { saleId: '31', stageId: '4' },
  update_sales: { items: [{ saleId: '31', saleDate: '2027-02-28' }] },
  set_sale_status: { saleId: '31', status: 'lost', reasonId: '2' },
  create_project: { name: 'Udrulning' },
  update_project: { projectId: '61', statusId: '2' },
  create_ticket: { title: 'Fejl i levering', message: 'Kunden ringede.' },
  update_ticket: { ticketId: '51', status: 'closed' },
  add_ticket_note: { ticketId: '51', text: 'Kunden ringer igen i morgen.' },
  send_ticket_reply: { ticketId: '51', text: 'Tak, vi ser på det.' },
};

/** What every request in the catalog test is answered with: enough for each tool to make all its requests. */
const SAMPLE_ANSWER = { ok: true, Type: 'inDiary', Completed: 'NotStarted', Participants: [], TicketId: 51, EjMessageId: 71, FromAddress: 'kunde@example.test', AssociateId: 5 };

describe('tool catalog', () => {
  it('lists every registered tool, matching the gateway definitions', async () => {
    expect(superofficeToolCatalog.map(entry => entry.name)).toEqual(superofficeGatewayTools.map(tool => tool.name));
    for (const entry of superofficeToolCatalog) {
      const { upstream, broad, sendsToOutside, ...definition } = entry;
      expect(typeof broad).toBe('boolean');
      expect(sendsToOutside).toBe(['send_ticket_reply', 'invite_followup_participants'].includes(entry.name));
      if (broad) expect(entry.riskLevel).toBe('read');
      expect(definition).toEqual(superofficeGatewayTools.find(tool => tool.name === entry.name));
      expect(upstream.length).toBeGreaterThan(0);
      for (const operation of upstream) {
        expect(operation.access === 'read' ? operation.method === 'GET' : true).toBe(true);
        if (entry.riskLevel === 'read') {
          expect(operation.access).toBe('read');
        }
      }
    }

    const { mcpClient } = await connect();
    const { tools } = await mcpClient.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(
      superofficeToolCatalog.map(entry => `superoffice_${entry.name}`).sort(),
    );
    for (const tool of tools) {
      const entry = superofficeToolCatalog.find(e => `superoffice_${e.name}` === tool.name)!;
      expect(entry.title).toBe(tool.title);
      expect(entry.description).toBe(tool.description);
      expect(Object.keys(entry.inputSchema.properties as object).sort()).toEqual(
        Object.keys(tool.inputSchema.properties ?? {}).sort(),
      );
    }
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(superofficeToolCatalog)).toBe(true);
    const visit = (value: unknown) => {
      if (typeof value === 'object' && value !== null) {
        expect(Object.isFrozen(value)).toBe(true);
        Object.values(value).forEach(visit);
      }
    };
    visit(superofficeToolCatalog);
    expect(() => {
      (superofficeToolCatalog[0] as { name: string }).name = 'changed';
    }).toThrow(TypeError);
  });

  it('declares exactly the upstream requests each tool makes', async () => {
    process.env.SUPEROFFICE_ENABLE_WRITES = 'true';
    for (const entry of superofficeToolCatalog) {
      const input = SAMPLE_INPUTS[entry.name];
      expect(input, `sample input for ${entry.name}`).toBeDefined();
      const fetchImpl = vi.fn(async () => Response.json(SAMPLE_ANSWER));
      const gw = createSuperofficeGateway({ accessToken: KEY_A, baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
      const result = await gw.callTool(entry.name, input!);
      expect(result.isError, texts(result).join(' ')).toBeUndefined();

      const declared = entry.upstream.map(op => ({
        method: op.method,
        path: op.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(input![name] ?? (input!.items as Array<Record<string, unknown>> | undefined)?.[0]?.[name] ?? '71'))),
      }));
      const made = (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map(([url, init]) => ({
        method: init.method,
        path: new URL(url).pathname.slice(new URL(BASE).pathname.length),
      }));
      for (const request of made) {
        expect(declared, `${entry.name} made ${request.method} ${request.path}`).toContainEqual(request);
      }
    }
  });
});
