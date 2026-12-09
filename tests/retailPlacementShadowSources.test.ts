import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { loadRetailPlacementShadowSources } from '../lib/retailPlacementShadowSources';

test('shadow sources preserve observed listings for forecast-ineligible products', async () => {
  const date = '2026-12-08';
  const observedAgencyId = 'oh-retail-1';
  const otherAgencyId = 'oh-retail-2';
  const eligibleCode = '2806B';
  const ineligibleCode = '2848B';
  const db = {
    $queryRaw: async () => [{
      inventoryAsOfDate: date,
      inventoryDiagnostics: {},
      observedInventoryDates: [date],
      coverage: [{ date, inventoryRevision: 'inventory', echoRevision: 'echo', statewideRevision: null,
        retailRevision: 'echo', inventoryItemCodes: [eligibleCode, ineligibleCode] }],
      agencies: [{ agencyId: observedAgencyId, agencyNumber: '10573' }, { agencyId: otherAgencyId, agencyNumber: '20619' }],
      catalog: [{ itemCode: eligibleCode, solItemStatusCode: '70' }, { itemCode: ineligibleCode, solItemStatusCode: '30' }],
      latestListings: [eligibleCode, ineligibleCode].map((itemCode) => ({ itemCode, detailCodeDescription: 'A3A BAIL', status: null })),
      historicalSales: [{ agencyId: observedAgencyId, itemCode: ineligibleCode,
        firstHistoricalRetailSaleDate: null, firstHistoricalWholesaleSaleDate: '2025-11-01' }],
      observations: [[observedAgencyId, ineligibleCode, date, 3, -1]],
    }],
  } as unknown as Pick<PrismaClient, '$queryRaw'>;

  const source = await loadRetailPlacementShadowSources({ organizationId: ECHO_ORGANIZATION_ID, asOfDate: date, db });

  assert.deepEqual(source.forecastItemCodes, [eligibleCode]);
  assert.deepEqual(source.pairs.filter((pair) => pair.forecastEligible).map((pair) => [pair.agencyId, pair.itemCode]), [
    [observedAgencyId, eligibleCode], [otherAgencyId, eligibleCode],
  ]);
  assert.deepEqual(source.pairs.find((pair) => pair.itemCode === ineligibleCode), {
    agencyId: observedAgencyId, agencyNumber: '10573', itemCode: ineligibleCode, forecastEligible: false,
    firstHistoricalRetailSaleDate: null, firstHistoricalWholesaleSaleDate: '2025-11-01',
  });
  assert.deepEqual(source.observations, [{
    agencyId: observedAgencyId, itemCode: ineligibleCode, date, listed: true, onHand: 3, netRetailBottles: -1,
  }]);
});
