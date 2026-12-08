import { Prisma, type PrismaClient } from '@prisma/client';
import { AGENCY_MARKET_SCORING_VERSION } from './agencyMarketIntelligence';
import { getAgencyMarketEligibleItemCodes } from './agencyMarketEligibility';
import { AGENCY_FOCUS_PAGE_SIZE } from './agencyFocusView';
import { assertEchoOrganization } from './echoAccess';
import { ECHO_VENDOR_ID } from './ohlqSalesData';
import { prisma } from './prisma';

type PlacementCandidateRow = {
  agencyId: string;
  agencyNumber: string;
  agencyName: string;
  city: string | null;
  itemCode: string;
  itemName: string;
  legacyPlacementId: string | null;
  targeted: boolean;
};

/** Use the existing market-fit pairs as the account/product universe. Rates and craft evidence are loaded separately for the visible page. */
export async function loadRetailPlacementCandidates({ organizationId, agencyId, search, page, db = prisma }: {
  organizationId: string;
  agencyId?: string;
  search: string;
  page: number;
  db?: PrismaClient;
}) {
  assertEchoOrganization(organizationId);
  const [portfolio, inventory] = await Promise.all([
    db.organizationProduct.findMany({
      where: { organizationId, market: 'OH', active: true, discontinued: false, status: { in: ['OWNED', 'REPRESENTED'] } },
      select: { externalItemCode: true },
    }),
    db.ohlqTenantInventoryImportStatus.findFirst({
      where: { organizationId, status: 'COMPLETED', completedAt: { not: null } },
      orderBy: { reportDate: 'desc' },
      select: { reportDate: true, rowCount: true, diagnostics: true },
    }),
  ]);
  if (!inventory) return { inventoryAsOf: null, candidates: [] };

  const [catalog, listings] = await Promise.all([
    db.ohlqBrandMasterItem.findMany({
      where: { itemCode: { in: portfolio.map((product) => product.externalItemCode) } },
      select: { itemCode: true, solItemStatusCode: true },
    }),
    db.ohlqAgencyInventorySnapshot.findMany({
      where: { organizationId, snapshotDate: inventory.reportDate },
      select: { itemCode: true, detailCodeDescription: true, status: true },
    }),
  ]);
  if (inventory.rowCount !== listings.length) return { inventoryAsOf: null, candidates: [] };

  const itemCodes = [...getAgencyMarketEligibleItemCodes({ catalog, listings, diagnostics: inventory.diagnostics })];
  if (!itemCodes.length) return { inventoryAsOf: inventory.reportDate, candidates: [] };

  const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
  const accountFilter = agencyId ? Prisma.sql`AND a.id = ${agencyId}` : Prisma.empty;
  const textFilter = search ? Prisma.sql`AND (
    f."itemName" ILIKE ${pattern} OR f."itemCode" ILIKE ${pattern}
    OR a.name ILIKE ${pattern} OR a.city ILIKE ${pattern} OR a."agencyId" ILIKE ${pattern}
  )` : Prisma.empty;
  const defaultScope = agencyId || search ? Prisma.empty : Prisma.sql`AND (
    f.confidence IN ('HIGH', 'MEDIUM')
    OR EXISTS (
      SELECT 1 FROM "OhlqAgencyInventorySnapshot" past
      WHERE past."organizationId" = ${organizationId} AND past."agencyNumber" = a."agencyId"
        AND past."itemCode" = f."itemCode" AND past."snapshotDate" < ${inventory.reportDate}::date AND past."onHand" > 0
    )
    OR EXISTS (
      SELECT 1 FROM "OhlqAnnualSalesRow" sold
      WHERE sold."agencyId" = a."agencyId" AND sold.vendor = ${ECHO_VENDOR_ID} AND sold.brand = f."itemCode"
        AND sold."reportDate" <= ${inventory.reportDate}::date
        AND (sold."retailBottlesSold" <> 0 OR sold."wholesaleBottlesSold" <> 0)
    )
  )`;

  const candidates = await db.$queryRaw<PlacementCandidateRow[]>(Prisma.sql`
    SELECT a.id AS "agencyId", a."agencyId" AS "agencyNumber", a.name AS "agencyName", a.city,
      f."itemCode", f."itemName", CASE WHEN legacy.status IN ('OPEN', 'ACTIONED') THEN legacy.id END AS "legacyPlacementId",
      COALESCE(overlay."isTargeting", false) AS targeted
    FROM "AgencyProductMarketFit" f
    JOIN "Agency" a ON a.id = f."agencyId" AND a.state = 'OH' AND a."agencyId" ~ '^[0-9]{5}$'
    LEFT JOIN "AgencyProductIntelligence" legacy ON legacy."organizationId" = f."organizationId"
      AND legacy."agencyId" = a.id AND legacy."itemCode" = f."itemCode"
      AND legacy."opportunityState" = 'PLACEMENT_OPPORTUNITY'
    LEFT JOIN "OrganizationAccountOverlay" overlay ON overlay."organizationId" = f."organizationId"
      AND overlay."accountType" = 'AGENCY' AND overlay."externalAccountId" = a.id
    WHERE f."organizationId" = ${organizationId} AND f."itemCode" IN (${Prisma.join(itemCodes)})
      AND f."scoringVersion" = ${AGENCY_MARKET_SCORING_VERSION} AND f."asOfDate" <= ${inventory.reportDate}::date
      AND (legacy.status IS NULL OR (legacy.status <> 'DISMISSED'
        AND (legacy.status <> 'SNOOZED' OR legacy."snoozedUntil" <= CURRENT_TIMESTAMP)))
      AND NOT EXISTS (
        SELECT 1 FROM "OhlqAgencyInventorySnapshot" listing
        WHERE listing."organizationId" = ${organizationId} AND listing."agencyNumber" = a."agencyId"
          AND listing."itemCode" = f."itemCode" AND listing."snapshotDate" = ${inventory.reportDate}::date
      )
      ${accountFilter} ${textFilter} ${defaultScope}
    ORDER BY a.name ASC, a."agencyId" ASC, f."itemName" ASC, f."itemCode" ASC
    LIMIT ${AGENCY_FOCUS_PAGE_SIZE + 1} OFFSET ${(page - 1) * AGENCY_FOCUS_PAGE_SIZE}
  `);
  return { inventoryAsOf: inventory.reportDate, candidates };
}
