import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import type { AnalyticsDb } from '../lib/analytics/ohio';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { ECHO_VENDOR_ID } from '../lib/ohlqSalesData';
import {
  loadRetailPlacementOhio,
  retailPlacementOhioKey,
  type RetailPlacementOhioPair,
} from '../lib/retailPlacementOhio';

const asOfDate = new Date('2026-12-07T00:00:00Z');
const organizationId = ECHO_ORGANIZATION_ID;
const atMinottis = (itemCode: string): RetailPlacementOhioPair => ({
  agencyId: 'minottis',
  agencyNumber: ' 40994 ',
  itemCode,
});
const catalogProduct = (itemCode: string, name: string, retailPrice: number | null, productVolume = 25.4) =>
  ({ itemCode, name, retailPrice, productVolume });

test('Ohio supporting evidence checks verified style, comparable normalized price and net consumer sales', async () => {
  const dates = [new Date('2026-11-08T00:00:00Z'), asOfDate];
  const catalog = [
    catalogProduct('2802B', 'Echo barrel proof bourbon', 55.95),
    catalogProduct('2806B', 'Echo spiced rum', 29.45),
    catalogProduct('3135B', 'Echo vodka', 17.95),
    catalogProduct('6539B', 'Middle West Cask Strength Bourbon', 54.99),
    catalogProduct('1211B', 'Middle West Single Barrel Select', 54.99),
    catalogProduct('9520B', 'Watershed Uncut Unfiltered Bourbon', 69.99),
    catalogProduct('2073B', 'Cleveland Black Reserve', 54.99),
    catalogProduct('0997B', 'Black Diamond Barrel Proof', 74.99),
    catalogProduct('8997B', 'Stillwrights Spiced Rum', 25.99),
    catalogProduct('2452D', 'Buckeye Vodka', 34.99, 59.2),
    catalogProduct('FAKE', 'Ohio Craft Bourbon', 54.99),
  ];
  const queriedCodes: string[] = [];
  const db = {
    $queryRaw: async (sql: Prisma.Sql) => {
      assert.match(sql.text, /s\."rowCount" = COALESCE/);
      assert.equal(sql.values.filter((value) => value instanceof Date).length, 4);
      return dates.map((reportDate) => ({ reportDate }));
    },
    ohlqBrandMasterItem: {
      findMany: async ({ where }: { where: { itemCode: { in: string[] } } }) => {
        queriedCodes.push(...where.itemCode.in);
        return catalog.filter(({ itemCode }) => where.itemCode.in.includes(itemCode));
      },
    },
    organizationProduct: {
      findMany: async ({ where }: { where: { organizationId: string } }) => {
        assert.equal(where.organizationId, organizationId);
        return [{ externalItemCode: '9520B' }];
      },
    },
    ohlqAnnualSalesRow: {
      groupBy: async ({ where, by, _sum }: Prisma.OhlqAnnualSalesRowGroupByArgs) => {
        assert.deepEqual(by, ['agencyId', 'brand']);
        assert.deepEqual(_sum, { retailBottlesSold: true });
        assert.deepEqual(where, {
          agencyId: { in: ['40994'] },
          brand: { in: ['6539B', '1211B', '8997B', '2452D'] },
          vendor: { not: ECHO_VENDOR_ID },
          reportDate: { in: dates },
        });
        return [
          { agencyId: '40994', brand: '6539B', _sum: { retailBottlesSold: 2 } },
          { agencyId: '40994', brand: '1211B', _sum: { retailBottlesSold: -1 } },
          { agencyId: '40994', brand: '2452D', _sum: { retailBottlesSold: 2 } },
        ];
      },
    },
  } as unknown as AnalyticsDb;
  const result = await loadRetailPlacementOhio({
    organizationId, asOfDate, db, pairs: ['2802B', '2806B', '3135B', '2796B'].map(atMinottis),
  });
  assert.equal(queriedCodes.includes('FAKE'), false);
  const bourbon = result.get(retailPlacementOhioKey('minottis', '2802B'));
  assert.deepEqual(bourbon, {
    status: 'AVAILABLE',
    from: '2026-11-08',
    through: '2026-12-07',
    observedDays: 2,
    windowDays: 30,
    comparisons: [{
      itemCode: '6539B',
      itemName: 'Middle West Cask Strength Bourbon',
      retailBottles: 2,
      equivalentBottles: 2,
      price750: 54.99,
      sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/middle-west-spirits-cask-strength-bourbon-whiskey',
    }],
  });
  const vodka = result.get(retailPlacementOhioKey('minottis', '3135B'));
  assert.equal(vodka?.comparisons[0].price750, 15);
  assert.equal(vodka?.comparisons[0].equivalentBottles, 4.67);
  assert.equal(result.get(retailPlacementOhioKey('minottis', '2806B'))?.status, 'NO_VERIFIED_SALES');
  assert.equal(result.get(retailPlacementOhioKey('minottis', '2796B'))?.status, 'UNSUPPORTED_STYLE');
});

test('Ohio supporting evidence distinguishes missing reports from an unavailable catalog price', async () => {
  const db = {
    $queryRaw: async () => [],
    ohlqBrandMasterItem: { findMany: async () => [] },
    organizationProduct: { findMany: async () => [] },
  } as unknown as AnalyticsDb;
  const pairs = [atMinottis('2802B')];
  const key = retailPlacementOhioKey('minottis', '2802B');
  const missing = await loadRetailPlacementOhio({ organizationId, asOfDate, db, pairs });
  assert.deepEqual(missing.get(key), {
    status: 'NO_COVERAGE',
    from: null,
    through: null,
    observedDays: 0,
    windowDays: 30,
    comparisons: [],
  });

  const withReports = { ...db, $queryRaw: async () => [{ reportDate: asOfDate }] } as unknown as AnalyticsDb;
  const missingPrice = await loadRetailPlacementOhio({ organizationId, asOfDate, db: withReports, pairs });
  assert.equal(missingPrice.get(key)?.status, 'PRICE_UNAVAILABLE');
  assert.equal(missingPrice.get(key)?.observedDays, 1);
});

test('Ohio supporting evidence enforces Echo scope and does not query unknown styles', async () => {
  const db = {} as AnalyticsDb;
  const pairs = [atMinottis('2796B')];
  await assert.rejects(loadRetailPlacementOhio({ organizationId: 'wrong-tenant', asOfDate, db, pairs }), /restricted to Echo/);
  const unknown = await loadRetailPlacementOhio({ organizationId, asOfDate, db, pairs });
  assert.equal(unknown.get(retailPlacementOhioKey('minottis', '2796B'))?.status, 'UNSUPPORTED_STYLE');
});
