import { Prisma, type PrismaClient } from '@prisma/client';
import { assertEchoOrganization } from './echoAccess';
import { formatOhlqDate } from './ohlqDataStatus';
import { ECHO_VENDOR_ID, getOhlqWindowStartDate } from './ohlqSalesData';
import { retailPlacementCoverageSql } from './retailPlacementSales';

const HISTORY_DAYS = 90;

type AgencyItemPair = {
  agencyNumber: string;
  itemCode: string;
};

export type AgencyDeadInventoryEvidence = {
  verifiedInStockDays: number;
  lastObservedSaleDate: Date | null;
  lastStockoutDate: Date | null;
  firstObservedStockAfterStockout: Date | null;
};

type EvidenceRow = AgencyItemPair & AgencyDeadInventoryEvidence;

export async function loadAgencyDeadInventoryEvidence({
  db,
  inventoryReportDate,
  organizationId,
  pairs,
  salesReportDate,
}: {
  db: Pick<PrismaClient, '$queryRaw'>;
  inventoryReportDate: Date;
  organizationId: string;
  pairs: readonly AgencyItemPair[];
  salesReportDate: Date;
}): Promise<Map<string, AgencyDeadInventoryEvidence>> {
  assertEchoOrganization(organizationId);
  if (pairs.length === 0) return new Map();

  const salesThrough = formatOhlqDate(salesReportDate);
  const salesFrom = formatOhlqDate(getOhlqWindowStartDate(salesReportDate, HISTORY_DAYS));
  const inventoryThrough = formatOhlqDate(inventoryReportDate);
  // The current inventory can be one day ahead of sales. Bound the inventory
  // read even when the two sources have fallen farther out of sync.
  const inventoryLookbackStart = formatOhlqDate(getOhlqWindowStartDate(inventoryReportDate, HISTORY_DAYS + 1));
  const inventoryFrom = inventoryLookbackStart > salesFrom ? inventoryLookbackStart : salesFrom;

  const rows = await db.$queryRaw<EvidenceRow[]>(Prisma.sql`
    WITH pairs AS MATERIALIZED (
      SELECT DISTINCT p."agencyNumber", p."itemCode"
      FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS p("agencyNumber" text, "itemCode" text)
    ), coverage AS MATERIALIZED (
      ${retailPlacementCoverageSql(organizationId, inventoryFrom, inventoryThrough)}
    ), observed_stock AS MATERIALIZED (
      SELECT p."agencyNumber", p."itemCode", i."snapshotDate" AS day, i."onHand",
        (c."echoRevision" IS NOT NULL OR c."statewideRevision" IS NOT NULL) AS sales_verified
      FROM pairs p
      JOIN "OhlqAgencyInventorySnapshot" i ON i."organizationId" = ${organizationId}
        AND i."vendorId" = ${ECHO_VENDOR_ID} AND i."agencyNumber" = p."agencyNumber" AND i."itemCode" = p."itemCode"
        AND i."snapshotDate" BETWEEN ${inventoryFrom}::date AND ${inventoryThrough}::date
      JOIN coverage c ON c.day::date = i."snapshotDate"
      WHERE i."onHand" >= 0
    ), stockouts AS (
      SELECT "agencyNumber", "itemCode", max(day) AS day
      FROM observed_stock
      WHERE "onHand" = 0
      GROUP BY "agencyNumber", "itemCode"
    )
    SELECT p."agencyNumber", p."itemCode", sale.day AS "lastObservedSaleDate", zero.day AS "lastStockoutDate",
      min(s.day) FILTER (WHERE s."onHand" > 0 AND s.day > zero.day) AS "firstObservedStockAfterStockout",
      count(*) FILTER (
        WHERE s."onHand" > 0 AND s.sales_verified AND s.day <= ${salesThrough}::date
          AND (zero.day IS NULL OR s.day > zero.day)
          AND (sale.day IS NULL OR s.day > sale.day)
      )::integer AS "verifiedInStockDays"
    FROM pairs p
    LEFT JOIN LATERAL (
      SELECT max(f."reportDate") AS day
      FROM "OhlqAnnualSalesRow" f
      WHERE f."agencyId" = p."agencyNumber" AND f.vendor = ${ECHO_VENDOR_ID} AND f.brand = p."itemCode"
        AND f."reportDate" BETWEEN ${salesFrom}::date AND ${salesThrough}::date
        AND (f."retailBottlesSold" > 0 OR f."wholesaleBottlesSold" > 0)
    ) sale ON true
    LEFT JOIN stockouts zero USING ("agencyNumber", "itemCode")
    LEFT JOIN observed_stock s USING ("agencyNumber", "itemCode")
    GROUP BY p."agencyNumber", p."itemCode", sale.day, zero.day
  `);

  return new Map(rows.map(({ agencyNumber, itemCode, ...evidence }) => [`${agencyNumber}|${itemCode}`, evidence]));
}
