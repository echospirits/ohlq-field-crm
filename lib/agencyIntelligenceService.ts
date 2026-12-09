import { retryDatabaseRead } from './databaseReadRetry';
import { assertEchoOrganization } from './echoAccess';
import { loadAgencyDeadInventoryEvidence } from './agencyDeadInventoryEvidence';
import {
  AgencyProductOpportunityState,
  OhlqReportDataSource,
  OhlqReportRunStatus,
  OpportunityStatus,
  Prisma,
  type PrismaClient,
} from '@prisma/client';
import {
  analyzeAgencyProduct,
  analyzeWholesaleInfluence,
  assessAgencyStockAvailability,
  calculatePeerComparison,
  getMeaningfulAgencyChange,
  isActionableAgencyOpportunity,
  isDeadInventoryCandidate,
  type AgencyProductAnalysis,
  type AgencyProductSignals,
  type IntelligenceBand,
  type WholesaleInfluenceAnalysis,
} from './agencyIntelligence';
import { AGENCY_INTELLIGENCE_RULES_VERSION, AGENCY_INTELLIGENCE_SCORING_VERSION } from './agencyIntelligenceConfig';
import { getTenantAgencyInventoryWhere } from './ohlqAgencyInventory';
import { getTenantSalesWhere, getTenantWholesaleSalesWhere } from './ohlqSalesData';
import { getOhlqLicenseeMatchKeys, normalizeOhlqId } from './ohlqWholesaleMatching';
import { prisma } from './prisma';
import { getOrganizationTenantConfig, type TenantConfig } from './tenantConfig';

const DAY = 86_400_000;
const INPUT_SOURCES = [
  OhlqReportDataSource.ANNUAL_SALES_SUMMARY,
  OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE,
  OhlqReportDataSource.AGENCY_INVENTORY_REPORT,
] as const;

type InputStatus = { dataSource: OhlqReportDataSource; status: OhlqReportRunStatus };

type RefreshOptions = {
  db?: PrismaClient;
  /** Recalculate one or more target agencies while still using all agencies as peer baselines. */
  targetedAgencyIds?: string[];
  inventoryReportDate: Date;
  organizationId: string;
  salesReportDate: Date;
  tenantConfig?: TenantConfig;
};

type MutableSales = {
  lastSaleDate: Date | null;
  retailSales7: number;
  retailSales30: number;
  wholesaleSales30: number;
};

type ProductResult = {
  analysis: AgencyProductAnalysis;
  signals: AgencyProductSignals;
  inventory: {
    coverageGroup: string | null;
    snapshotDate: Date | null;
  };
  lastSaleDate: Date | null;
};

export function agencyIntelligenceInputsComplete(statuses: InputStatus[]) {
  return INPUT_SOURCES.every((source) =>
    statuses.some((status) => status.dataSource === source && status.status === OhlqReportRunStatus.COMPLETED),
  );
}

export const buildAgencyIntelligenceEventKey = ({
  agencyId,
  asOfDate,
  eventType,
  itemCode,
}: {
  agencyId: string;
  asOfDate: Date;
  eventType: string;
  itemCode: string;
}) => `${agencyId}:${itemCode}:${eventType}:${asOfDate.toISOString().slice(0, 10)}`;

export function getNextAgencyOpportunityStatus({
  actionable,
  asOfDate,
  changed,
  previous,
}: {
  actionable: boolean;
  asOfDate: Date;
  changed: boolean;
  previous?: { status: OpportunityStatus; snoozedUntil: Date | null } | null;
}) {
  if (!actionable) return OpportunityStatus.RESOLVED;
  if (!previous || changed) return OpportunityStatus.OPEN;
  if (previous.status === OpportunityStatus.SNOOZED && previous.snoozedUntil && previous.snoozedUntil > asOfDate) {
    return OpportunityStatus.SNOOZED;
  }
  if (previous.status === OpportunityStatus.DISMISSED) return OpportunityStatus.DISMISSED;
  if (previous.status === OpportunityStatus.ACTIONED) return OpportunityStatus.ACTIONED;
  return OpportunityStatus.OPEN;
}

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY);
const daysBetween = (later: Date, earlier: Date | null) =>
  earlier ? Math.max(0, Math.floor((later.getTime() - earlier.getTime()) / DAY)) : null;
const key = (agencyNumber: string, itemCode: string) => `${agencyNumber}|${itemCode}`;
const asJson = (value: unknown) => value as Prisma.InputJsonValue;

export function aggregateAgencyProductSales(
  rows: Array<{
    agencyId: string;
    brand: string;
    reportDate: Date;
    retailBottlesSold: number;
    wholesaleBottlesSold: number;
  }>,
  sales7Start: Date,
) {
  const salesByKey = new Map<string, MutableSales>();
  rows.forEach((row) => {
    const agencyNumber = normalizeOhlqId(row.agencyId);
    if (!agencyNumber) return;
    const salesKey = key(agencyNumber, row.brand);
    const value = salesByKey.get(salesKey) ?? {
      lastSaleDate: null,
      retailSales7: 0,
      retailSales30: 0,
      wholesaleSales30: 0,
    };
    // Store velocity includes bottles sold at the retail counter and bottles
    // purchased by wholesale licensees through the Agency.
    const agencyBottlesSold = row.retailBottlesSold + row.wholesaleBottlesSold;
    value.retailSales30 += agencyBottlesSold;
    value.wholesaleSales30 += row.wholesaleBottlesSold;
    if (row.reportDate >= sales7Start) value.retailSales7 += agencyBottlesSold;
    if (agencyBottlesSold > 0 && (!value.lastSaleDate || row.reportDate > value.lastSaleDate)) {
      value.lastSaleDate = row.reportDate;
    }
    salesByKey.set(salesKey, value);
  });
  return salesByKey;
}

const retailBandForProducts = (products: ProductResult[]): IntelligenceBand => {
  if (products.length === 0) return 'INSUFFICIENT_DATA';
  const actionable = products.filter((product) => isActionableAgencyOpportunity(product.analysis.opportunityState));
  if (actionable.some((product) => product.analysis.priorityBand === 'HIGH') || actionable.length >= 2) return 'HIGH';
  if (actionable.length > 0 || products.some((product) => product.signals.retailSales30 > 0)) return 'MEDIUM';
  return 'LOW';
};

const actionLabel: Record<AgencyProductAnalysis['recommendedAction'], string> = {
  INVESTIGATE: 'Investigate',
  MAINTAIN: 'Maintain',
  MONITOR: 'Monitor',
  NO_ACTION: 'No action',
  PURSUE_PLACEMENT: 'Seek placement',
  REDUCE_PRIORITY: 'Reduce priority',
  RESTOCK: 'Restock',
  SCHEDULE_TASTING: 'Schedule tasting',
};

const recommendedFocusForAgency = (products: ProductResult[], wholesale: WholesaleInfluenceAnalysis) => {
  const focus = products
    .filter((product) => isActionableAgencyOpportunity(product.analysis.opportunityState))
    .sort((left, right) => right.analysis.priorityScore - left.analysis.priorityScore)
    .slice(0, 4)
    .map((product) => `${actionLabel[product.analysis.recommendedAction]} ${product.signals.itemName}`);
  if (wholesale.lapsedWholesaleCount > 0) focus.push(`Follow up with ${wholesale.lapsedWholesaleCount} lapsed restaurant buyer${wholesale.lapsedWholesaleCount === 1 ? '' : 's'}`);
  else if (wholesale.openWholesaleOpportunityCount > 0) focus.push(`Advance ${wholesale.openWholesaleOpportunityCount} linked restaurant opportunit${wholesale.openWholesaleOpportunityCount === 1 ? 'y' : 'ies'}`);
  return focus.slice(0, 5);
};

export async function assertAgencyIntelligenceInputsComplete({
  db,
  inventoryReportDate,
  organizationId,
  salesReportDate,
}: { db: PrismaClient; inventoryReportDate: Date; organizationId: string; salesReportDate: Date }) {
  const [statuses, inventoryStatus] = await retryDatabaseRead(() => Promise.all([db.ohlqReportImportStatus.findMany({
    where: {
      dataSource: { in: [OhlqReportDataSource.ANNUAL_SALES_SUMMARY, OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE] },
      reportDate: salesReportDate,
    },
    select: { dataSource: true, status: true },
  }), db.ohlqTenantInventoryImportStatus.findUnique({ where: { organizationId_reportDate: { organizationId, reportDate: inventoryReportDate } }, select: { status: true } })]));
  const complete = statuses.length === 2 && statuses.every((row) => row.status === OhlqReportRunStatus.COMPLETED) && inventoryStatus?.status === OhlqReportRunStatus.COMPLETED;
  if (!complete) {
    throw new Error('Retail intelligence skipped because all required OHLQ inputs have not completed successfully.');
  }
}

export async function refreshAgencyIntelligence({
  db = prisma,
  inventoryReportDate,
  organizationId,
  salesReportDate,
  targetedAgencyIds,
  tenantConfig: configuredTenant,
}: RefreshOptions) {
  assertEchoOrganization(organizationId);
  await assertAgencyIntelligenceInputsComplete({ db, inventoryReportDate, organizationId, salesReportDate });
  const tenantConfig = configuredTenant ?? await getOrganizationTenantConfig(organizationId, db);
  const salesStart = addDays(salesReportDate, -29);
  const sales7Start = addDays(salesReportDate, -6);
  const placementHistoryStart = addDays(inventoryReportDate, -179);

  const [agencies, inventory, salesRows, placementHistory, visits, wholesaleAccounts, wholesaleSalesRows, previousProducts] =
    await Promise.all([
      db.agency.findMany({
        select: { id: true, agencyId: true, name: true, county: true, d8Permit: true },
      }),
      db.ohlqAgencyInventoryCurrent.findMany({
        where: getTenantAgencyInventoryWhere(tenantConfig, organizationId),
        select: {
          agencyNumber: true,
          itemCode: true,
          itemName: true,
          onHand: true,
          minimum: true,
          status: true,
          coverageGroup: true,
          district: true,
          snapshotDate: true,
        },
      }),
      db.ohlqAnnualSalesRow.findMany({
        where: {
          ...getTenantSalesWhere(tenantConfig),
          reportDate: { gte: salesStart, lte: salesReportDate },
        },
        select: {
          agencyId: true,
          brand: true,
          reportDate: true,
          retailBottlesSold: true,
          wholesaleBottlesSold: true,
        },
      }),
      db.ohlqAgencyInventorySnapshot.findMany({
        where: {
          ...getTenantAgencyInventoryWhere(tenantConfig, organizationId),
          snapshotDate: { gte: placementHistoryStart, lt: inventoryReportDate },
        },
        distinct: ['agencyNumber', 'itemCode'],
        select: { agencyNumber: true, itemCode: true },
      }),
      db.loggedVisit.findMany({
        where: { organizationId, locationType: 'agency', agencyId: { not: null }, visitAt: { lte: inventoryReportDate } },
        orderBy: { visitAt: 'desc' },
        distinct: ['agencyId'],
        select: { agencyId: true, visitAt: true },
      }),
      db.wholesaleAccount.findMany({
        where: { agencyId: { not: null }, mergedIntoId: null },
        select: {
          id: true,
          agencyId: true,
          isActive: true,
          licenseeId: true,
          licenseeIds: { select: { licenseeId: true } },
          ohlqLastEchoPurchaseDate: true,
          opportunities: {
            where: { organizationId, status: { in: [OpportunityStatus.OPEN, OpportunityStatus.ACTIONED] } },
            select: { id: true },
          },
        },
      }),
      db.ohlqAnnualSalesByWholesaleRow.findMany({
        where: {
          ...getTenantWholesaleSalesWhere(tenantConfig),
          reportDate: { gte: salesStart, lte: salesReportDate },
        },
        select: { permitNumber: true, wholesaleBottlesSold: true },
      }),
      db.agencyProductIntelligence.findMany({
        where: { organizationId },
        select: {
          id: true,
          agencyId: true,
          itemCode: true,
          inventoryState: true,
          opportunityState: true,
          status: true,
          inventoryStatus: true,
          onHand: true,
          snoozedUntil: true,
          detectedAt: true,
          stateChangedAt: true,
        },
      }),
    ]);

  const normalizedAgencies = agencies.flatMap((agency) => {
    const agencyNumber = normalizeOhlqId(agency.agencyId);
    return agencyNumber ? [{ ...agency, agencyNumber }] : [];
  });
  const agenciesToRefresh = targetedAgencyIds
    ? normalizedAgencies.filter((agency) => targetedAgencyIds.includes(agency.id))
    : normalizedAgencies;
  const inventoryByKey = new Map(inventory.flatMap((row) => {
    const agencyNumber = normalizeOhlqId(row.agencyNumber);
    return agencyNumber ? [[key(agencyNumber, row.itemCode), row] as const] : [];
  }));
  const itemNames = new Map<string, string>();
  inventory.forEach((row) => itemNames.set(row.itemCode, row.itemName));
  const salesByKey = aggregateAgencyProductSales(salesRows, sales7Start);
  const refreshedAgencyNumbers = new Set(agenciesToRefresh.map((agency) => agency.agencyNumber));
  const deadInventoryPairs = [...inventoryByKey].flatMap(([inventoryKey, row]) => {
    const agencyNumber = normalizeOhlqId(row.agencyNumber);
    if (!agencyNumber || !refreshedAgencyNumbers.has(agencyNumber) ||
        row.snapshotDate.getTime() !== inventoryReportDate.getTime() ||
        !isDeadInventoryCandidate({
          currentPlacement: true,
          onHand: row.onHand,
          minimum: row.minimum,
          inventoryStatus: row.status,
          retailSales30: salesByKey.get(inventoryKey)?.retailSales30 ?? 0,
        })) return [];
    return [{ agencyNumber, itemCode: row.itemCode }];
  });
  const deadInventoryEvidence = await retryDatabaseRead(() => loadAgencyDeadInventoryEvidence({
    db, organizationId, inventoryReportDate, salesReportDate, pairs: deadInventoryPairs,
  }));
  const observedItemCodes = new Set([
    ...inventory.map((row) => row.itemCode),
    ...salesRows.map((row) => row.brand),
    ...placementHistory.map((row) => row.itemCode),
  ]);
  const masters = observedItemCodes.size
    ? await db.ohlqBrandMasterItem.findMany({
        where: { itemCode: { in: [...observedItemCodes] } },
        select: { itemCode: true, name: true },
      })
    : [];
  masters.forEach((item) => itemNames.set(item.itemCode, item.name));
  const itemCodes = [...observedItemCodes].sort();
  const previousPlacement = new Set(placementHistory.flatMap((row) => {
    const agencyNumber = normalizeOhlqId(row.agencyNumber);
    return agencyNumber ? [key(agencyNumber, row.itemCode)] : [];
  }));
  const latestVisitByAgencyId = new Map(visits.map((visit) => [visit.agencyId!, visit.visitAt]));
  const previousByKey = new Map(previousProducts.map((row) => [key(row.agencyId, row.itemCode), row]));

  const districtByAgency = new Map<string, string>();
  inventory.forEach((row) => {
    const agencyNumber = normalizeOhlqId(row.agencyNumber);
    if (!agencyNumber) return;
    if (row.district && !districtByAgency.has(agencyNumber)) districtByAgency.set(agencyNumber, row.district.trim());
  });
  const groupByAgency = new Map(
    normalizedAgencies.map((agency) => [agency.agencyNumber, districtByAgency.get(agency.agencyNumber) || agency.county || 'STATEWIDE']),
  );
  const agenciesByGroup = new Map<string, typeof normalizedAgencies>();
  normalizedAgencies.forEach((agency) => {
    const group = groupByAgency.get(agency.agencyNumber)!;
    agenciesByGroup.set(group, [...(agenciesByGroup.get(group) ?? []), agency]);
  });

  const wholesaleByAgencyNumber = new Map<string, typeof wholesaleAccounts>();
  wholesaleAccounts.forEach((account) => {
    const agencyNumber = normalizeOhlqId(account.agencyId);
    if (!agencyNumber) return;
    wholesaleByAgencyNumber.set(agencyNumber, [...(wholesaleByAgencyNumber.get(agencyNumber) ?? []), account]);
  });
  const wholesaleAccountByPermitKey = new Map<string, string>();
  wholesaleAccounts.forEach((account) => {
    [account.licenseeId, ...account.licenseeIds.map((value) => value.licenseeId)].forEach((licenseeId) => {
      getOhlqLicenseeMatchKeys(licenseeId).forEach((matchKey) => wholesaleAccountByPermitKey.set(matchKey, account.id));
    });
  });
  const bottlesByWholesaleAccount = new Map<string, number>();
  wholesaleSalesRows.forEach((row) => {
    const accountId = getOhlqLicenseeMatchKeys(row.permitNumber)
      .map((matchKey) => wholesaleAccountByPermitKey.get(matchKey))
      .find(Boolean);
    if (!accountId) return;
    bottlesByWholesaleAccount.set(accountId, (bottlesByWholesaleAccount.get(accountId) ?? 0) + row.wholesaleBottlesSold);
  });

  const peerTotals = new Map<string, { carry: number; inventory: number; sales30: number }>();
  agenciesByGroup.forEach((peerAgencies, group) => {
    itemCodes.forEach((itemCode) => {
      const total = { carry: 0, inventory: 0, sales30: 0 };
      peerAgencies.forEach((agency) => {
        const row = inventoryByKey.get(key(agency.agencyNumber, itemCode));
        if (row) total.carry += 1;
        total.inventory += row?.onHand ?? 0;
        total.sales30 += salesByKey.get(key(agency.agencyNumber, itemCode))?.retailSales30 ?? 0;
      });
      peerTotals.set(key(group, itemCode), total);
    });
  });

  let eventsCreated = 0;
  let productsProcessed = 0;
  let summariesProcessed = 0;
  const now = new Date();

  const persistenceConcurrency = 8;
  for (let offset = 0; offset < agenciesToRefresh.length; offset += persistenceConcurrency) {
    await Promise.all(agenciesToRefresh.slice(offset, offset + persistenceConcurrency).map(async (agency) => {
    const linkedWholesale = wholesaleByAgencyNumber.get(agency.agencyNumber) ?? [];
    const wholesale = analyzeWholesaleInfluence({
      linkedWholesaleCount: linkedWholesale.length,
      activeWholesaleCount: linkedWholesale.filter((account) => account.isActive).length,
      echoBuyerCount: linkedWholesale.filter((account) => (bottlesByWholesaleAccount.get(account.id) ?? 0) > 0).length,
      echoBottles30: linkedWholesale.reduce((total, account) => total + (bottlesByWholesaleAccount.get(account.id) ?? 0), 0),
      lapsedWholesaleCount: linkedWholesale.filter((account) =>
        account.ohlqLastEchoPurchaseDate && account.ohlqLastEchoPurchaseDate < salesStart,
      ).length,
      openWholesaleOpportunityCount: linkedWholesale.reduce((total, account) => total + account.opportunities.length, 0),
    });
    const group = groupByAgency.get(agency.agencyNumber)!;
    const groupAgencies = agenciesByGroup.get(group) ?? [];
    const productResults: ProductResult[] = [];

    for (const itemCode of itemCodes) {
      const productKey = key(agency.agencyNumber, itemCode);
      const inventoryRow = inventoryByKey.get(productKey);
      const sales = salesByKey.get(productKey) ?? {
        lastSaleDate: null,
        retailSales7: 0,
        retailSales30: 0,
        wholesaleSales30: 0,
      };
      const totals = peerTotals.get(key(group, itemCode)) ?? { carry: 0, inventory: 0, sales30: 0 };
      const ownCarry = inventoryRow ? 1 : 0;
      const ownInventory = inventoryRow?.onHand ?? 0;
      const ownSales = sales.retailSales30;
      const peer = calculatePeerComparison({
        currentCarries: Boolean(ownCarry),
        currentInventory: ownInventory,
        currentSales30: ownSales,
        groupAgencyCount: groupAgencies.length,
        groupCarryCount: totals.carry,
        groupInventory: totals.inventory,
        groupSales30: totals.sales30,
      });
      const availabilityEvidence = deadInventoryEvidence.get(productKey);
      const lastSaleDate = availabilityEvidence?.lastObservedSaleDate ?? sales.lastSaleDate;
      const signals: AgencyProductSignals = {
        itemCode,
        itemName: itemNames.get(itemCode) ?? inventoryRow?.itemName ?? 'Name pending',
        onHand: inventoryRow?.onHand ?? null,
        minimum: inventoryRow?.minimum ?? null,
        inventoryStatus: inventoryRow?.status ?? null,
        currentPlacement: Boolean(inventoryRow),
        previousPlacement: previousPlacement.has(productKey),
        retailSales7: sales.retailSales7,
        retailSales30: sales.retailSales30,
        historicalRetailSales: sales.retailSales30,
        daysSinceLastSale: daysBetween(salesReportDate, lastSaleDate),
        stockAvailability: null,
        peerAgencyCount: peer.peerAgencyCount,
        peerCarryPercent: peer.peerCarryPercent,
        peerAverageSales30: peer.peerAverageSales30,
        peerAverageInventory: peer.peerAverageInventory,
        d8Eligible: agency.d8Permit,
        daysSinceLastVisit: daysBetween(inventoryReportDate, latestVisitByAgencyId.get(agency.id) ?? null),
        wholesaleInfluenceBand: wholesale.band,
      };
      if (isDeadInventoryCandidate(signals)) {
        signals.stockAvailability = assessAgencyStockAvailability(availabilityEvidence, salesReportDate);
      }
      productResults.push({
        analysis: analyzeAgencyProduct(signals),
        signals,
        inventory: { coverageGroup: inventoryRow?.coverageGroup ?? null, snapshotDate: inventoryRow?.snapshotDate ?? null },
        lastSaleDate,
      });
    }

    for (const product of productResults) {
      const previous = previousByKey.get(key(agency.id, product.signals.itemCode));
      const actionable = isActionableAgencyOpportunity(product.analysis.opportunityState);
      const stateEventType = previous || actionable ? getMeaningfulAgencyChange(previous ?? null, product.analysis) : null;
      const eventType = stateEventType ?? (
        previous && previous.inventoryStatus !== product.signals.inventoryStatus ? 'INVENTORY_STATUS_CHANGED' : null
      );
      const status = getNextAgencyOpportunityStatus({
        actionable,
        asOfDate: inventoryReportDate,
        changed: Boolean(eventType && eventType !== 'DETECTED'),
        previous,
      });
      const changed = Boolean(eventType && eventType !== 'DETECTED');
      const { stockAvailability, ...signals } = product.signals;
      const snapshot = {
        agencyNumber: agency.agencyNumber,
        analysis: product.analysis,
        signals,
        stockAvailability,
        wholesaleInfluence: wholesale,
      };
      const persisted = await db.agencyProductIntelligence.upsert({
        where: { organizationId_agencyId_itemCode: { organizationId, agencyId: agency.id, itemCode: product.signals.itemCode } },
        create: {
          organizationId,
          agencyId: agency.id,
          itemCode: product.signals.itemCode,
          itemName: product.signals.itemName,
          asOfDate: inventoryReportDate,
          inventorySnapshotDate: product.inventory.snapshotDate,
          onHand: product.signals.onHand,
          minimum: product.signals.minimum,
          inventoryStatus: product.signals.inventoryStatus,
          coverageGroup: product.inventory.coverageGroup,
          retailSales7: product.signals.retailSales7,
          retailSales30: product.signals.retailSales30,
          historicalRetailSales: product.signals.historicalRetailSales,
          lastSaleDate: product.lastSaleDate,
          daysSinceLastSale: product.signals.daysSinceLastSale,
          estimatedMonthlyVelocity: product.analysis.estimatedMonthlyVelocity,
          daysOfSupply: product.analysis.daysOfSupply,
          peerGroupKey: group,
          peerAgencyCount: product.signals.peerAgencyCount,
          peerCarryPercent: product.signals.peerCarryPercent,
          peerAverageSales30: product.signals.peerAverageSales30,
          peerAverageInventory: product.signals.peerAverageInventory,
          fitScore: product.analysis.fitScore,
          fitBand: product.analysis.fitBand,
          inventoryState: product.analysis.inventoryState,
          opportunityState: product.analysis.opportunityState,
          recommendedAction: product.analysis.recommendedAction,
          priorityScore: product.analysis.priorityScore,
          priorityBand: product.analysis.priorityBand,
          tastingEligible: product.signals.d8Eligible,
          tastingOpportunity: product.analysis.tastingOpportunity,
          reasons: asJson(product.analysis.reasons),
          signalSnapshot: asJson(snapshot),
          rulesVersion: product.analysis.rulesVersion,
          scoringVersion: product.analysis.scoringVersion,
          status,
          detectedAt: now,
          lastDetectedAt: now,
          stateChangedAt: now,
          resolvedAt: actionable ? null : now,
        },
        update: {
          itemName: product.signals.itemName,
          asOfDate: inventoryReportDate,
          inventorySnapshotDate: product.inventory.snapshotDate,
          onHand: product.signals.onHand,
          minimum: product.signals.minimum,
          inventoryStatus: product.signals.inventoryStatus,
          coverageGroup: product.inventory.coverageGroup,
          retailSales7: product.signals.retailSales7,
          retailSales30: product.signals.retailSales30,
          historicalRetailSales: product.signals.historicalRetailSales,
          lastSaleDate: product.lastSaleDate,
          daysSinceLastSale: product.signals.daysSinceLastSale,
          estimatedMonthlyVelocity: product.analysis.estimatedMonthlyVelocity,
          daysOfSupply: product.analysis.daysOfSupply,
          peerGroupKey: group,
          peerAgencyCount: product.signals.peerAgencyCount,
          peerCarryPercent: product.signals.peerCarryPercent,
          peerAverageSales30: product.signals.peerAverageSales30,
          peerAverageInventory: product.signals.peerAverageInventory,
          fitScore: product.analysis.fitScore,
          fitBand: product.analysis.fitBand,
          inventoryState: product.analysis.inventoryState,
          opportunityState: product.analysis.opportunityState,
          recommendedAction: product.analysis.recommendedAction,
          priorityScore: product.analysis.priorityScore,
          priorityBand: product.analysis.priorityBand,
          tastingEligible: product.signals.d8Eligible,
          tastingOpportunity: product.analysis.tastingOpportunity,
          reasons: asJson(product.analysis.reasons),
          signalSnapshot: asJson(snapshot),
          rulesVersion: product.analysis.rulesVersion,
          scoringVersion: product.analysis.scoringVersion,
          status,
          lastDetectedAt: now,
          stateChangedAt: changed ? now : previous?.stateChangedAt,
          resolvedAt: actionable ? null : previous?.status === OpportunityStatus.RESOLVED ? undefined : now,
          ...(changed ? { dismissedAt: null, dismissalReason: null, snoozedUntil: null } : {}),
        },
        select: { id: true },
      });
      productsProcessed += 1;

      // An inconclusive inventory signal does not complete work a user already accepted.
      const awaitingStockEvidence = stockAvailability && stockAvailability.status !== 'QUALIFIED';
      if (!actionable && !awaitingStockEvidence) {
        await db.worklistItem.updateMany({
          where: {
            agencyProductIntelligenceId: persisted.id,
            organizationId,
            status: { in: ['OPEN', 'IN_PROGRESS'] },
          },
          data: { completedAt: now, status: 'COMPLETED' },
        });
      }

      if (eventType) {
        const result = await db.agencyIntelligenceEvent.createMany({
          skipDuplicates: true,
          data: [{
            organizationId,
            agencyId: agency.id,
            agencyProductIntelligenceId: persisted.id,
            itemCode: product.signals.itemCode,
            eventType,
            eventKey: buildAgencyIntelligenceEventKey({ agencyId: agency.id, asOfDate: inventoryReportDate, eventType, itemCode: product.signals.itemCode }),
            previousInventoryState: previous?.inventoryState,
            inventoryState: product.analysis.inventoryState,
            previousOpportunityState: previous?.opportunityState,
            opportunityState: product.analysis.opportunityState,
            snapshot: asJson(snapshot),
            occurredAt: now,
          }],
        });
        eventsCreated += result.count;
      }
    }

    const retailBand = retailBandForProducts(productResults);
    const recommendedFocus = recommendedFocusForAgency(productResults, wholesale);
    const openProducts = productResults.filter((product) => isActionableAgencyOpportunity(product.analysis.opportunityState));
    const retailSales30 = productResults.reduce((total, product) => total + product.signals.retailSales30, 0);
    const lastEchoSaleDate = productResults.reduce<Date | null>(
      (latest, product) => !latest || (product.lastSaleDate && product.lastSaleDate > latest) ? product.lastSaleDate ?? latest : latest,
      null,
    );
    await db.agencyIntelligenceSummary.upsert({
      where: { organizationId_agencyId: { organizationId, agencyId: agency.id } },
      create: {
        organizationId,
        agencyId: agency.id,
        asOfDate: inventoryReportDate,
        retailBand,
        wholesaleInfluenceBand: wholesale.band,
        currentSkuCount: productResults.filter((product) => product.signals.currentPlacement).length,
        retailSales30,
        lastEchoSaleDate,
        openProductOpportunityCount: openProducts.length,
        stockoutCount: productResults.filter((product) => product.analysis.inventoryState === 'STOCKOUT').length,
        placementOpportunityCount: productResults.filter((product) => product.analysis.opportunityState === 'PLACEMENT_OPPORTUNITY').length,
        tastingOpportunityCount: productResults.filter((product) => product.analysis.tastingOpportunity).length,
        deadInventoryCount: productResults.filter((product) => product.analysis.inventoryState === 'DEAD_INVENTORY').length,
        linkedWholesaleCount: wholesale.linkedWholesaleCount,
        activeWholesaleCount: wholesale.activeWholesaleCount,
        echoWholesaleBuyerCount: wholesale.echoBuyerCount,
        wholesaleEchoBottles30: wholesale.echoBottles30,
        lapsedWholesaleCount: wholesale.lapsedWholesaleCount,
        openWholesaleOpportunityCount: wholesale.openWholesaleOpportunityCount,
        recommendedFocus: asJson(recommendedFocus),
        retailReasons: asJson(openProducts.sort((a, b) => b.analysis.priorityScore - a.analysis.priorityScore).flatMap((product) => product.analysis.reasons).slice(0, 4)),
        wholesaleReasons: asJson(wholesale.reasons),
        signalSnapshot: asJson({ products: productResults.map((product) => ({ analysis: product.analysis, signals: product.signals })), wholesale }),
        rulesVersion: AGENCY_INTELLIGENCE_RULES_VERSION,
        scoringVersion: AGENCY_INTELLIGENCE_SCORING_VERSION,
      },
      update: {
        asOfDate: inventoryReportDate,
        retailBand,
        wholesaleInfluenceBand: wholesale.band,
        currentSkuCount: productResults.filter((product) => product.signals.currentPlacement).length,
        retailSales30,
        lastEchoSaleDate,
        openProductOpportunityCount: openProducts.length,
        stockoutCount: productResults.filter((product) => product.analysis.inventoryState === 'STOCKOUT').length,
        placementOpportunityCount: productResults.filter((product) => product.analysis.opportunityState === 'PLACEMENT_OPPORTUNITY').length,
        tastingOpportunityCount: productResults.filter((product) => product.analysis.tastingOpportunity).length,
        deadInventoryCount: productResults.filter((product) => product.analysis.inventoryState === 'DEAD_INVENTORY').length,
        linkedWholesaleCount: wholesale.linkedWholesaleCount,
        activeWholesaleCount: wholesale.activeWholesaleCount,
        echoWholesaleBuyerCount: wholesale.echoBuyerCount,
        wholesaleEchoBottles30: wholesale.echoBottles30,
        lapsedWholesaleCount: wholesale.lapsedWholesaleCount,
        openWholesaleOpportunityCount: wholesale.openWholesaleOpportunityCount,
        recommendedFocus: asJson(recommendedFocus),
        retailReasons: asJson(openProducts.sort((a, b) => b.analysis.priorityScore - a.analysis.priorityScore).flatMap((product) => product.analysis.reasons).slice(0, 4)),
        wholesaleReasons: asJson(wholesale.reasons),
        signalSnapshot: asJson({ products: productResults.map((product) => ({ analysis: product.analysis, signals: product.signals })), wholesale }),
        rulesVersion: AGENCY_INTELLIGENCE_RULES_VERSION,
        scoringVersion: AGENCY_INTELLIGENCE_SCORING_VERSION,
      },
    });
      summariesProcessed += 1;
    }));
  }

  return {
    agenciesProcessed: summariesProcessed,
    eventsCreated,
    productsProcessed,
    rulesVersion: AGENCY_INTELLIGENCE_RULES_VERSION,
    scoringVersion: AGENCY_INTELLIGENCE_SCORING_VERSION,
  };
}

/** Re-run the existing intelligence pipeline for a targeted agency using the latest complete inputs. */
export async function refreshTargetedAgencyResearch({
  agencyId,
  db = prisma,
  organizationId,
}: {
  agencyId: string;
  db?: PrismaClient;
  organizationId: string;
}) {
  const [salesImports, inventoryImport] = await Promise.all([
    db.ohlqReportImportStatus.findMany({
      where: {
        dataSource: { in: [OhlqReportDataSource.ANNUAL_SALES_SUMMARY, OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE] },
        status: OhlqReportRunStatus.COMPLETED,
      },
      orderBy: { reportDate: 'desc' },
      select: { dataSource: true, reportDate: true },
    }),
    db.ohlqTenantInventoryImportStatus.findFirst({
      where: { organizationId, status: OhlqReportRunStatus.COMPLETED },
      orderBy: { reportDate: 'desc' },
      select: { reportDate: true },
    }),
  ]);
  const sourcesByDate = new Map<string, Set<OhlqReportDataSource>>();
  for (const row of salesImports) {
    const date = row.reportDate.toISOString();
    const sources = sourcesByDate.get(date) ?? new Set<OhlqReportDataSource>();
    sources.add(row.dataSource);
    sourcesByDate.set(date, sources);
  }
  const salesReportDate = [...sourcesByDate.entries()]
    .filter(([, sources]) => sources.has(OhlqReportDataSource.ANNUAL_SALES_SUMMARY) && sources.has(OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE))
    .map(([date]) => new Date(date))
    .sort((left, right) => right.getTime() - left.getTime())[0];
  if (!salesReportDate || !inventoryImport) return { refreshed: false, reason: 'complete_inputs_unavailable' as const };

  const result = await refreshAgencyIntelligence({
    db,
    inventoryReportDate: inventoryImport.reportDate,
    organizationId,
    salesReportDate,
    targetedAgencyIds: [agencyId],
  });
  return { ...result, refreshed: result.agenciesProcessed > 0, reason: null };
}

export const actionableAgencyOpportunityStates: AgencyProductOpportunityState[] = [
  AgencyProductOpportunityState.STOCKOUT,
  AgencyProductOpportunityState.RESTOCK,
  AgencyProductOpportunityState.PLACEMENT_OPPORTUNITY,
  AgencyProductOpportunityState.ACTIVATION_OPPORTUNITY,
  AgencyProductOpportunityState.AT_RISK,
  AgencyProductOpportunityState.DEAD_INVENTORY,
];
