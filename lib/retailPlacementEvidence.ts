import type { AnalyticsDb } from './analytics/ohio';
import { loadRetailPlacementOhio, retailPlacementOhioKey, type RetailPlacementOhioPair } from './retailPlacementOhio';
import { loadRetailPlacementSales, retailPlacementPairKey } from './retailPlacementSales';

/** Attach the same sales and Ohio comparison evidence to either view's selected placement pairs. */
export async function loadRetailPlacementEvidence<T extends RetailPlacementOhioPair>(input: {
  organizationId: string;
  asOfDate: Date;
  pairs: readonly T[];
  db?: AnalyticsDb;
}) {
  const [sales, ohio] = await Promise.all([
    loadRetailPlacementSales(input),
    loadRetailPlacementOhio(input),
  ]);

  return input.pairs.map((pair) => ({
    ...pair,
    trial: sales.byPair.get(retailPlacementPairKey(pair.agencyId, pair.itemCode)),
    statewide: sales.byItem.get(pair.itemCode),
    ohio: ohio.get(retailPlacementOhioKey(pair.agencyId, pair.itemCode)),
  }));
}
