import { createHash } from 'crypto';
import { buildSalesPermitOwnerMap, getSalesPermitKeys } from './ohlqWholesaleMatching';
import { matchesTenantProduct, type TenantConfig } from './tenantConfig';
import { normalizeOpportunityCategory } from './opportunityConfig';

type DailyRow = { reportDate: Date; permitNumber: string; agencyId: string; vendor: string; brand: string; wholesaleBottlesSold: number };
type Identity = { id: string; licenseeId: string | null; licenseeIds: { licenseeId: string }[] };
type Catalog = { itemCode: string; name: string; category: string | null };
export function buildDailyPurchaseEvents(
  rows: DailyRow[],
  accounts: Identity[],
  catalog: Catalog[],
  config: TenantConfig,
  owners: ReadonlyMap<string, { id: string } | null> = buildSalesPermitOwnerMap(accounts),
) {
  const masters = new Map(catalog.map(c => [c.itemCode,c]));
  return rows.flatMap(row => {
    const [permitKey] = getSalesPermitKeys(row.permitNumber);
    const owner = permitKey && owners.get(permitKey);
    if (!owner || row.wholesaleBottlesSold <= 0) return [];
    const wholesaleAccountId = owner.id;
    const master = masters.get(row.brand);
    const key = `${config.id}|${wholesaleAccountId}|${row.reportDate.toISOString().slice(0,10)}|${row.permitNumber}|${row.agencyId}|${row.vendor}|${row.brand}`;
    return [{ organizationId: config.id, wholesaleAccountId, reportDate: row.reportDate, agencyId: row.agencyId, vendor: row.vendor, itemCode: row.brand,
      itemName: master?.name ?? 'Name pending', category: normalizeOpportunityCategory(master?.category, master?.name), bottles: row.wholesaleBottlesSold,
      annualBottlesAfter: row.wholesaleBottlesSold, isTenantProduct: matchesTenantProduct({ config, vendor: row.vendor, itemCode: row.brand }),
      sourceKey: `DAILY_V3:${createHash('sha256').update(key).digest('hex')}` }];
  });
}
