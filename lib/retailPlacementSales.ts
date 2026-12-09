import { Prisma, type PrismaClient } from '@prisma/client';
import { unstable_cache } from 'next/cache';
import { assertEchoOrganization } from './echoAccess';
import { ECHO_VENDOR_ID, getOhlqWindowStartDate, normalizeOhlqId } from './ohlqSalesData';
import { prisma } from './prisma';

const HISTORY_DAYS = 180;
const BASELINE_DAYS = 90;

type PlacementPair = { agencyId: string; agencyNumber: string; itemCode: string };
type ReadDb = Pick<PrismaClient, '$queryRaw'>;

type CoverageDay = {
  day: string;
  inventoryRevision: string;
  echoRevision: string | null;
  statewideRevision: string | null;
};

export type RetailPlacementRate = {
  bottles: number;
  stockedDays: number;
  bottlesPer30StockedDays: number;
  stores: number;
  from: Date;
  through: Date;
};

export type RetailPlacementTrial = {
  kind: 'HISTORICAL' | 'NEW' | 'UNCERTAIN';
  lastObservedStockDate: Date | null;
  lastSaleDate: Date | null;
  sellThrough: RetailPlacementRate | null;
};

export type RetailPlacementSales = {
  byPair: Map<string, RetailPlacementTrial>;
  byItem: Map<string, RetailPlacementRate>;
  historyStartsOn: Date | null;
  salesAsOfDate: Date | null;
};

type RateRow = {
  bottles: number | null;
  stockedDays: number | null;
  stores: number | null;
  from: Date | null;
  through: Date | null;
};

type PlacementSalesRow = {
  agencyId: string;
  itemCode: string;
  lastListingDate: Date | null;
  lastObservedStockDate: Date | null;
  lastSaleDate: Date | null;
  lastSaleActivityDate: Date | null;
  historyStartsOn: Date | null;
  salesAsOfDate: Date | null;
  actualBottles: number | null;
  actualStockedDays: number | null;
  actualFrom: Date | null;
  actualThrough: Date | null;
  statewideBottles: number | null;
  statewideStockedDays: number | null;
  statewideStores: number | null;
  statewideFrom: Date | null;
  statewideThrough: Date | null;
};

export const retailPlacementPairKey = (agencyId: string, itemCode: string) => JSON.stringify([agencyId, itemCode]);

function toRate({ bottles, stockedDays, stores, from, through }: RateRow): RetailPlacementRate | null {
  if (bottles === null || !stockedDays || !stores || !from || !through) return null;
  return { bottles, stockedDays, stores, from, through, bottlesPer30StockedDays: 30 * bottles / stockedDays };
}

export function retailPlacementEchoFactsSql(date: Prisma.Sql) {
  return Prisma.sql`
    SELECT count(*) AS rows, coalesce(sum(s."retailBottlesSold"), 0) AS retail,
      coalesce(sum(s."wholesaleBottlesSold"), 0) AS wholesale,
      encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(
        to_char(s."reportDate", 'YYYY-MM-DD'), s."agencyId", s.vendor, s.brand,
        s."retailBottlesSold", s."wholesaleBottlesSold"
      ) ORDER BY s."agencyId" COLLATE "C", s.vendor COLLATE "C", s.brand COLLATE "C")::text, '[]'), 'UTF8')), 'hex') AS fingerprint
    FROM "OhlqAnnualSalesRow" s WHERE s."reportDate" = ${date} AND s.vendor = ${ECHO_VENDOR_ID}
  `;
}

export function retailPlacementCoverageSql(organizationId: string, start: string, end: string) {
  return Prisma.sql`
    WITH snapshot_days AS (
      SELECT "snapshotDate" AS date, count(*) AS rows
      FROM "OhlqAgencyInventorySnapshot"
      WHERE "organizationId" = ${organizationId} AND "snapshotDate" BETWEEN ${start}::date AND ${end}::date
      GROUP BY "snapshotDate"
    ), inventory_days AS MATERIALIZED (
      SELECT d.date, i."updatedAt"::text AS revision FROM snapshot_days d
      JOIN "OhlqTenantInventoryImportStatus" i
        ON i."organizationId" = ${organizationId} AND i."reportDate" = d.date
      WHERE i.status = 'COMPLETED' AND i."completedAt" <= CURRENT_TIMESTAMP
        AND i."parsedRows" >= i."rowCount" AND i."rowCount" = d.rows
    ), echo_receipts AS MATERIALIZED (
      SELECT c.* FROM inventory_days i JOIN "EchoBottleSalesDayCoverage" c ON c."reportDate" = i.date
    ), echo_days AS (
      SELECT c."reportDate" AS date, c."completedAt"::text || '|' || c."expectedFactsSha256" AS revision
      FROM echo_receipts c
      CROSS JOIN LATERAL (${retailPlacementEchoFactsSql(Prisma.sql`c."reportDate"`)}) f
      WHERE c.vendor = ${ECHO_VENDOR_ID} AND c."completedAt" <= CURRENT_TIMESTAMP
        AND c."sourceExportCompleted" AND c."sourceSkippedRows" = 0
        AND c."expectedRowCount" = f.rows AND c."expectedRetailBottles" = f.retail
        AND c."expectedWholesaleBottles" = f.wholesale AND c."expectedFactsSha256" = f.fingerprint
    ), fallback_receipts AS MATERIALIZED (
      SELECT d.date, r."rowCount", r."updatedAt"::text AS revision FROM inventory_days d
      JOIN "OhlqReportImportStatus" r ON r."reportDate" = d.date AND r."dataSource" = 'ANNUAL_SALES_SUMMARY'
      WHERE r.status = 'COMPLETED' AND r."completedAt" <= CURRENT_TIMESTAMP AND r."skippedRows" = 0
        AND r."parsedRows" >= r."rowCount"
        AND NOT EXISTS (SELECT 1 FROM echo_receipts c WHERE c."reportDate" = d.date)
    ), fallback_days AS (
      SELECT r.date, r.revision FROM fallback_receipts r
      WHERE r."rowCount" = (SELECT count(*) FROM "OhlqAnnualSalesRow" s WHERE s."reportDate" = r.date)
    )
    SELECT i.date::text AS day, i.revision AS "inventoryRevision", e.revision AS "echoRevision", f.revision AS "statewideRevision"
    FROM inventory_days i LEFT JOIN echo_days e USING (date) LEFT JOIN fallback_days f USING (date)
  `;
}

async function verifyCoverage(organizationId: string, start: string, end: string, db: ReadDb) {
  return db.$queryRaw<CoverageDay[]>(retailPlacementCoverageSql(organizationId, start, end));
}

// Certification is independent of the page or search. The rate query rechecks
// source receipt revisions so a new publication cannot reuse an older certificate.
const cachedCoverage = unstable_cache(
  (organizationId: string, start: string, end: string) => verifyCoverage(organizationId, start, end, prisma),
  ['retail-placement-stocked-sales-coverage'],
  { revalidate: 300 },
);

/** Rates are net consumer retail bottles on dates with complete sales and positive observed stock. */
export async function loadRetailPlacementSales({ organizationId, asOfDate, pairs, db }: {
  organizationId: string;
  asOfDate: Date;
  pairs: readonly PlacementPair[];
  db?: ReadDb;
}): Promise<RetailPlacementSales> {
  const results: RetailPlacementSales = {
    byPair: new Map(), byItem: new Map(), historyStartsOn: null, salesAsOfDate: null,
  };
  assertEchoOrganization(organizationId);
  const lookups = pairs.flatMap(({ agencyId, agencyNumber, itemCode }) => {
    const normalizedNumber = normalizeOhlqId(agencyNumber);
    return agencyId && normalizedNumber && itemCode ? [Prisma.sql`(${agencyId}, ${normalizedNumber}, ${itemCode})`] : [];
  });
  if (!lookups.length) return results;

  const end = asOfDate.toISOString().slice(0, 10);
  const start = getOhlqWindowStartDate(asOfDate, HISTORY_DAYS).toISOString().slice(0, 10);
  const coverage = db ? await verifyCoverage(organizationId, start, end, db) : await cachedCoverage(organizationId, start, end);
  const rows = await (db ?? prisma).$queryRaw<PlacementSalesRow[]>(Prisma.sql`
    WITH requested(agency_id, agency_number, item_code) AS (
      VALUES ${Prisma.join(lookups)}
    ), pairs AS MATERIALIZED (
      SELECT DISTINCT r.* FROM requested r
      JOIN "Agency" a ON a.id = r.agency_id AND a."agencyId" = r.agency_number AND a.state = 'OH'
    ), certified_days AS (
      SELECT c.day AS date, c."echoRevision", c."statewideRevision"
      FROM jsonb_to_recordset(${JSON.stringify(coverage)}::jsonb)
        AS c(day date, "inventoryRevision" text, "echoRevision" text, "statewideRevision" text)
      JOIN "OhlqTenantInventoryImportStatus" i ON i."reportDate" = c.day AND i."organizationId" = ${organizationId}
        AND i."updatedAt"::text = c."inventoryRevision"
    ), sales_days AS MATERIALIZED (
      SELECT d.date FROM certified_days d
      LEFT JOIN "EchoBottleSalesDayCoverage" c ON c."reportDate" = d.date
      LEFT JOIN "OhlqReportImportStatus" r ON r."reportDate" = d.date AND r."dataSource" = 'ANNUAL_SALES_SUMMARY'
      WHERE d."echoRevision" = c."completedAt"::text || '|' || c."expectedFactsSha256"
        OR (c."reportDate" IS NULL AND d."statewideRevision" = r."updatedAt"::text)
    ), dates AS (
      SELECT min(date) AS first_day, max(date) AS last_day FROM sales_days
    ), positive_stock AS MATERIALIZED (
      SELECT i."agencyNumber" AS agency_number, i."itemCode" AS item_code, d.date,
        coalesce(s."retailBottlesSold", 0) AS bottles
      FROM sales_days d
      JOIN "OhlqAgencyInventorySnapshot" i ON i."snapshotDate" = d.date AND i."organizationId" = ${organizationId}
      JOIN "Agency" a ON a."agencyId" = i."agencyNumber" AND a.state = 'OH'
      LEFT JOIN "OhlqAnnualSalesRow" s ON s."reportDate" = d.date AND s."agencyId" = i."agencyNumber"
        AND s.brand = i."itemCode" AND s.vendor = ${ECHO_VENDOR_ID}
      WHERE i."onHand" > 0 AND i."vendorId" = ${ECHO_VENDOR_ID}
        AND i."itemCode" IN (SELECT item_code FROM pairs)
    ), actual_rates AS (
      SELECT p.agency_id, p.item_code, sum(s.bottles)::double precision AS bottles,
        count(*)::integer AS days, min(s.date) AS first_day, max(s.date) AS last_day
      FROM pairs p JOIN positive_stock s USING (agency_number, item_code)
      GROUP BY p.agency_id, p.item_code
    ), statewide_rates AS (
      SELECT s.item_code, sum(s.bottles)::double precision AS bottles, count(*)::integer AS days,
        count(DISTINCT s.agency_number)::integer AS stores, min(s.date) AS first_day, max(s.date) AS last_day
      FROM positive_stock s CROSS JOIN dates d
      WHERE s.date >= d.last_day - ${BASELINE_DAYS - 1}::integer
      GROUP BY s.item_code
    ) SELECT p.agency_id AS "agencyId", p.item_code AS "itemCode", d.first_day AS "historyStartsOn", d.last_day AS "salesAsOfDate",
      stock."lastListingDate", stock."lastObservedStockDate", sale."lastSaleDate", sale."lastSaleActivityDate",
      actual.bottles AS "actualBottles", actual.days AS "actualStockedDays", actual.first_day AS "actualFrom", actual.last_day AS "actualThrough",
      state.bottles AS "statewideBottles", state.days AS "statewideStockedDays", state.stores AS "statewideStores",
      state.first_day AS "statewideFrom", state.last_day AS "statewideThrough"
    FROM pairs p CROSS JOIN dates d
    LEFT JOIN actual_rates actual ON actual.agency_id = p.agency_id AND actual.item_code = p.item_code
    LEFT JOIN statewide_rates state ON state.item_code = p.item_code
    LEFT JOIN LATERAL (
      SELECT max(i."snapshotDate") AS "lastListingDate",
        max(i."snapshotDate") FILTER (WHERE i."onHand" > 0 AND v.date IS NOT NULL) AS "lastObservedStockDate"
      FROM "OhlqAgencyInventorySnapshot" i
      LEFT JOIN certified_days v ON v.date = i."snapshotDate"
      WHERE i."organizationId" = ${organizationId} AND i."agencyNumber" = p.agency_number AND i."itemCode" = p.item_code
        AND i."vendorId" = ${ECHO_VENDOR_ID} AND i."snapshotDate" BETWEEN ${start}::date AND ${end}::date
    ) stock ON true
    LEFT JOIN LATERAL (
      SELECT max(s."reportDate") FILTER (WHERE s."retailBottlesSold" > 0) AS "lastSaleDate",
        max(s."reportDate") AS "lastSaleActivityDate"
      FROM "OhlqAnnualSalesRow" s
      WHERE s."agencyId" = p.agency_number AND s.vendor = ${ECHO_VENDOR_ID} AND s.brand = p.item_code
        AND s."reportDate" <= ${end}::date AND (s."retailBottlesSold" <> 0 OR s."wholesaleBottlesSold" <> 0)
    ) sale ON true
  `);

  for (const row of rows) {
    results.historyStartsOn = row.historyStartsOn;
    results.salesAsOfDate = row.salesAsOfDate;
    const statewide = toRate({
      bottles: row.statewideBottles, stockedDays: row.statewideStockedDays, stores: row.statewideStores,
      from: row.statewideFrom, through: row.statewideThrough,
    });
    if (statewide) results.byItem.set(row.itemCode, statewide);
    const sellThrough = toRate({
      bottles: row.actualBottles, stockedDays: row.actualStockedDays, stores: 1,
      from: row.actualFrom, through: row.actualThrough,
    });
    const hasHistory = row.lastListingDate !== null || row.lastSaleActivityDate !== null || sellThrough !== null;
    results.byPair.set(retailPlacementPairKey(row.agencyId, row.itemCode), {
      kind: hasHistory ? 'HISTORICAL' : statewide ? 'NEW' : 'UNCERTAIN',
      lastObservedStockDate: row.lastObservedStockDate, lastSaleDate: row.lastSaleDate, sellThrough,
    });
  }
  return results;
}
