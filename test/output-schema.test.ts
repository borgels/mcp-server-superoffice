// Answers in a fixed form (outputSchema): a tool that declares one maps SuperOffice's response into it, lists it on the
// MCP server and in the gateway catalog, and returns its data as structuredContent in that form. An answer that does
// not fit is never refused: it goes on as text only. The responses are shaped like the entities in SuperOffice's
// published REST reference (ContactEntity, PersonEntity, SoPrincipalCarrier) and the archive rows of its OData lists.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { superofficeGatewayTools, superofficeToolCatalog } from '../src/gateway.js';
import { decimalString, isoDate, rawNumber } from '../src/superoffice/values.js';
import { SUPEROFFICE_TOOLS, mcpToolResult, OUTPUT_NOT_IN_FORM_NOTE } from '../src/tools/superoffice.js';
import { BASE, connect, gateway, texts } from './helpers.js';

const originalEnv = { ...process.env };

beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('SUPEROFFICE_')) delete process.env[name];
  }
});

afterEach(() => {
  process.env = { ...originalEnv };
});

/** A ContactEntity as GET /api/v1/Contact/{id} returns it (fields from the published reference, made-up values). */
const CONTACT = {
  ContactId: 9001,
  Name: 'Nordlys Rådgivning ApS',
  Department: 'Aarhus',
  OrgNr: '12345678',
  Number1: '1042',
  Number2: '',
  UpdatedDate: '2026-11-27T10:12:00',
  CreatedDate: '2021-03-01T08:00:00',
  Emails: [{ Value: 'kontakt@nordlys.example', StrippedValue: 'kontakt@nordlys.example', Description: '' }],
  Urls: [{ Value: 'https://nordlys.example', Description: '' }],
  Phones: [{ Value: '+45 70 20 30 40', Description: 'Hovednummer' }],
  Description: 'Kunde siden 2021.',
  Associate: { AssociateId: 5, Name: 'MHA', FullName: 'Mette Hansen' },
  Business: { Id: 3, Value: 'Rådgivning' },
  Category: { Id: 2, Value: 'Kunde' },
  Country: { CountryId: 45, Name: 'Danmark' },
  Address: { Formatted: 'Søndergade 1, 8000 Aarhus C' },
  Persons: [],
};
const COMPANY_IN_FORM = {
  id: '9001',
  name: 'Nordlys Rådgivning ApS',
  department: 'Aarhus',
  orgNr: '12345678',
  number: '1042',
  category: 'Kunde',
  business: 'Rådgivning',
  ownerAssociateId: '5',
  owner: 'Mette Hansen',
  phones: ['+45 70 20 30 40'],
  emails: ['kontakt@nordlys.example'],
  websites: ['https://nordlys.example'],
  country: 'Danmark',
  address: 'Søndergade 1, 8000 Aarhus C',
  description: 'Kunde siden 2021.',
  customFields: {},
  createdDate: '2021-03-01',
  updatedDate: '2026-11-27',
};
const ROUTES = { [`GET ${BASE}/v1/Contact/9001`]: { body: CONTACT } };

describe('the form', () => {
  it('is declared as an object schema on the tools that have one, without format or $schema', () => {
    const company = superofficeGatewayTools.find(t => t.name === 'get_company')!;
    expect(company.outputSchema?.type).toBe('object');
    expect(company.outputSchema?.additionalProperties).toBe(false);
    expect(JSON.stringify(company.outputSchema)).not.toMatch(/"format"|\$schema/);
    expect(superofficeGatewayTools.find(t => t.name === 'get_sale')).not.toHaveProperty('outputSchema');
    expect(superofficeToolCatalog.find(t => t.name === 'get_company')?.outputSchema).toEqual(company.outputSchema);
  });

  it('has an object root on every tool that declares one', () => {
    for (const tool of superofficeGatewayTools.filter(t => t.outputSchema)) expect(tool.outputSchema?.type, tool.name).toBe('object');
  });

  it('writes amounts as decimal strings without a float, and dates as ISO dates', () => {
    expect(decimalString('12400.5')).toBe('12400.50');
    expect(decimalString('-3')).toBe('-3.00');
    expect(decimalString(19.9)).toBe('19.90');
    expect(decimalString(0.1 + 0.2)).toBe('0.30');
    expect(decimalString(19.999)).toBeNull();
    expect(decimalString(1e21)).toBeNull();
    expect(decimalString('1.005')).toBeNull();
    expect(decimalString('12.400,50')).toBeNull();
    expect(isoDate('2026-11-27T10:00:00')).toBe('2026-11-27');
    // SuperOffice writes an empty date as year 1 (or 1753).
    expect(isoDate('0001-01-01T00:00:00')).toBeNull();
    expect(isoDate('1753-01-01T00:00:00')).toBeNull();
    expect(isoDate('27.11.2026')).toBeNull();
  });

  it('reads the raw numbers of archive rows', () => {
    expect(rawNumber({ RawValue: '[F:12400.5]', DisplayValue: '12 400,50' })).toBe(12400.5);
    expect(rawNumber({ RawValue: '[I:7]' })).toBe(7);
    expect(rawNumber(3.5)).toBe(3.5);
    expect(rawNumber({ RawValue: '12 400,50' })).toBeNull();
  });
});

describe('the gateway', () => {
  it('returns the company in the form as structuredContent and as text', async () => {
    const { gw } = gateway(ROUTES);
    const result = await gw.callTool('get_company', { companyId: '9001' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(COMPANY_IN_FORM);
    const tool = SUPEROFFICE_TOOLS.find(t => t.name === 'superoffice_get_company')!;
    expect(tool.outputSchema!.safeParse(result.structuredContent).success).toBe(true);
    expect(texts(result)[0]).toContain(JSON.stringify(COMPANY_IN_FORM));
  });

  it('keeps the form for a field SuperOffice did not give: null or an empty list, never left out', async () => {
    const { gw } = gateway({ [`GET ${BASE}/v1/Contact/9002`]: { body: { ContactId: 9002 } } });
    const result = await gw.callTool('get_company', { companyId: 9002 });
    expect(result.structuredContent).toEqual({
      id: '9002',
      name: null,
      department: null,
      orgNr: null,
      number: null,
      category: null,
      business: null,
      ownerAssociateId: null,
      owner: null,
      phones: [],
      emails: [],
      websites: [],
      country: null,
      address: null,
      description: null,
      customFields: {},
      createdDate: null,
      updatedDate: null,
    });
  });

  it('gives a person in the form, with the company and whether the person has left', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/Person/77`]: {
        body: {
          PersonId: 77,
          Firstname: 'Ida',
          Lastname: 'Holm',
          FullName: 'Ida Holm',
          Title: 'Indkøbschef',
          Position: { Id: 4, Value: 'Indkøb' },
          Contact: { ContactId: 9001, Name: 'Nordlys Rådgivning ApS' },
          Emails: [{ Value: 'ida@nordlys.example' }],
          OfficePhones: [{ Value: '+45 70 20 30 41' }],
          MobilePhones: [],
          Associate: { AssociateId: 5 },
          Retired: false,
          UpdatedDate: '2026-12-01T09:00:00',
        },
      },
    });
    const result = await gw.callTool('get_person', { personId: '77' });
    expect(result.structuredContent).toEqual({
      id: '77',
      firstName: 'Ida',
      lastName: 'Holm',
      fullName: 'Ida Holm',
      title: 'Indkøbschef',
      position: 'Indkøb',
      companyId: '9001',
      companyName: 'Nordlys Rådgivning ApS',
      emails: ['ida@nordlys.example'],
      officePhones: ['+45 70 20 30 41'],
      mobilePhones: [],
      ownerAssociateId: '5',
      retired: false,
      description: null,
      customFields: {},
      updatedDate: '2026-12-01',
    });
  });

  it('gives the signed-in user', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/v1/User/currentPrincipal`]: {
        body: { AssociateId: 5, PersonId: 12, ContactId: 2, FullName: 'Mette Hansen', UserName: 'MHA', RoleName: 'Salg', DatabaseContextIdentifier: 'Cust12345' },
      },
    });
    const result = await gw.callTool('whoami', {});
    expect(result.structuredContent).toEqual({
      associateId: '5',
      personId: '12',
      contactId: '2',
      fullName: 'Mette Hansen',
      userName: 'MHA',
      roleName: 'Salg',
      tenant: 'Cust12345',
    });
  });

  it('sums the open pipeline by stage and owner from archive rows, in minor units', async () => {
    const row = (amount: string, weighted: string, stage: string, owner: string) => ({
      saleId: { RawValue: '[I:1]', DisplayValue: '1' },
      amount: { RawValue: `[F:${amount}]`, DisplayValue: amount },
      amountWeighted: { RawValue: `[F:${weighted}]`, DisplayValue: weighted },
      currency: { RawValue: '[I:1]', DisplayValue: 'DKK' },
      stage: { RawValue: '[I:3]', DisplayValue: stage },
      associateId: { RawValue: '[I:5]', DisplayValue: owner },
    });
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Sale`]: {
        body: { value: [row('100000', '50000', 'Tilbud', 'MHA'), row('0.1', '0.05', 'Tilbud', 'MHA'), row('25000.5', '2500.05', 'Kontakt', 'JKL')] },
      },
    });
    const result = await gw.callTool('pipeline_summary', { ownerAssociateId: '5', dateFrom: '2027-01-01' });
    expect(result.structuredContent).toEqual({
      currency: 'DKK',
      amountsIn: 'saleCurrency',
      openSales: 3,
      total: '125000.60',
      weighted: '52500.10',
      byStage: [
        { stage: 'Tilbud', count: 2, total: '100000.10', weighted: '50000.05' },
        { stage: 'Kontakt', count: 1, total: '25000.50', weighted: '2500.05' },
      ],
      byOwner: [
        { owner: 'MHA', count: 2, total: '100000.10', weighted: '50000.05' },
        { owner: 'JKL', count: 1, total: '25000.50', weighted: '2500.05' },
      ],
      byCurrency: [{ currency: 'DKK', count: 3, total: '125000.60', weighted: '52500.10' }],
      truncated: false,
    });
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.searchParams.get('$filter')).toBe("saleStatus oneOf (1) and associateId associateIsOneOf (5) and date after '2026-12-31'");
    expect(url.searchParams.get('$mode')).toBe('Full');
  });

  it('sums nothing across currencies', async () => {
    const cell = (value: string) => ({ RawValue: value, DisplayValue: value });
    const { gw } = gateway({
      [`GET ${BASE}/v1/Sale`]: {
        body: {
          value: [
            { amount: cell('[F:10]'), amountWeighted: cell('[F:5]'), currency: cell('DKK'), stage: cell('A'), associateId: cell('X') },
            { amount: cell('[F:10]'), amountWeighted: cell('[F:5]'), currency: cell('EUR'), stage: cell('A'), associateId: cell('X') },
          ],
        },
      },
    });
    const result = await gw.callTool('pipeline_summary', {});
    expect(result.structuredContent).toMatchObject({
      currency: null,
      amountsIn: null,
      openSales: 2,
      total: null,
      weighted: null,
      byStage: [{ stage: 'A', count: 2, total: null, weighted: null }],
      byCurrency: [
        { currency: 'DKK', count: 1, total: '10.00', weighted: '5.00' },
        { currency: 'EUR', count: 1, total: '10.00', weighted: '5.00' },
      ],
    });
  });

  it('sums mixed currencies in the base currency SuperOffice gives, and keeps the amounts per currency', async () => {
    const cell = (value: string) => ({ RawValue: value, DisplayValue: value });
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/v1/Sale`]: {
        body: {
          value: [
            {
              amount: cell('[F:100]'),
              amountWeighted: cell('[F:50]'),
              amountInBaseCurrency: cell('[F:100]'),
              amountWeightedInBaseCurrency: cell('[F:50]'),
              currency: cell('DKK'),
              stage: cell('A'),
              associateId: cell('X'),
            },
            {
              amount: cell('[F:10]'),
              amountWeighted: cell('[F:5]'),
              amountInBaseCurrency: cell('[F:74.6]'),
              amountWeightedInBaseCurrency: cell('[F:37.3]'),
              currency: cell('EUR'),
              stage: cell('A'),
              associateId: cell('Y'),
            },
          ],
        },
      },
    });
    const result = await gw.callTool('pipeline_summary', {});
    expect(result.structuredContent).toMatchObject({
      currency: null,
      amountsIn: 'baseCurrency',
      total: '174.60',
      weighted: '87.30',
      byStage: [{ stage: 'A', count: 2, total: '174.60', weighted: '87.30' }],
      byOwner: [
        { owner: 'X', total: '100.00' },
        { owner: 'Y', total: '74.60' },
      ],
      byCurrency: [
        { currency: 'DKK', count: 1, total: '100.00', weighted: '50.00' },
        { currency: 'EUR', count: 1, total: '10.00', weighted: '5.00' },
      ],
    });
    const select = new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('$select') ?? '';
    expect(select).toContain('amountInBaseCurrency');
    expect(select).toContain('amountWeightedInBaseCurrency');
  });
});

describe('the MCP server', () => {
  it('lists the form and returns structuredContent the SDK client checks against it', async () => {
    const { mcpClient } = await connect(ROUTES);
    const { tools } = await mcpClient.listTools();
    expect(tools.find(t => t.name === 'superoffice_get_company')?.outputSchema?.type).toBe('object');
    expect(tools.find(t => t.name === 'superoffice_get_sale')?.outputSchema).toBeUndefined();
    const result = await mcpClient.callTool({ name: 'superoffice_get_company', arguments: { companyId: '9001' } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(COMPANY_IN_FORM);
    expect(texts(result)[0]).toBe(JSON.stringify(COMPANY_IN_FORM));
  });

  it('passes an answer that does not fit on as text only, never refused', () => {
    const tool = SUPEROFFICE_TOOLS.find(t => t.name === 'superoffice_get_company')!;
    const wrong = { ...COMPANY_IN_FORM, phones: '+45 70 20 30 40' };
    const result = mcpToolResult(tool, wrong);
    expect(result).not.toHaveProperty('structuredContent');
    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toBe(OUTPUT_NOT_IN_FORM_NOTE);
    expect(texts(result)[1]).toBe(JSON.stringify(wrong));
  });

  it('leaves a tool without a form as it was: text only', () => {
    const tool = SUPEROFFICE_TOOLS.find(t => t.name === 'superoffice_get_sale')!;
    expect(mcpToolResult(tool, { SaleId: 1 })).not.toHaveProperty('structuredContent');
  });
});
