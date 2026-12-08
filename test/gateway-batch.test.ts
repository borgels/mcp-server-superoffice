// The batch tools through the gateway (src/batch.ts, src/superoffice/changes.ts).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { superofficeToolCatalog, MAX_BATCH_ITEMS } from '../src/gateway.js';
import { BASE, gateway, texts } from './helpers.js';

const originalEnv = { ...process.env };
beforeEach(() => {
  process.env.SUPEROFFICE_ENABLE_WRITES = 'true';
});
afterEach(() => {
  process.env = { ...originalEnv };
});

describe('batch tools through the gateway', () => {
  it('exports the limit', () => {
    expect(MAX_BATCH_ITEMS).toBe(200);
  });

  it('publishes the batch in the catalog, with the fields a host may log per row', () => {
    const sales = superofficeToolCatalog.find(entry => entry.name === 'update_sales');
    expect(sales?.batch).toEqual({
      itemsField: 'items',
      maxItems: 200,
      itemLogFields: ['saleId', 'amount', 'saleDate', 'stageId', 'probability', 'ownerAssociateId'],
    });
    expect(superofficeToolCatalog.find(entry => entry.name === 'create_company')?.batch).toBeUndefined();
    for (const entry of superofficeToolCatalog.filter(e => e.batch)) {
      for (const field of entry.batch!.itemLogFields) {
        const items = (entry.inputSchema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).items;
        expect(items?.items.properties, `${entry.name}.${field}`).toHaveProperty(field);
      }
    }
  });

  it('refuses a bad row before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('update_sales', { items: [{ saleId: '901', amount: '1.00' }, { saleId: '902', amount: '1,5' }] });
    expect(result.isError).toBe(true);
    expect(texts(result).join(' ')).toContain('items[1].amount');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses duplicate rows before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('create_companies', { items: [{ name: 'A' }, { name: 'A' }] });
    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toContain('Nothing was sent');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('creates each row on its own and answers per row', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/v1/Contact`]: { status: 201, body: { id: 'n1' } } });
    const result = await gw.callTool('create_companies', { items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });
    expect(result.isError).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(result.structuredContent).toMatchObject({ total: 3, ok: 3, failed: 0, unknown: 0 });
    expect(texts(result)[0]).toContain('All 3 rows were carried out.');
  });

  it('changes each sale with one PATCH of its own fields, and a partly refused batch is not an error and says what happened', async () => {
    const { gw, fetchImpl } = gateway({
      [`PATCH ${BASE}/v1/Sale/901`]: { body: { SaleId: 901, Amount: 10 } },
      [`PATCH ${BASE}/v1/Sale/902`]: { status: 400, body: {} },
      [`PATCH ${BASE}/v1/Sale/903`]: { status: 500, body: {} },
    });
    const result = await gw.callTool('update_sales', {
      items: [
        { saleId: '901', amount: '10.00' },
        { saleId: '902', amount: '20.00' },
        { saleId: '903', amount: '30.00' },
      ],
    });
    // No read first: one request per row. 902 is refused (400): nothing was changed for it.
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls.every(([, init]) => init?.method === 'PATCH')).toBe(true);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual([{ op: 'replace', path: '/Amount', value: 10 }]);
    expect(result.isError).toBeUndefined();
    const data = result.structuredContent as { items: Array<{ status: string }> };
    expect(data.items.map(i => i.status)).toEqual(['ok', 'failed', 'unknown']);
    const text = texts(result)[0] ?? '';
    expect(text).toContain('1 of 3 rows were carried out.');
    expect(text).toContain('may have been carried out');
    expect(text).not.toContain('changed nothing');
  });

  it('refuses a row with nothing to change before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('update_sales', { items: [{ saleId: '901' }] });
    expect(result.isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('is an error, with the outcome per row, only when every row failed', async () => {
    const { gw } = gateway({ [`POST ${BASE}/v1/Contact`]: { status: 422, body: { message: 'bad' } } });
    const result = await gw.callTool('create_companies', { items: [{ name: 'A' }, { name: 'B' }] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ ok: 0, failed: 2, unknown: 0 });
    expect(texts(result)[0]).toContain('changed nothing');
  });

  it('is not an error when the system answered with a 5xx: the rows may have been carried out', async () => {
    const { gw } = gateway({ [`POST ${BASE}/v1/Contact`]: { status: 500, body: {} } });
    const result = await gw.callTool('create_companies', { items: [{ name: 'A' }] });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ ok: 0, failed: 0, unknown: 1 });
    expect(texts(result)[0]).not.toContain('changed nothing');
  });

});
