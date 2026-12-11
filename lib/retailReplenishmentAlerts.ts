import { Prisma, type AgencyProductOpportunityState, type PrismaClient } from '@prisma/client';
import { addDaysToDateInputValue, formatEasternDateInputValue, zonedDateTimeToUtc } from './dateTime';
import { prisma } from './prisma';
import { DC_INVENTORY_SOURCE, type DcWarehouse } from './productionForecasting/operationalSignals/dcInventory';
import { warehouseForAgency } from './productionForecasting/operationalSignals/demand';

export const RETAIL_REPLENISHMENT_DAYS = 10;
const replenishmentStates = ['RESTOCK', 'STOCKOUT'] as const;

export function isRetailReplenishmentState(state?: AgencyProductOpportunityState) {
  return replenishmentStates.some((replenishmentState) => replenishmentState === state);
}

type RetailReplenishmentCandidate = {
  id: string;
  agencyNumber: string;
  assignedWarehouse: string | null;
  stockedWarehouses: string[];
};

/** Verify the latest store window and the warehouse's current accepted inventory at read time. */
export async function getRetailReplenishmentAlerts(
  organizationId: string,
  { agencyId, db = prisma, now = new Date() }: { agencyId?: string; db?: PrismaClient; now?: Date } = {},
) {
  const today = formatEasternDateInputValue(now);
  const yesterday = addDaysToDateInputValue(today, -1);
  const startOfToday = zonedDateTimeToUtc(today, 0);
  const candidates = await db.$queryRaw<RetailReplenishmentCandidate[]>(Prisma.sql`
    WITH latest_report AS (
      SELECT MAX("reportDate") AS "reportDate"
      FROM "OhlqTenantInventoryImportStatus"
      WHERE "organizationId" = ${organizationId} AND status = 'COMPLETED'
        AND "completedAt" IS NOT NULL AND "rowCount" > 0
        AND "reportDate" BETWEEN ${yesterday}::date AND ${today}::date
    ), warehouse_stock AS (
      SELECT observation."itemCode", array_agg(DISTINCT observation."locationCode") AS locations
      FROM "CurrentDcInventoryCheck" checked
      JOIN "CurrentDcInventoryObservation" observation
        ON observation."organizationId" = checked."organizationId" AND observation.id = checked."observationId"
        AND observation."productId" = checked."productId" AND observation."locationCode" = checked."locationCode"
        AND observation."businessDate" = checked."businessDate"
      WHERE checked."organizationId" = ${organizationId} AND checked.status = 'AVAILABLE'
        AND checked.source = ${DC_INVENTORY_SOURCE} AND observation.source = ${DC_INVENTORY_SOURCE}
        AND checked."businessDate" = ${today}::date AND observation."sourceBusinessDate" = checked."businessDate"
        AND checked."checkedAt" <= ${now} AND observation."sourceObservedAt" BETWEEN ${startOfToday} AND ${now}
        AND observation.market = 'OH' AND observation."locationCode" IN ('GPT', 'GRN') AND observation."inventoryCases" >= 1
      GROUP BY observation."itemCode"
    )
    SELECT opportunity.id, upper(btrim(agency."agencyId")) AS "agencyNumber",
      agency.warehouse AS "assignedWarehouse", warehouse_stock.locations AS "stockedWarehouses"
    FROM "AgencyProductIntelligence" opportunity
    JOIN "Agency" agency ON agency.id = opportunity."agencyId"
    JOIN latest_report ON opportunity."inventorySnapshotDate" = latest_report."reportDate"
                     AND opportunity."asOfDate" = latest_report."reportDate"
    JOIN warehouse_stock ON warehouse_stock."itemCode" = opportunity."itemCode"
    JOIN "OhlqAgencyInventorySnapshot" history
      ON history."organizationId" = opportunity."organizationId" AND history."itemCode" = opportunity."itemCode"
      AND history."agencyNumber" = upper(btrim(agency."agencyId"))
      AND history."snapshotDate" BETWEEN latest_report."reportDate" - ${RETAIL_REPLENISHMENT_DAYS - 1}::int AND latest_report."reportDate"
    JOIN "OhlqTenantInventoryImportStatus" receipt
      ON receipt."organizationId" = history."organizationId" AND receipt."reportDate" = history."snapshotDate"
      AND receipt.status = 'COMPLETED' AND receipt."completedAt" IS NOT NULL AND receipt."rowCount" > 0
    WHERE opportunity."organizationId" = ${organizationId} AND opportunity.status IN ('OPEN', 'ACTIONED')
      ${agencyId ? Prisma.sql`AND opportunity."agencyId" = ${agencyId}` : Prisma.empty}
      AND (
        (opportunity."opportunityState" = 'STOCKOUT' AND history."onHand" = 0)
        OR (opportunity."opportunityState" = 'RESTOCK' AND opportunity."onHand" > 0
          AND history."onHand" >= 0 AND history."onHand" < history.minimum
          AND (history."snapshotDate" < latest_report."reportDate" OR history."onHand" > 0))
      )
    GROUP BY opportunity.id, agency.id, warehouse_stock.locations
    HAVING COUNT(*) = ${RETAIL_REPLENISHMENT_DAYS}
  `);

  const alerts = new Map<string, DcWarehouse>();
  for (const candidate of candidates) {
    const assigned = candidate.assignedWarehouse?.trim().toUpperCase();
    const warehouse = assigned === 'GPT' || assigned === 'GRN' ? assigned : warehouseForAgency(candidate.agencyNumber);
    if (warehouse !== 'UNASSIGNED' && candidate.stockedWarehouses.includes(warehouse)) {
      alerts.set(candidate.id, warehouse);
    }
  }
  return alerts;
}

/** Keep unrelated recommendations and apply qualification before sorting and pagination. */
export function retailReplenishmentWhere(eligibleIds: Iterable<string>): Prisma.AgencyProductIntelligenceWhereInput {
  return {
    OR: [
      { opportunityState: { notIn: [...replenishmentStates] } },
      { id: { in: [...eligibleIds] } },
    ],
  };
}
