import { Prisma, type PrismaClient } from '@prisma/client';
import { getAgencyMarketEligibleItemCodes } from './agencyMarketEligibility';
import { assertEchoOrganization } from './echoAccess';
import { formatOhlqDate, toOhlqDateOnlyUtc } from './ohlqDataStatus';
import { ECHO_VENDOR_ID, getOhlqWindowStartDate } from './ohlqSalesData';
import { prisma } from './prisma';
import { retailPlacementCoverageSql, retailPlacementEchoFactsSql, retailPlacementPairKey } from './retailPlacementSales';

export const RETAIL_PLACEMENT_SHADOW_SOURCE_WINDOW_DAYS = 180;

export type RetailPlacementShadowPairKey = {
  agencyId: string;
  itemCode: string;
};

export type RetailPlacementShadowCoverageDay = {
  date: string;
  inventoryRevision: string;
  echoRevision: string | null;
  statewideRevision: string | null;
  retailRevision: string | null;
  /** An absent pair is unlisted only when its SKU was in the certified Echo snapshot's scope. */
  inventoryItemCodes: string[];
};

export type RetailPlacementShadowSourcePair = RetailPlacementShadowPairKey & {
  agencyNumber: string;
  forecastEligible: boolean;
  /** Positive activity in retained Echo facts. Missing evidence does not establish no prior sales. */
  firstHistoricalRetailSaleDate: string | null;
  firstHistoricalWholesaleSaleDate: string | null;
};

export type RetailPlacementShadowSourceObservation = RetailPlacementShadowPairKey & {
  date: string;
  listed: true;
  onHand: number | null;
  /** Signed retail units on a jointly certified, positively stocked day, with zero for no sale. */
  netRetailBottles: number | null;
};

export type RetailPlacementShadowSources = {
  windowStart: string;
  asOfDate: string;
  inventoryAsOfDate: string | null;
  /** Includes unverified receipt/snapshot dates so a revision cannot leave a stale certified day. */
  observedInventoryDates: string[];
  coverage: RetailPlacementShadowCoverageDay[];
  forecastItemCodes: string[];
  pairs: RetailPlacementShadowSourcePair[];
  observations: RetailPlacementShadowSourceObservation[];
};

type SourceRow = {
  inventoryAsOfDate: string | null;
  inventoryDiagnostics: unknown;
  observedInventoryDates: string[];
  coverage: RetailPlacementShadowCoverageDay[];
  agencies: Array<{ agencyId: string; agencyNumber: string }>;
  catalog: Array<{ itemCode: string; solItemStatusCode: string | null }>;
  latestListings: Array<{ itemCode: string; detailCodeDescription: string | null; status: string | null }>;
  historicalSales: Array<RetailPlacementShadowPairKey & Pick<RetailPlacementShadowSourcePair,
    'firstHistoricalRetailSaleDate' | 'firstHistoricalWholesaleSaleDate'>>;
  observations: Array<[agencyId: string, itemCode: string, date: string, onHand: number | null, netRetailBottles: number | null]>;
};

/** Read one coherent snapshot. Retained pairs must come from this tenant's existing shadow records. */
export async function loadRetailPlacementShadowSources({
  organizationId,
  asOfDate,
  db = prisma,
  retainedPairs = [],
  windowDays = RETAIL_PLACEMENT_SHADOW_SOURCE_WINDOW_DAYS,
}: {
  organizationId: string;
  asOfDate: string | Date;
  db?: Pick<PrismaClient, '$queryRaw'>;
  retainedPairs?: readonly RetailPlacementShadowPairKey[];
  windowDays?: number;
}): Promise<RetailPlacementShadowSources> {
  assertEchoOrganization(organizationId);
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > RETAIL_PLACEMENT_SHADOW_SOURCE_WINDOW_DAYS) {
    throw new RangeError(`Retail placement shadow source window must be between 1 and ${RETAIL_PLACEMENT_SHADOW_SOURCE_WINDOW_DAYS} days.`);
  }
  const cutoff = typeof asOfDate === 'string' ? toOhlqDateOnlyUtc(asOfDate) : asOfDate;
  const end = formatOhlqDate(cutoff);
  if (typeof asOfDate === 'string' && asOfDate !== end) throw new Error(`Invalid OHLQ report date: ${asOfDate}`);
  const start = formatOhlqDate(getOhlqWindowStartDate(cutoff, windowDays));

  const [source] = await db.$queryRaw<SourceRow[]>(Prisma.sql`
    WITH verified AS MATERIALIZED (${retailPlacementCoverageSql(organizationId, start, end)}),
    fallback_candidates AS MATERIALIZED (
      SELECT v.day, v."statewideRevision" IS NOT NULL AS "verifiedNow", d."statewideRevision" AS "priorCertificate",
        r."updatedAt"::text AS "receiptRevision"
      FROM verified v
      JOIN "OhlqReportImportStatus" r ON r."reportDate" = v.day::date
        AND r."dataSource" = 'ANNUAL_SALES_SUMMARY' AND r.status = 'COMPLETED'
        AND r."completedAt" <= CURRENT_TIMESTAMP AND r."skippedRows" = 0
      LEFT JOIN "RetailPlacementShadowDay" d ON d."organizationId" = ${organizationId} AND d."reportDate" = r."reportDate"
      WHERE v."statewideRevision" IS NOT NULL OR (
        d."statewideRevision" IS NOT NULL AND split_part(d."statewideRevision", '|', 1) = r."updatedAt"::text
        AND NOT EXISTS (SELECT 1 FROM "EchoBottleSalesDayCoverage" e WHERE e."reportDate" = r."reportDate")
      )
    ), fallback_certificates AS MATERIALIZED (
      -- A certificate acquired before retention can still verify the permanently retained Echo slice.
      SELECT c.day, c."receiptRevision" || '|' || f.fingerprint AS revision
      FROM fallback_candidates c
      CROSS JOIN LATERAL (${retailPlacementEchoFactsSql(Prisma.sql`c.day::date`)}) f
      WHERE c."verifiedNow" OR c."priorCertificate" = c."receiptRevision" || '|' || f.fingerprint
    ), coverage AS MATERIALIZED (
      SELECT v.day, v."inventoryRevision", v."echoRevision", f.revision AS "statewideRevision"
      FROM verified v LEFT JOIN fallback_certificates f USING (day)
    ),
    observed_inventory_days AS (
      SELECT "reportDate" AS date FROM "OhlqTenantInventoryImportStatus"
      WHERE "organizationId" = ${organizationId} AND "reportDate" BETWEEN ${start}::date AND ${end}::date
      UNION
      SELECT "snapshotDate" FROM "OhlqAgencyInventorySnapshot"
      WHERE "organizationId" = ${organizationId} AND "snapshotDate" BETWEEN ${start}::date AND ${end}::date
    ), latest_inventory AS (
      SELECT c.day, r.diagnostics FROM coverage c
      JOIN "OhlqTenantInventoryImportStatus" r ON r."organizationId" = ${organizationId} AND r."reportDate" = c.day::date
      ORDER BY c.day DESC LIMIT 1
    ), agencies AS MATERIALIZED (
      SELECT id AS "agencyId", "agencyId" AS "agencyNumber" FROM "Agency"
      WHERE state = 'OH' AND "agencyId" ~ '^[0-9]{5}$'
    ), portfolio AS MATERIALIZED (
      SELECT p."externalItemCode" AS "itemCode", c."solItemStatusCode" FROM "OrganizationProduct" p
      JOIN "OhlqBrandMasterItem" c ON c."itemCode" = p."externalItemCode"
      WHERE p."organizationId" = ${organizationId} AND p.market = 'OH' AND p.active AND NOT p.discontinued
        AND p.status IN ('OWNED', 'REPRESENTED')
    ), retained AS MATERIALIZED (
      SELECT DISTINCT r."agencyId", r."itemCode" FROM jsonb_to_recordset(${JSON.stringify(retainedPairs)}::jsonb)
        AS r("agencyId" text, "itemCode" text)
      JOIN agencies a ON a."agencyId" = r."agencyId" WHERE r."itemCode" <> ''
    ), scoped_inventory AS MATERIALIZED (
      SELECT a."agencyId", i."itemCode", c.day AS date, i."onHand", i."detailCodeDescription", i.status,
        CASE WHEN i."onHand" > 0 AND (c."echoRevision" IS NOT NULL OR c."statewideRevision" IS NOT NULL)
          THEN coalesce(s."retailBottlesSold", 0) END AS "netRetailBottles"
      FROM coverage c JOIN "OhlqAgencyInventorySnapshot" i ON i."snapshotDate" = c.day::date
        AND i."organizationId" = ${organizationId} AND i."vendorId" = ${ECHO_VENDOR_ID}
      JOIN agencies a ON a."agencyNumber" = i."agencyNumber"
      LEFT JOIN "OhlqAnnualSalesRow" s ON s."reportDate" = i."snapshotDate" AND s."agencyId" = i."agencyNumber"
        AND s.vendor = ${ECHO_VENDOR_ID} AND s.brand = i."itemCode"
      WHERE i."itemCode" IN (SELECT "itemCode" FROM portfolio UNION SELECT "itemCode" FROM retained)
    ), covered_items AS (
      SELECT date, array_agg(DISTINCT "itemCode" ORDER BY "itemCode") AS item_codes FROM scoped_inventory GROUP BY date
    ), observation_coverage AS (
      SELECT c.day AS date, c."inventoryRevision", c."echoRevision", c."statewideRevision",
        coalesce(c."echoRevision", c."statewideRevision") AS "retailRevision",
        coalesce(i.item_codes, ARRAY[]::text[]) AS "inventoryItemCodes"
      FROM coverage c LEFT JOIN covered_items i ON i.date = c.day
    ), latest_listings AS (
      SELECT DISTINCT i."itemCode", i."detailCodeDescription", i.status FROM scoped_inventory i
      JOIN latest_inventory l ON l.day = i.date
    ), sales_history AS (
      SELECT a."agencyId", s.brand AS "itemCode",
        min(s."reportDate") FILTER (WHERE s."retailBottlesSold" > 0)::text AS "firstHistoricalRetailSaleDate",
        min(s."reportDate") FILTER (WHERE s."wholesaleBottlesSold" > 0)::text AS "firstHistoricalWholesaleSaleDate"
      FROM "OhlqAnnualSalesRow" s JOIN agencies a ON a."agencyNumber" = s."agencyId"
      WHERE s.vendor = ${ECHO_VENDOR_ID} AND s."reportDate" <= ${end}::date
        AND (s."retailBottlesSold" > 0 OR s."wholesaleBottlesSold" > 0)
        AND (s.brand IN (SELECT "itemCode" FROM portfolio)
          OR EXISTS (SELECT 1 FROM retained r WHERE r."agencyId" = a."agencyId" AND r."itemCode" = s.brand))
      GROUP BY a."agencyId", s.brand
    ) SELECT
      (SELECT day FROM latest_inventory) AS "inventoryAsOfDate",
      (SELECT diagnostics FROM latest_inventory) AS "inventoryDiagnostics",
      (SELECT coalesce(jsonb_agg(d.date::text ORDER BY d.date), '[]'::jsonb) FROM observed_inventory_days d) AS "observedInventoryDates",
      (SELECT coalesce(jsonb_agg(c ORDER BY c.date), '[]'::jsonb) FROM observation_coverage c) AS coverage,
      (SELECT coalesce(jsonb_agg(a ORDER BY a."agencyId"), '[]'::jsonb) FROM agencies a) AS agencies,
      (SELECT coalesce(jsonb_agg(p ORDER BY p."itemCode"), '[]'::jsonb) FROM portfolio p) AS catalog,
      (SELECT coalesce(jsonb_agg(l), '[]'::jsonb) FROM latest_listings l) AS "latestListings",
      (SELECT coalesce(jsonb_agg(h), '[]'::jsonb) FROM sales_history h) AS "historicalSales",
      (SELECT coalesce(jsonb_agg(jsonb_build_array(i."agencyId", i."itemCode", i.date, i."onHand", i."netRetailBottles")
        ORDER BY i.date, i."agencyId", i."itemCode"), '[]'::jsonb) FROM scoped_inventory i) AS observations
  `);
  if (!source) throw new Error('Retail placement shadow source read did not return a snapshot.');

  const forecastItemCodes = [...getAgencyMarketEligibleItemCodes({
    catalog: source.catalog,
    listings: source.latestListings,
    diagnostics: source.inventoryDiagnostics,
  })].sort();
  const agenciesById = new Map(source.agencies.map((agency) => [agency.agencyId, agency]));
  const historyByPair = new Map(source.historicalSales.map((sale) => [retailPlacementPairKey(sale.agencyId, sale.itemCode), sale]));
  const pairsByKey = new Map<string, RetailPlacementShadowSourcePair>();
  const addPair = (agency: SourceRow['agencies'][number], itemCode: string, forecastEligible: boolean) => {
    const key = retailPlacementPairKey(agency.agencyId, itemCode);
    const history = historyByPair.get(key);
    pairsByKey.set(key, {
      ...agency,
      itemCode,
      forecastEligible,
      firstHistoricalRetailSaleDate: history?.firstHistoricalRetailSaleDate ?? null,
      firstHistoricalWholesaleSaleDate: history?.firstHistoricalWholesaleSaleDate ?? null,
    });
  };
  for (const agency of source.agencies) {
    for (const itemCode of forecastItemCodes) addPair(agency, itemCode, true);
  }
  for (const pair of retainedPairs) {
    const agency = agenciesById.get(pair.agencyId);
    if (agency && pair.itemCode && !pairsByKey.has(retailPlacementPairKey(agency.agencyId, pair.itemCode))) {
      addPair(agency, pair.itemCode, false);
    }
  }
  const observations: RetailPlacementShadowSourceObservation[] = [];
  for (const [agencyId, itemCode, date, onHand, netRetailBottles] of source.observations) {
    const agency = agenciesById.get(agencyId);
    if (!agency) continue;
    const key = retailPlacementPairKey(agencyId, itemCode);
    // A listing observed before a product became ineligible is still placement history.
    if (!pairsByKey.has(key)) addPair(agency, itemCode, false);
    observations.push({ agencyId, itemCode, date, listed: true, onHand, netRetailBottles });
  }

  return {
    windowStart: start,
    asOfDate: end,
    inventoryAsOfDate: source.inventoryAsOfDate,
    observedInventoryDates: source.observedInventoryDates,
    coverage: source.coverage,
    forecastItemCodes,
    pairs: [...pairsByKey.values()],
    observations,
  };
}
