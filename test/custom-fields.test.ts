// The tenant's own fields and tables: their definitions, reading them on a record, and setting them on a new record or
// with the PATCH of a change.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

function bodies(fetchImpl: { mock: { calls: unknown[][] } }): unknown[] {
  return (fetchImpl.mock.calls as Array<[string, RequestInit | undefined]>).map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));
}

describe('own fields', () => {
  it('describes the fields of one kind of record in a fixed form', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Sale/CustomField`]: {
        body: [
          { FieldName: 'SuperOffice:3', DisplayName: 'Kampagne', FieldType: 'List', MdoListName: 'udlist3', IsMandatory: false, IsReadOnly: false, HideField: false },
          { FieldName: 'x_region', DisplayName: 'Region', FieldType: 'ShortText', IsMandatory: true },
          { DisplayName: 'no key' },
        ],
      },
    });
    const result = await gw.callTool('describe_fields', { entity: 'sale' });
    expect(result.isError).toBeUndefined();
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(`${BASE}/v1/Sale/CustomField`);
    expect(result.structuredContent).toEqual({
      entity: 'sale',
      fields: [
        { key: 'SuperOffice:3', label: 'Kampagne', type: 'List', description: null, mandatory: false, readOnly: false, hidden: false, list: 'udlist3' },
        { key: 'x_region', label: 'Region', type: 'ShortText', description: null, mandatory: true, readOnly: null, hidden: null, list: null },
      ],
    });
  });

  it('gives a company its own fields', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/Contact/11`]: {
        body: { ContactId: 11, Name: 'Nordlys', CustomFields: { 'SuperOffice:1': 'Guld', x_region: 'Nord', x_count: 4, x_bad: { nested: true } } },
      },
    });
    const result = await gw.callTool('get_company', { companyId: 11 });
    expect(result.isError).toBeUndefined();
    expect((result.structuredContent as { customFields: unknown }).customFields).toEqual({ 'SuperOffice:1': 'Guld', x_region: 'Nord', x_count: '4' });
  });

  it('sets own fields on a new record and in the PATCH of a change, only the fields named', async () => {
    const { gw, fetchImpl } = gateway({
      [`POST ${BASE}/v1/Sale`]: { status: 201, body: { SaleId: 31 } },
      [`PATCH ${BASE}/v1/Sale/31`]: { body: { SaleId: 31 } },
    });
    await gw.callTool('create_sale', { companyId: 11, heading: 'Licenser', saleDate: '2027-01-31', customFields: { x_region: 'Nord' } });
    await gw.callTool('update_sale', { saleId: 31, customFields: { 'SuperOffice:3': 2, x_region: null } });
    const [created, patch] = bodies(fetchImpl);
    expect(created).toMatchObject({ CustomFields: { x_region: 'Nord' } });
    expect(patch).toEqual([{ op: 'replace', path: '/CustomFields', value: { 'SuperOffice:3': 2, x_region: null } }]);
  });

  it('refuses a field key that could change the patch path, before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    for (const key of ['x/../Name', '', ' x_region', 'a'.repeat(101)]) {
      const result = await gw.callTool('update_company', { companyId: 11, customFields: { [key]: 'x' } });
      expect(result.isError, key).toBe(true);
    }
    expect((await gw.callTool('update_company', { companyId: 11, customFields: {} })).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('own tables', () => {
  it('reads the columns of a table and one row, and refuses a name that is not an extra table', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/CustomObjectDefinition/y_equipment`]: { body: { ObjectName: 'y_equipment', Fields: [] } },
      [`GET ${BASE}/v1/CustomObject/y_equipment/7`]: { body: { ObjectName: 'y_equipment', Id: 7, Values: { x_name: 'Lift' } } },
    });
    expect((await gw.callTool('describe_table', { table: 'y_equipment' })).isError).toBeUndefined();
    expect((await gw.callTool('get_table_row', { table: 'y_equipment', rowId: 7 })).isError).toBeUndefined();
    for (const table of ['contact', 'y_../x', 'Y_EQUIPMENT']) {
      expect((await gw.callTool('describe_table', { table })).isError, table).toBe(true);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
