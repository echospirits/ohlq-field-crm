import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { TenantConfig } from '../lib/tenantConfig';
import { getTenantConfig } from '../lib/tenantConfig';
import {
  ECHO_VENDOR_ID,
  getAgencyRecentItemSales,
  getTenantAccountSalesEventWhere,
  getWholesaleRecentPurchases,
  getOhlqWindowStartDate,
  isEchoItem,
  normalizeOhlqId,
  summarizeLinkedWholesaleAccountSales,
  toAgencySalesSummaryItems,
} from '../lib/ohlqSalesData';

const otherTenantConfig: TenantConfig = {
  appName: 'Neat',
  digestName: 'Neat',
  entityName: 'Other Distillery',
  id: 'other-tenant',
  productLabel: 'Other Distillery',
  productPluralLabel: 'Other Distillery items',
  productFilter: { excludedItemCodes: [], itemCodes: ['0200B'], mode: 'item-list', vendorIds: ['OTHER'] },
};

describe('OHLQ Echo item filtering', () => {
  it('includes Echo vendor rows and excludes item code 3150B', () => {
    assert.equal(isEchoItem(ECHO_VENDOR_ID, '0100A'), true);
    assert.equal(isEchoItem(ECHO_VENDOR_ID.toLowerCase(), '0100A'), true);
    assert.equal(isEchoItem(ECHO_VENDOR_ID, '3150B'), false);
    assert.equal(isEchoItem('000000932', '0100A'), false);
  });

  it('builds tenant-specific purchase timeline filters', () => {
    assert.deepEqual(
      getTenantAccountSalesEventWhere({
        appName: 'Tenant',
        digestName: 'Tenant',
        entityName: 'Tenant Co.',
        id: 'tenant',
        productLabel: 'Tenant',
        productPluralLabel: 'Tenant products',
        productFilter: { excludedItemCodes: [], itemCodes: ['A', 'B'], mode: 'item-list', vendorIds: ['VENDOR'] },
      }),
      { itemCode: { in: ['A', 'B'] } },
    );
    assert.deepEqual(
      getTenantAccountSalesEventWhere({
        appName: 'Tenant',
        digestName: 'Tenant',
        entityName: 'Tenant Co.',
        id: 'tenant',
        productLabel: 'Tenant',
        productPluralLabel: 'Tenant products',
        productFilter: { excludedItemCodes: ['X'], itemCodes: [], mode: 'vendor-exclusions', vendorIds: ['VENDOR'] },
      }),
      { itemCode: { notIn: ['X'] }, vendor: { in: ['VENDOR'] } },
    );
  });
});

describe('getWholesaleRecentPurchases', () => {
  it('keeps both lists on linked permits and the inclusive 30 report dates', async () => {
    const end = new Date('2026-12-13');
    const rows = [
      ['2026-11-13', '04739215-1', 101, ECHO_VENDOR_ID],
      ['2026-11-14', '04739215-1', 20, ECHO_VENDOR_ID],
      ['2026-12-13', '04739215-1', 75, 'OTHER'],
      ['2026-12-12', '04739215-2', 40, ECHO_VENDOR_ID],
      ['2026-12-12', '04739215-1-1', 21, ECHO_VENDOR_ID],
      ['2026-12-12', '01162963-1', 505, 'OTHER'],
      ['2026-12-12', '03453100-1', 337, 'OTHER'],
      ['2026-12-12', '05983793-1', 18, 'OTHER'],
      ['2026-12-14', '04739215-1', 21, 'OTHER'],
    ].map(([date, permitNumber, wholesaleBottlesSold, vendor]) => ({
      reportDate: new Date(String(date)), agencyId: '30725', brand: vendor === ECHO_VENDOR_ID ? '5656L' : 'OTHER',
      permitNumber, wholesaleBottlesSold, vendor,
    }));
    const db = {
      account: { findMany: async () => [
        { licenseeId: '4739215-2', address: '1715 W 3rd Ave', zip: '43212' },
        { licenseeId: '01162963-1', address: '1765 W 3rd Ave', zip: '43212' },
      ] },
      wholesaleAccount: { findMany: async () => [
        { id: 'knotty', licenseeId: '04739215-1', licenseeIds: [{ licenseeId: '4739215' }], address: '1765 W 3rd Ave', zip: '43212' },
        { id: 'diner', licenseeId: '05983793-1', address: '1715 W 3rd Ave', zip: '43212' },
      ] },
      ohlqAnnualSalesByWholesaleRow: {
        findFirst: async () => ({ reportDate: end }),
        findMany: async ({ where }: { where: { reportDate: { gte: Date; lte: Date } } }) =>
          rows.filter(r => r.reportDate >= where.reportDate.gte && r.reportDate <= where.reportDate.lte),
      },
      ohlqBrandMasterItem: { findMany: async () => [] },
    } as unknown as PrismaClient;
    const result = await getWholesaleRecentPurchases({ db, config: getTenantConfig(),
      account: { id: 'knotty', licenseeId: '04739215-1', licenseeIds: ['4739215'], address: '1765 W 3rd Ave', zip: '43212' } });
    assert.deepEqual([result.startDate, result.endDate], ['2026-11-14', '2026-12-13']);
    assert.deepEqual([result.all.totalBottlesSold, result.tracked.totalBottlesSold], [95, 20]);
    assert.deepEqual([result.all.count, result.tracked.count], [2, 1]);
    const unlinked = await getWholesaleRecentPurchases({ db, config: getTenantConfig(),
      account: { officialAccountId: 'official', address: '1765 W 3rd Ave', zip: '43212' } });
    assert.equal(unlinked.licenseeId, null);
    assert.equal(unlinked.all.purchaseLineCount, 0);
  });

  it('ignores a transient directory conflict for The Silos but keeps its reported purchases across agencies', async () => {
    const account = { id: 'silos', licenseeId: '1998001', address: '810 E 1st St', city: 'Dayton', state: 'OH', zip: '45402' };
    const directory = [
      { ...account, name: 'The Silos', ownership: 'Local operator' },
      { licenseeId: '01998001-1', name: 'Brandt', ownership: 'Transient wholesale', address: '4563 Roosevelt Blvd Unit 6', city: 'Middletown', state: 'OH', zip: '45044' },
    ];
    const sale = { permitNumber: '01998001-1', reportDate: new Date('2026-12-13'), agencyId: '10562', brand: 'OTHER', vendor: 'OTHER' };
    const db = {
      wholesaleAccount: { findMany: async () => [account] },
      account: {
        findMany: async ({ select }: { select: Record<string, boolean> }) => {
          assert.equal(select.name, true);
          assert.equal(select.ownership, true);
          return directory.map(row => Object.fromEntries(Object.entries(row).filter(([field]) => select[field])));
        },
      },
      ohlqAnnualSalesByWholesaleRow: {
        findFirst: async () => ({ reportDate: sale.reportDate }),
        findMany: async () => [
          { ...sale, brand: '2847B', vendor: ECHO_VENDOR_ID, wholesaleBottlesSold: 13 },
          { ...sale, wholesaleBottlesSold: 71 },
          { ...sale, agencyId: '90122', wholesaleBottlesSold: 54 },
          { ...sale, permitNumber: '01998001-2', wholesaleBottlesSold: 99 },
        ],
      },
      ohlqBrandMasterItem: { findMany: async () => [] },
    } as unknown as PrismaClient;

    const result = await getWholesaleRecentPurchases({ db, account, config: getTenantConfig() });
    assert.deepEqual([result.tracked.totalBottlesSold, result.all.totalBottlesSold], [13, 138]);
    assert.equal(result.all.purchaseLineCount, 3);
  });

  it('returns every aggregated item in bottle-descending, name-ascending, stable code order', async () => {
    const rows = Array.from({ length: 277 }, (_, index) => ({
      agencyId: '10101', brand: `ITEM${String(index).padStart(3, '0')}`,
      permitNumber: '00072045-1', vendor: ECHO_VENDOR_ID,
      wholesaleBottlesSold: index === 276 ? 100 : 1,
    }));
    // Aggregation must happen before ranking, and identical names retain stable item-code order.
    rows.push({ ...rows[275], wholesaleBottlesSold: 100 });
    const db = {
      account: { findMany: async () => [] },
      ohlqAnnualSalesByWholesaleRow: {
        findFirst: async () => ({ reportDate: new Date('2026-05-12T00:00:00.000Z') }),
        findMany: async () => rows,
      },
      // Identical display names can have different per-bottle prices.
      ohlqBrandMasterItem: { findMany: async () => rows.map((row, index) => ({
        itemCode: row.brand, name: index < 2 ? 'Same name' : `Product ${String(277 - index).padStart(3, '0')}`,
        wholesalePrice: [new Prisma.Decimal('12.49'), new Prisma.Decimal('17.25'), new Prisma.Decimal(0)][index] ?? null,
      })) },
    } as unknown as PrismaClient;
    const result = await getWholesaleRecentPurchases({ licenseeId: '72045-01', config: getTenantConfig(), db });
    for (const list of [result.all, result.tracked]) {
      assert.equal(list.count, 277);
      assert.equal(list.items.length, 277);
      assert.equal(list.purchaseLineCount, 278);
      assert.equal(list.totalBottlesSold, 476);
      assert.deepEqual(list.items.slice(0, 3).map((item) => item.itemCode), ['ITEM275', 'ITEM276', 'ITEM274']);
      assert.deepEqual(list.items.slice(-2).map((item) => item.itemCode), ['ITEM000', 'ITEM001']);
      assert.deepEqual(list.items.slice(-2).map((item) => item.wholesalePrice), [12.49, 17.25]);
      assert.equal(list.items.find((item) => item.itemCode === 'ITEM002')?.wholesalePrice, null);
      assert.equal(list.items[0].purchaseLineCount, 2);
    }
  });

  it('matches explicitly linked permits and aggregates purchases by item name', async () => {
    const whereClauses: unknown[] = [];
    const db = {
      account: {
        findMany: async () => [],
      },
      ohlqAnnualSalesByWholesaleRow: {
        findFirst: async () => ({ reportDate: new Date('2026-05-12T00:00:00.000Z') }),
        findMany: async ({ where }: { where: unknown }) => {
          whereClauses.push(where);
          return [
          {
            agencyId: '10101',
            brand: '0100A',
            permitNumber: '00072045-1',
            reportDate: new Date('2026-05-12T00:00:00.000Z'),
            vendor: ECHO_VENDOR_ID,
            wholesaleBottlesSold: 3,
          },
          {
            agencyId: '10100',
            brand: '0200B',
            permitNumber: '00072045-1',
            reportDate: new Date('2026-05-11T00:00:00.000Z'),
            vendor: 'OTHER',
            wholesaleBottlesSold: 1,
          },
          {
            agencyId: '10100',
            brand: '0100A',
            permitNumber: '00072045-2',
            reportDate: new Date('2026-05-10T00:00:00.000Z'),
            vendor: ECHO_VENDOR_ID,
            wholesaleBottlesSold: 2,
          },
          {
            agencyId: '10200',
            brand: '0300C',
            permitNumber: '99999999-1',
            reportDate: new Date('2026-05-10T00:00:00.000Z'),
            vendor: 'OTHER',
            wholesaleBottlesSold: 99,
          },
          ];
        },
      },
      ohlqBrandMasterItem: {
        findMany: async () => [
          { itemCode: '0200B', name: 'Zeta Whiskey', wholesalePrice: new Prisma.Decimal('19.50') },
          { itemCode: '0100B', name: 'Alpha Vodka', wholesalePrice: new Prisma.Decimal('9.50') },
        ],
      },
    } as unknown as PrismaClient;

    const result = await getWholesaleRecentPurchases({
      account: { licenseeId: '72045', licenseeIds: ['72045-1', '72045-2'] },
      config: getTenantConfig(),
      db,
      licenseeId: '72045',
    });

    assert.equal(result.tracked.count, 1);
    assert.equal(result.all.count, 2);
    assert.equal(result.all.purchaseLineCount, 3);
    assert.equal(result.all.totalBottlesSold, 6);
    assert.deepEqual(result.all.items.map((item) => item.itemCode), ['0100A', '0200B']);
    assert.deepEqual(result.all.items.map((item) => item.wholesalePrice), [null, 19.50]);
    assert.equal(result.tracked.items[0].itemCode, '0100A');
    assert.equal(result.tracked.items[0].itemName, 'Name pending');
    assert.equal(result.tracked.items[0].totalBottlesSold, 5);
    assert.equal(result.tracked.items[0].purchaseLineCount, 2);
    assert.equal(result.tracked.items[0].agencyCount, 2);
    assert.equal(result.productLabel, 'Echo');

    const otherTenantResult = await getWholesaleRecentPurchases({
      account: { licenseeId: '72045', licenseeIds: ['72045-1', '72045-2'] },
      config: otherTenantConfig,
      db,
    });
    assert.deepEqual(otherTenantResult.tracked.items.map((item) => item.itemCode), ['0200B']);
    assert.equal(otherTenantResult.tracked.items[0].wholesalePrice, 19.50);
    assert.equal(otherTenantResult.tracked.totalBottlesSold, 1);
    assert.equal(otherTenantResult.productLabel, 'Other Distillery');
    assert.deepEqual(otherTenantResult.all, result.all);
    for (const where of whereClauses) {
      assert.equal((where as { brand?: unknown }).brand, undefined);
      assert.ok((where as { OR: unknown[] }).OR.length > 0);
    }
  });
});

describe('getAgencyRecentItemSales', () => {
  it('keeps permanently retained Echo history outside the inclusive 7 and 30 day totals', async () => {
    const endDate = new Date('2026-11-20T00:00:00.000Z');
    const rows = [
      ['2025-01-01', 1_000, 0],
      ['2026-10-21', 100, 0],
      ['2026-10-22', 3, 0],
      ['2026-11-13', 5, 0],
      ['2026-11-14', 2, 2],
      ['2026-11-20', 4, 1],
    ].map(([date, retail, wholesale]) => ({
      reportDate: new Date(`${date}T00:00:00.000Z`),
      retailBottlesSold: Number(retail), wholesaleBottlesSold: Number(wholesale),
    }));
    const db = {
      ohlqAnnualSalesRow: {
        findFirst: async () => ({ reportDate: endDate }),
        groupBy: async ({ where }: { where: { reportDate: { gte: Date; lte: Date } } }) => {
          const included = rows.filter(row => row.reportDate >= where.reportDate.gte && row.reportDate <= where.reportDate.lte);
          return [{
            brand: '2804B', _max: { reportDate: endDate },
            _sum: {
              retailBottlesSold: included.reduce((sum, row) => sum + row.retailBottlesSold, 0),
              wholesaleBottlesSold: included.reduce((sum, row) => sum + row.wholesaleBottlesSold, 0),
            },
          }];
        },
      },
      ohlqBrandMasterItem: { findMany: async () => [{ itemCode: '2804B', name: 'Echo Bourbon' }] },
    } as unknown as PrismaClient;

    const windows = await getAgencyRecentItemSales({ agencyId: '10101', config: getTenantConfig(), db });

    assert.deepEqual(windows.map(window => ({
      days: window.days, start: window.startDate, end: window.endDate,
      retail: window.items[0].retailBottlesSold, wholesale: window.items[0].wholesaleBottlesSold,
    })), [
      { days: 7, start: '2026-11-14', end: '2026-11-20', retail: 6, wholesale: 3 },
      { days: 30, start: '2026-10-22', end: '2026-11-20', retail: 14, wholesale: 3 },
    ]);
  });

  it('uses the selected organization products for both sales windows', async () => {
    const whereClauses: unknown[] = [];
    const db = {
      ohlqAnnualSalesRow: {
        findFirst: async () => ({ reportDate: new Date('2026-05-12T00:00:00.000Z') }),
        groupBy: async ({ where }: { where: unknown }) => {
          whereClauses.push(where);
          return [{ brand: '0200B', _max: { reportDate: new Date('2026-05-12T00:00:00.000Z') }, _sum: { retailBottlesSold: 2, wholesaleBottlesSold: 0 } }];
        },
      },
      ohlqBrandMasterItem: { findMany: async () => [{ itemCode: '0200B', name: 'Zeta Whiskey' }] },
    } as unknown as PrismaClient;

    const windows = await getAgencyRecentItemSales({ agencyId: '10101', config: otherTenantConfig, db });
    assert.equal(whereClauses.length, 2);
    for (const where of whereClauses) {
      assert.deepEqual((where as { brand: unknown }).brand, { in: ['0200B'] });
      assert.equal((where as { agencyId: string }).agencyId, '10101');
    }
    assert.deepEqual(windows.map((window) => window.items.map((item) => item.itemCode)), [['0200B'], ['0200B']]);
  });
});

describe('summarizeLinkedWholesaleAccountSales', () => {
  it('never credits a sibling or chooses an owner for a shared full permit', () => {
    const result = summarizeLinkedWholesaleAccountSales({
      accounts: [{ id: 'one', licenseeId: '7-1' }, { id: 'two', licenseeId: '07-01' }, { id: 'three', licenseeId: '7' }],
      rows: ['7-1', '7-2'].map(permitNumber => ({ brand: '2847B', permitNumber, vendor: ECHO_VENDOR_ID, wholesaleBottlesSold: 1 })),
    });
    assert.deepEqual([...result.values()].map(r => r.allBottles), [0, 0, 0]);
  });

  it('populates every linked account from raw permit sales, including Echo volume', () => {
    const result = summarizeLinkedWholesaleAccountSales({
      accounts: [
        { id: 'account-1', licenseeId: '1998001', licenseeIds: [{ licenseeId: '1998001-1' }] },
        { id: 'account-2', licenseeId: '72045', licenseeIds: [] },
      ],
      rows: [
        { brand: '2847B', permitNumber: '01998001-1', vendor: ECHO_VENDOR_ID, wholesaleBottlesSold: 9 },
        { brand: 'OTHER', permitNumber: '01998001-1', vendor: 'OTHER', wholesaleBottlesSold: 12 },
      ],
    });

    assert.deepEqual(result.get('account-1'), { accountId: 'account-1', allBottles: 21, echoBottles: 9 });
    assert.deepEqual(result.get('account-2'), { accountId: 'account-2', allBottles: 0, echoBottles: 0 });
  });
});

describe('normalizeOhlqId', () => {
  it('normalizes without removing meaningful formatting', () => {
    assert.equal(normalizeOhlqId(' 00072045-1 '), '00072045-1');
    assert.equal(normalizeOhlqId('t40949003'), 'T40949003');
    assert.equal(normalizeOhlqId(''), null);
  });
});

describe('getOhlqWindowStartDate', () => {
  it('uses inclusive report-date windows', () => {
    assert.equal(getOhlqWindowStartDate(new Date('2026-05-12T00:00:00.000Z'), 7).toISOString(), '2026-05-06T00:00:00.000Z');
    assert.equal(getOhlqWindowStartDate(new Date('2026-05-12T00:00:00.000Z'), 30).toISOString(), '2026-04-13T00:00:00.000Z');
  });
});

describe('toAgencySalesSummaryItems', () => {
  it('aggregates and labels item-code sales rows', () => {
    const items = toAgencySalesSummaryItems(
      [
        {
          brand: '0100A',
          _max: { reportDate: new Date('2026-05-12T00:00:00.000Z') },
          _sum: { retailBottlesSold: 8, wholesaleBottlesSold: 4 },
        },
        {
          brand: '0200B',
          _max: { reportDate: new Date('2026-05-10T00:00:00.000Z') },
          _sum: { retailBottlesSold: 2, wholesaleBottlesSold: 0 },
        },
      ],
      new Map([
        ['0100A', 'Echo Vodka'],
        ['0200B', 'Echo Rum'],
      ]),
    );

    assert.deepEqual(items.map((item) => item.itemCode), ['0100A', '0200B']);
    assert.equal(items[0].itemName, 'Echo Vodka');
    assert.equal(items[0].totalBottlesSold, 12);
    assert.equal(items[0].mostRecentSaleDate, '2026-05-12');
  });

  it('keeps item-code displays readable while waiting for the brand master lookup', () => {
    const items = toAgencySalesSummaryItems(
      [
        {
          brand: '0300C',
          _max: { reportDate: new Date('2026-05-12T00:00:00.000Z') },
          _sum: { retailBottlesSold: 1, wholesaleBottlesSold: 0 },
        },
      ],
      new Map(),
    );

    assert.equal(items[0].itemCode, '0300C');
    assert.equal(items[0].itemName, 'Name pending');
  });
});
