// Act as a person (src/act-as.ts): the host's verified person reaches the handler through the call scope, every change
// for a person is refused (not_permitted) until changes in the person's name are built, a refusal comes back as
// `actAsRefused` with a fixed text, a malformed person refuses the call before anything is sent, and the
// email is never written to the audit or put in a result.
import { describe, expect, it, vi } from 'vitest';
import { ActAsRefusedError, normaliseActAs } from '../src/act-as.js';
import { currentActAs } from '../src/superoffice/policy.js';
import { createSuperofficeGateway } from '../src/gateway.js';
import { BASE } from './helpers.js';

const KEY = 'Zq7pX2vK9mWb4TnR8yLc3HdJ6fGs1QeU';
const EMAIL = 'Mette.Hansen@Demobyg.superoffice';

/** What create_company's handler throws instead of calling the API, as a server's handler does when it finds no user. */
const handler = vi.hoisted(() => ({ refuse: undefined as Error | undefined }));
vi.mock('../src/superoffice/changes.js', async original => {
  const actual = await original<typeof import('../src/superoffice/changes.js')>();
  return {
    ...actual,
    createCompany: (...args: Parameters<typeof actual.createCompany>) => {
      if (handler.refuse) return Promise.reject(handler.refuse);
      return actual.createCompany(...args);
    },
  };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A gateway whose upstream records the person in scope at each request, and can refuse as a server would. */
function gateway(refuse?: ActAsRefusedError) {
  handler.refuse = refuse;
  const seen: Array<string | undefined> = [];
  const records: Array<Record<string, unknown>> = [];
  const fetchImpl: typeof fetch = async () => {
    seen.push(currentActAs()?.email);
    return json({ id: 'i1', name: 'n' });
  };
  const gw = createSuperofficeGateway({
    accessToken: KEY,
    baseUrl: BASE,
    fetchImpl,
    maxAttempts: 1,
    policy: { enableWrites: true, audit: record => void records.push({ ...record }) },
  });
  return { gw, seen, records };
}

describe('normaliseActAs', () => {
  it('takes a verified email, lowercased and trimmed, with an optional name', () => {
    expect(normaliseActAs(undefined)).toBeUndefined();
    expect(normaliseActAs({ email: `  ${EMAIL} ` })).toEqual({ email: EMAIL.toLowerCase() });
    expect(normaliseActAs({ email: EMAIL, name: ' Mette Hansen ' })).toEqual({ email: EMAIL.toLowerCase(), name: 'Mette Hansen' });
  });

  it('refuses anything that is not one', () => {
    for (const value of [{ email: 'a..b@superoffice.test' }, { email: '.a@superoffice.test' }, { email: 'a.@superoffice.test' }, { email: `${'a'.repeat(65)}@superoffice.test` }, null, 'x@y.dk', { email: 'no-at-sign' }, { email: 'a\u0000b@superoffice.test' }, { email: 'a b@superoffice.test' }, { email: EMAIL, name: null }, { email: 'a@b' }, { email: 7 }, { email: EMAIL, name: '' }, { email: EMAIL, name: 'a\nb' }, [EMAIL]]) {
      expect(() => normaliseActAs(value), JSON.stringify(value)).toThrow(ActAsRefusedError);
    }
  });
});

describe('a gateway call with actAs', () => {
  it('gives a read the person through the call scope, and only for that call', async () => {
    const { gw, seen } = gateway();
    expect((await gw.callTool('get_sale', { saleId: '901' }, { caller: 'p1', actAs: { email: EMAIL } })).isError).toBeUndefined();
    expect((await gw.callTool('get_sale', { saleId: '901' }, { caller: 'p1' })).isError).toBeUndefined();
    expect(seen).toEqual([EMAIL.toLowerCase(), undefined]);
  });

  it('refuses every change for a person with not_permitted before anything is sent, and makes it without actAs', async () => {
    const { gw, seen, records } = gateway();
    for (const [tool, input] of [
      ['create_company', { name: 'n' }],
      ['update_sale', { saleId: '901', amount: '10.00' }],
      ['send_ticket_reply', { ticketId: '7', text: 'Hej' }],
      ['create_companies', { items: [{ name: 'a' }] }],
    ] as const) {
      const result = await gw.callTool(tool, input as never, { caller: 'p1', actAs: { email: EMAIL } });
      expect(result, tool).toMatchObject({ isError: true, actAsRefused: 'not_permitted' });
      expect(JSON.stringify(result).toLowerCase()).not.toContain(EMAIL.toLowerCase());
    }
    expect(seen).toEqual([]);
    expect(records.every(record => record.action === 'policy_denied')).toBe(true);
    expect((await gw.callTool('create_company', { name: 'n' }, { caller: 'p1' })).isError).toBeUndefined();
    expect(seen).toEqual([undefined]);
  });

  it('answers a refusal from a handler with actAsRefused and a fixed text, never the email', async () => {
    for (const refusal of ['no_user', 'not_permitted'] as const) {
      const { gw } = gateway(new ActAsRefusedError(refusal));
      const result = await gw.callTool('create_company', { name: 'n' }, { caller: 'p1' });
      expect(result.isError).toBe(true);
      expect(result.actAsRefused).toBe(refusal);
      expect(JSON.stringify(result).toLowerCase()).not.toContain(EMAIL.toLowerCase());
    }
  });

  it('refuses a malformed person before anything is sent, null included', async () => {
    for (const actAs of [{ email: 'not an email' }, null, { email: 'a\u0000b@superoffice.test' }]) {
      const { gw, seen } = gateway();
      const result = await gw.callTool('create_company', { name: 'n' }, { caller: 'p1', actAs: actAs as never });
      expect(result, JSON.stringify(actAs)).toMatchObject({ isError: true, actAsRefused: 'invalid' });
      expect(seen).toEqual([]);
    }
  });

  it('keeps the person of each call to that call when calls run at the same time', async () => {
    const { gw, seen } = gateway();
    await Promise.all([
      gw.callTool('get_sale', { saleId: '1' }, { actAs: { email: 'a@demobyg.superoffice' } }),
      gw.callTool('get_sale', { saleId: '2' }, { actAs: { email: 'b@demobyg.superoffice' } }),
      gw.callTool('get_sale', { saleId: '3' }),
    ]);
    expect([...seen].sort()).toEqual(['a@demobyg.superoffice', 'b@demobyg.superoffice', undefined].sort());
  });

  it('never writes the email to the audit', async () => {
    const { gw, records } = gateway();
    await gw.callTool('get_sale', { saleId: '901' }, { caller: 'p1', actAs: { email: EMAIL } });
    await gw.callTool('create_company', { name: 'n' }, { caller: 'p1', actAs: { email: EMAIL } });
    expect(records.length).toBeGreaterThan(0);
    expect(JSON.stringify(records).toLowerCase()).not.toContain(EMAIL.toLowerCase());
  });

  it('keeps actAsRefused only on an error result', async () => {
    const { gw } = gateway();
    const result = await gw.callTool('get_sale', { saleId: '901' }, { actAs: { email: EMAIL } });
    expect(result.isError).toBeUndefined();
    expect('actAsRefused' in result).toBe(false);
  });
});

describe('the refusal of a malformed person', () => {
  it('is the same fixed result whatever the key, also for a key that shares a piece with a field name', async () => {
    // A key the first filter admits that shares a piece with the result's field name actAsRefused, and one that
    // shares nothing: the refusal is our own text, and it reads the same for both.
    const results = [];
    for (const accessToken of ['Zq7pactAsRK9mWb4TnR8yLc3Hd', 'Zq7pX2vK9mWb4TnR8yLc3HdJ6f']) {
      const gw = createSuperofficeGateway({ accessToken, baseUrl: BASE, fetchImpl: async () => json({}), maxAttempts: 1, policy: { enableWrites: true } });
      const result = await gw.callTool('create_company', { name: 'n' }, { actAs: null as never });
      expect(result.isError).toBe(true);
      expect(result.actAsRefused).toBe('invalid');
      expect(JSON.stringify(result)).not.toContain(accessToken);
      results.push(result);
    }
    expect(results[0]).toEqual(results[1]);
  });

  it('keeps dotted addresses that are valid', () => {
    expect(normaliseActAs({ email: 'mette.k.hansen@demobyg.superoffice' })).toEqual({ email: 'mette.k.hansen@demobyg.superoffice' });
  });
});
