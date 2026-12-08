import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { loadRetailPlacementCandidates } from '../lib/retailPlacementCandidates';

const date = new Date('2026-11-19T00:00:00.000Z');
const probe = { organizationId: ECHO_ORGANIZATION_ID, search: '', page: 1 };

function fixture(rowCount = 3) {
  const queries: Prisma.Sql[] = [];
  const db = {
    organizationProduct: { findMany: async () => [{ externalItemCode: 'B' }, { externalItemCode: 'D' }, { externalItemCode: 'Z' }] },
    ohlqTenantInventoryImportStatus: { findFirst: async () => ({ reportDate: date, rowCount, diagnostics: { distilleryOnlyItemCodes: ['D'] } }) },
    ohlqBrandMasterItem: { findMany: async () => [
      { itemCode: 'B', solItemStatusCode: '70' }, { itemCode: 'D', solItemStatusCode: '70' }, { itemCode: 'Z', solItemStatusCode: '90' },
    ] },
    ohlqAgencyInventorySnapshot: { findMany: async ({ where }: Prisma.OhlqAgencyInventorySnapshotFindManyArgs) => {
      assert.deepEqual(where, { organizationId: ECHO_ORGANIZATION_ID, snapshotDate: date });
      return ['B', 'D', 'Z'].map((itemCode) => ({ itemCode, detailCodeDescription: 'Retail', status: 'Active' }));
    } },
    $queryRaw: async (query: Prisma.Sql) => {
      queries.push(query);
      return [{ agencyId: 'a', itemCode: 'B' }];
    },
  } as unknown as PrismaClient;
  return { db, queries };
}

test('Placement uses eligible tenant products, current-listing exclusions and existing decisions before pagination', async () => {
  const { db, queries } = fixture();
  const result = await loadRetailPlacementCandidates({ ...probe, db });
  assert.equal(result.inventoryAsOf, date);
  assert.equal(result.candidates.length, 1);
  const [query] = queries;
  assert.match(query.text, /NOT EXISTS \([\s\S]*listing\."agencyNumber" = a\."agencyId"[\s\S]*listing\."itemCode" = f\."itemCode"/);
  assert.match(query.text, /legacy\.status <> 'DISMISSED'/);
  assert.match(query.text, /legacy\."snoozedUntil" <= CURRENT_TIMESTAMP/);
  assert.match(query.text, /confidence IN \('HIGH', 'MEDIUM'\)/);
  assert.ok(query.values.includes('B'));
  assert.ok(!query.values.includes('D') && !query.values.includes('Z'));
  assert.deepEqual(query.values.slice(-2), [26, 0]);
});

test('Placement search preserves account scope and treats characters as literal text', async () => {
  const { db, queries } = fixture();
  await loadRetailPlacementCandidates({ ...probe, db, agencyId: 'a', search: '100% rye_', page: 2 });
  const [query] = queries;
  assert.ok(query.values.includes('a'));
  assert.ok(query.values.includes('%100\\% rye\\_%'));
  assert.doesNotMatch(query.text, /confidence IN/);
  assert.deepEqual(query.values.slice(-2), [26, 25]);
});

test('Placement requires a reconciled inventory snapshot and Echo tenant access', async () => {
  const { db, queries } = fixture(4);
  assert.deepEqual(await loadRetailPlacementCandidates({ ...probe, db }), { inventoryAsOf: null, candidates: [] });
  assert.equal(queries.length, 0);
  await assert.rejects(() => loadRetailPlacementCandidates({ ...probe, db, organizationId: 'other' }));
});
