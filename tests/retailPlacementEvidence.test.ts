import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import type { AnalyticsDb } from '../lib/analytics/ohio';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { loadRetailPlacementEvidence } from '../lib/retailPlacementEvidence';

test('Placement views share a statewide SKU rate and keep sales and Ohio evidence scoped to each store', async () => {
  const asOfDate = new Date('2026-12-07T00:00:00Z');
  const olderRetailSale = new Date('2025-01-31T00:00:00Z');
  const pairs = [
    { agencyId: 'other', agencyNumber: '40995', itemCode: '3135B', itemName: 'Echo Vodka' },
    { agencyId: 'minottis', agencyNumber: '40994', itemCode: '3135B', itemName: 'Echo Vodka' },
  ];
  const rate = {
    itemCode: '3135B', historyStartsOn: asOfDate, salesAsOfDate: asOfDate,
    lastListingDate: null, lastObservedStockDate: null,
    actualBottles: null, actualStockedDays: null, actualFrom: null, actualThrough: null,
    statewideBottles: 10, statewideStockedDays: 100, statewideStores: 5, statewideFrom: asOfDate, statewideThrough: asOfDate,
  };
  const db = {
    $queryRaw: async (sql: Prisma.Sql) => {
      if (sql.text.includes('snapshot_days AS')) return [];
      if (sql.text.includes('requested(agency_id')) return [
        { ...rate, agencyId: 'minottis', lastSaleDate: olderRetailSale, lastSaleActivityDate: olderRetailSale },
        { ...rate, agencyId: 'other', lastSaleDate: null, lastSaleActivityDate: null },
      ];
      return [{ reportDate: asOfDate }];
    },
    ohlqBrandMasterItem: { findMany: async () => [
      { itemCode: '3135B', name: 'Echo Vodka', retailPrice: 17.95, productVolume: 25.4 },
      { itemCode: '2452B', name: 'Buckeye Vodka', retailPrice: 20, productVolume: 25.4 },
    ] },
    organizationProduct: { findMany: async () => [] },
    ohlqAnnualSalesRow: { groupBy: async () => [
      { agencyId: '40994', brand: '2452B', _sum: { retailBottlesSold: 2 } },
    ] },
  } as unknown as AnalyticsDb;

  const rows = await loadRetailPlacementEvidence({ organizationId: ECHO_ORGANIZATION_ID, asOfDate, pairs, db });
  assert.deepEqual(rows.map(({ agencyId, itemName }) => [agencyId, itemName]), [['other', 'Echo Vodka'], ['minottis', 'Echo Vodka']]);
  assert.equal(rows[0].trial?.kind, 'NEW');
  assert.equal(rows[0].ohio?.status, 'NO_VERIFIED_SALES');
  assert.equal(rows[1].trial?.kind, 'HISTORICAL');
  assert.equal(rows[1].trial?.lastSaleDate, olderRetailSale);
  assert.equal(rows[1].trial?.sellThrough, null);
  assert.equal(rows[1].ohio?.comparisons[0]?.retailBottles, 2);
  assert.equal(rows[1].statewide, rows[0].statewide);
  assert.equal(rows[1].statewide?.bottlesPer30StockedDays, 3);
});
