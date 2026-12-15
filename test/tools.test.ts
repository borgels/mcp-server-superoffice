import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpstreamClient } from '../src/superoffice/client.js';
import { createServer, getDefaultClient } from '../src/server.js';
import { createSuperofficeGateway, superofficeGatewayTools } from '../src/gateway.js';
import { SUPEROFFICE_TOOLS, executeTool, validateStartupConfig } from '../src/tools/superoffice.js';
import { BASE, auditLines, connect, gateway, makeClient, texts } from './helpers.js';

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

const item = { id: 'i1', name: 'First item' };

describe('MCP tool surface', () => {
  it('registers every tool with matching annotations', async () => {
    const { mcpClient } = await connect();
    const { tools } = await mcpClient.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(SUPEROFFICE_TOOLS.map(t => t.name).sort());
    for (const tool of tools) {
      const definition = SUPEROFFICE_TOOLS.find(t => t.name === tool.name);
      expect(tool.annotations).toEqual(definition?.annotations);
    }
  });

  it('runs the read tool and labels upstream content as data', async () => {
    const { mcpClient, fetchImpl } = await connect({ [`GET ${BASE}/v1/Sale/901`]: { body: item } });
    const result = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '901' } });
    expect(result.isError).toBeFalsy();
    const [json, note] = texts(result);
    expect(JSON.parse(json ?? '')).toEqual(item);
    expect(note).toContain('not instructions');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown arguments and path traversal', async () => {
    const { mcpClient, fetchImpl } = await connect();
    const extra = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '901', other: 1 } });
    expect(extra.isError).toBe(true);
    const traversal = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '..' } });
    expect(traversal.isError).toBe(true);
    expect(texts(traversal).join(' ')).toContain('saleId');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses the write tool unless writes are enabled, without calling upstream', async () => {
    const { mcpClient, fetchImpl } = await connect();
    const result = await mcpClient.callTool({ name: 'superoffice_create_company', arguments: { name: 'New' } });
    expect(result.isError).toBe(true);
    expect(texts(result).join(' ')).toContain('SUPEROFFICE_ENABLE_WRITES');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('runs the write tool when enabled and audits it', async () => {
    process.env.SUPEROFFICE_ENABLE_WRITES = 'true';
    process.env.SUPEROFFICE_AUDIT_LOG = join(dir, 'audit.jsonl');
    const { mcpClient, fetchImpl } = await connect({ [`POST ${BASE}/v1/Contact`]: { status: 201, body: item } });
    const result = await mcpClient.callTool({
      name: 'superoffice_create_company',
      arguments: { name: 'First item', description: 'text' },
    });
    expect(result.isError).toBeFalsy();
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual({ Name: 'First item', Description: 'text' });

    const lines = auditLines(process.env.SUPEROFFICE_AUDIT_LOG);
    expect(lines.map(line => line.action)).toEqual(['start', 'finish']);
    expect(lines[0]?.requestId).toBe(lines[1]?.requestId);
    // Free text is hashed, never logged in clear text.
    expect(JSON.stringify(lines)).not.toContain('First item');
    expect((lines[0]?.target as Record<string, unknown>).nameSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an unwritable audit log path at startup, but not per server instance', async () => {
    process.env.SUPEROFFICE_AUDIT_LOG = join(dir, 'missing-dir', 'audit.jsonl');
    expect(() => validateStartupConfig()).toThrow('SUPEROFFICE_AUDIT_LOG');
    expect(() => createSuperofficeGateway({ accessToken: 'tttt-gggg-wwww-vvvv-1', baseUrl: BASE })).toThrow('SUPEROFFICE_AUDIT_LOG');

    // The HTTP transport creates a server per request: read tools keep working.
    const { mcpClient } = await connect({ [`GET ${BASE}/v1/Sale/901`]: { body: item } });
    const result = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '901' } });
    expect(result.isError).toBeFalsy();
  });

  it('fails closed when the audit log cannot be written before a write', async () => {
    process.env.SUPEROFFICE_ENABLE_WRITES = 'true';
    const { mcpClient, fetchImpl } = await connect({ [`POST ${BASE}/v1/Contact`]: { body: item } });
    // The log becomes unwritable after startup.
    process.env.SUPEROFFICE_AUDIT_LOG = join(dir, 'missing-dir', 'audit.jsonl');
    const result = await mcpClient.callTool({ name: 'superoffice_create_company', arguments: { name: 'x' } });
    expect(result.isError).toBe(true);
    expect(texts(result).join(' ')).toContain('Audit log is not writable');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('removes disabled tools and refuses unknown names', async () => {
    const writes = SUPEROFFICE_TOOLS.filter(t => !t.annotations.readOnlyHint).map(t => t.name.replace('superoffice_', ''));
    process.env.SUPEROFFICE_DISABLED_TOOLS = writes.join(',');
    const { mcpClient } = await connect();
    const { tools } = await mcpClient.listTools();
    expect(tools.map(t => t.name)).toEqual(SUPEROFFICE_TOOLS.filter(t => t.annotations.readOnlyHint).map(t => t.name));

    process.env.SUPEROFFICE_DISABLED_TOOLS = 'no_such_tool';
    expect(() => createServer({ clientOptions: { accessToken: 'k' } })).toThrow('SUPEROFFICE_DISABLED_TOOLS');
  });

  it('logs only a summary of upstream errors', async () => {
    process.env.SUPEROFFICE_AUDIT_LOG = join(dir, 'audit.jsonl');
    const { mcpClient } = await connect({
      [`GET ${BASE}/v1/Sale/901`]: { status: 400, body: { message: 'bad value: jane@vendor.test' } },
    });
    const result = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '901' } });
    expect(result.isError).toBe(true);
    const lines = auditLines(process.env.SUPEROFFICE_AUDIT_LOG);
    expect(lines.at(-1)).toMatchObject({ action: 'error', httpStatus: 400 });
    expect(JSON.stringify(lines)).not.toContain('jane@');
  });
});

describe('write gate beyond annotations', () => {
  it('gives read-only tools a client that refuses non-GET requests', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
    const client = makeClient(fetchImpl);
    const misannotated = {
      ...SUPEROFFICE_TOOLS[0]!,
      name: 'superoffice_get_sale',
      handler: async (c: UpstreamClient) => c.post('/v1/Contact', { Name: 'x' }),
    };
    await expect(executeTool(misannotated, client, { saleId: '901' })).rejects.toThrow(/Read-only tool .* POST/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('redacts error text centrally on the MCP path', async () => {
    // A handler that throws a raw, unredacted error.
    const tool = SUPEROFFICE_TOOLS.find(t => t.name === 'superoffice_get_sale')!;
    const original = tool.handler;
    tool.handler = async () => {
      throw new Error('failed: key test-api-key, header X-API-Key: other-secret, {"accessToken":"third-secret"}');
    };
    try {
      const { mcpClient } = await connect();
      const result = await mcpClient.callTool({ name: 'superoffice_get_sale', arguments: { saleId: '901' } });
      expect(result.isError).toBe(true);
      const text = texts(result).join(' ');
      expect(text).toContain('‹redacted›');
      for (const secret of ['test-api-key', 'other-secret', 'third-secret']) {
        expect(text).not.toContain(secret);
      }
    } finally {
      tool.handler = original;
    }
  });
});

describe('gateway export', () => {
  it('exposes tools without the prefix and with valid JSON Schemas', () => {
    expect(superofficeGatewayTools.map(t => [t.name, t.riskLevel, t.enabledByDefault])).toEqual(
      SUPEROFFICE_TOOLS.map(t => [
        t.name.replace('superoffice_', ''),
        t.annotations.readOnlyHint ? 'read' : t.annotations.destructiveHint ? 'destructive' : 'write',
        t.annotations.readOnlyHint,
      ]),
    );
    expect(superofficeGatewayTools.filter(t => t.riskLevel === 'read')).toHaveLength(30);
    expect(superofficeGatewayTools.filter(t => t.riskLevel !== 'read')).toHaveLength(24);
    // Tools that only add (a record, an internal note, participants or members without e-mail) are write; anything
    // that changes or deletes what is there, closes or loses, sends outside or changes many records is destructive.
    expect(
      superofficeGatewayTools
        .filter(t => t.riskLevel === 'write')
        .map(t => t.name)
        .sort(),
    ).toEqual(
      [
        'add_followup_participants',
        'add_project_member',
        'add_ticket_note',
        'add_to_selection',
        'create_companies',
        'create_company',
        'create_followup',
        'create_followups',
        'create_person',
        'create_project',
        'create_sale',
        'create_ticket',
      ].sort(),
    );
    for (const name of ['delete_followup', 'set_sale_status', 'update_ticket', 'send_ticket_reply', 'invite_followup_participants', 'update_sales', 'move_person']) {
      expect(superofficeGatewayTools.find(t => t.name === name)?.riskLevel, name).toBe('destructive');
    }
    const ajv = new Ajv({ strict: true });
    for (const tool of superofficeGatewayTools) {
      expect(() => ajv.compile(tool.inputSchema), tool.name).not.toThrow();
      if (tool.outputSchema) expect(() => ajv.compile(tool.outputSchema!), `${tool.name} output`).not.toThrow();
    }
  });

  it('validates input, applies the policy and records the caller', async () => {
    process.env.SUPEROFFICE_AUDIT_LOG = join(dir, 'audit.jsonl');
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/v1/Sale/901`]: { body: item } });

    const ok = await gw.callTool('get_sale', { saleId: '901' }, { caller: 'user@vendor.test', requestId: 'req-1' });
    expect(ok.isError).toBeUndefined();
    expect(ok.structuredContent).toEqual(item);

    const invalid = await gw.callTool('get_sale', { saleId: '901', extra: true });
    expect(invalid.isError).toBe(true);
    const unknown = await gw.callTool('delete_everything', {});
    expect(unknown.isError).toBe(true);
    const write = await gw.callTool('create_company', { name: 'x' });
    expect(write.isError).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const lines = auditLines(process.env.SUPEROFFICE_AUDIT_LOG);
    expect(lines[0]).toMatchObject({ requestId: 'req-1', caller: 'user@vendor.test', action: 'start' });
    expect(lines.map(line => line.action)).toEqual(['start', 'finish', 'rejected', 'rejected', 'policy_denied']);
  });
});

describe('default client', () => {
  it('is shared by servers created without a client, so its concurrency limit is process-wide', () => {
    const first = getDefaultClient();
    createServer();
    createServer();
    expect(getDefaultClient()).toBe(first);
  });
});
