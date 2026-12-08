import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { ECHO_VENDOR_ID } from '../lib/ohlqSalesData';
import { loadRetailPlacementSales, retailPlacementPairKey } from '../lib/retailPlacementSales';

const asOfDate = new Date('2026-12-07T00:00:00Z');
const earliest = new Date('2026-08-18T00:00:00Z');
const lastStock = new Date('2026-11-23T00:00:00Z');
const oldRetailSale = new Date('2025-01-31T00:00:00Z');

const defaultRow = {
  itemCode: '2802B', historyStartsOn: earliest, salesAsOfDate: asOfDate,
  lastListingDate: null, lastObservedStockDate: null, lastSaleDate: null, lastSaleActivityDate: null,
  actualBottles: null, actualStockedDays: null, actualFrom: null, actualThrough: null,
  statewideBottles: 4, statewideStockedDays: 120, statewideStores: 4, statewideFrom: earliest, statewideThrough: asOfDate,
};

const pair = (agencyId: string, agencyNumber = ' 40994 ', itemCode = '2802B') => ({ agencyId, agencyNumber, itemCode });

test('Placement leads with observed zero and signed consumer sell-through, and keeps sale-only trials historical', async () => {
  const coverage = [{ day: '2026-11-23', inventoryRevision: 'inventory-revision', echoRevision: 'echo-revision', statewideRevision: null }];
  const db = {
    $queryRaw: async (query: Prisma.Sql) => {
      if (query.sql.includes('snapshot_days AS')) {
        assert.match(query.sql, /c\."expectedFactsSha256" = f\.fingerprint/);
        assert.match(query.sql, /r\."rowCount" = \(SELECT count\(\*\) FROM "OhlqAnnualSalesRow"/);
        return coverage;
      }
      assert.ok(query.values.includes('40994'));
      assert.ok(query.values.includes(ECHO_VENDOR_ID));
      assert.ok(query.values.includes(ECHO_ORGANIZATION_ID));
      assert.ok(query.values.includes(JSON.stringify(coverage)));
      assert.match(query.sql, /s\."retailBottlesSold" > 0/);
      assert.match(query.sql, /s\."wholesaleBottlesSold" <> 0/);
      assert.match(query.sql, /coalesce\(s\."retailBottlesSold", 0\) AS bottles/);
      assert.match(query.sql, /i\."updatedAt"::text = c\."inventoryRevision"/);
      assert.match(query.sql, /d\."echoRevision" = c\."completedAt"::text \|\| '\|' \|\| c\."expectedFactsSha256"/);
      assert.match(query.sql, /c\."reportDate" IS NULL AND d\."statewideRevision" = r\."updatedAt"::text/);
      assert.match(query.sql, /i\."onHand" > 0/);
      return [
        { ...defaultRow, agencyId: 'stocked-zero', lastListingDate: lastStock, lastObservedStockDate: lastStock,
          actualBottles: 0, actualStockedDays: 92, actualFrom: earliest, actualThrough: lastStock },
        { ...defaultRow, agencyId: 'net-return', lastListingDate: lastStock, lastObservedStockDate: lastStock,
          actualBottles: -2, actualStockedDays: 45, actualFrom: earliest, actualThrough: lastStock },
        { ...defaultRow, agencyId: 'older-sale', lastSaleDate: oldRetailSale, lastSaleActivityDate: oldRetailSale },
        { ...defaultRow, agencyId: 'only-wholesale', lastSaleActivityDate: lastStock },
        { ...defaultRow, agencyId: 'no-record' },
        { ...defaultRow, agencyId: 'no-baseline', itemCode: '3135B', statewideStockedDays: null },
      ];
    },
  } as unknown as Pick<PrismaClient, '$queryRaw'>;
  const results = await loadRetailPlacementSales({ organizationId: ECHO_ORGANIZATION_ID, asOfDate, pairs: [
    pair('stocked-zero'), pair('net-return'), pair('older-sale'), pair('only-wholesale'), pair('no-record'),
    pair('no-baseline', '40995', '3135B'), pair('ignored', ' '),
  ], db });
  assert.equal(results.historyStartsOn, earliest);
  assert.equal(results.salesAsOfDate, asOfDate);
  assert.equal(results.byItem.get('2802B')?.bottlesPer30StockedDays, 1);
  assert.equal(results.byItem.get('2802B')?.stores, 4);
  assert.equal(results.byItem.has('3135B'), false);
  assert.deepEqual(results.byPair.get(retailPlacementPairKey('stocked-zero', '2802B')), {
    kind: 'HISTORICAL', lastObservedStockDate: lastStock, lastSaleDate: null,
    sellThrough: { bottles: 0, stockedDays: 92, bottlesPer30StockedDays: 0, stores: 1, from: earliest, through: lastStock },
  });
  assert.equal(results.byPair.get(retailPlacementPairKey('net-return', '2802B'))?.sellThrough?.bottles, -2);
  assert.deepEqual(results.byPair.get(retailPlacementPairKey('older-sale', '2802B')), {
    kind: 'HISTORICAL', lastObservedStockDate: null, lastSaleDate: oldRetailSale, sellThrough: null,
  });
  assert.deepEqual(results.byPair.get(retailPlacementPairKey('only-wholesale', '2802B')), {
    kind: 'HISTORICAL', lastObservedStockDate: null, lastSaleDate: null, sellThrough: null,
  });
  assert.equal(results.byPair.get(retailPlacementPairKey('no-record', '2802B'))?.kind, 'NEW');
  assert.equal(results.byPair.get(retailPlacementPairKey('no-baseline', '3135B'))?.kind, 'UNCERTAIN');
  assert.equal(results.byPair.has(retailPlacementPairKey('ignored', '2802B')), false);
});

test('Placement sell-through skips empty reads and enforces the Echo organization before querying', async () => {
  const db = { $queryRaw: async () => assert.fail('unexpected database query') } as unknown as Pick<PrismaClient, '$queryRaw'>;
  const results = await loadRetailPlacementSales({ organizationId: ECHO_ORGANIZATION_ID, asOfDate, pairs: [], db });
  assert.equal(results.byPair.size, 0);
  assert.equal(results.byItem.size, 0);
  assert.equal(results.historyStartsOn, null);
  await assert.rejects(loadRetailPlacementSales({ organizationId: 'other-organization', asOfDate, pairs: [pair('a')], db }), /Echo Spirits/);
});
