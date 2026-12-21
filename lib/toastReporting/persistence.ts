import { Decimal } from '@prisma/client/runtime/library';
import type { Prisma, PrismaClient, ToastHospitalityCategorySales, ToastHospitalityDay } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../prisma';
import {
  initialToastReportingGroup, isIsoBusinessDate, TOAST_REPORTING_ORGANIZATION_ID,
  TOAST_REPORTING_TIMEZONE, type ToastReportingVenueConfig,
} from './config';
import { toastBusinessDate } from './dates';
import {
  CUSTOM_REFUNDS_CATEGORY_KEY, normalizeToastBusinessDate, SERVICE_CHARGES_CATEGORY_KEY,
  toastGuidSchema, toastRestaurantSchema, UNCATEGORIZED_CATEGORY_KEY,
  type ToastCategoryTotal, type ToastDayAggregation, type ToastRestaurant,
} from './types';

const Money = Decimal.clone({ precision: 40 });
const organizationId = TOAST_REPORTING_ORGANIZATION_ID;
const transactionOptions = { timeout: 30_000, maxWait: 10_000 };
const categoryAmounts = ['grossSales', 'discounts', 'netBeforeRefunds', 'refunds', 'netSales'] as const;
const dayAmounts = [...categoryAmounts, 'serviceCharges', 'serviceChargeRefunds', 'customRefunds', 'controlDifference'] as const;
const dayCounts = ['orderCount', 'checkCount', 'guestCount'] as const;
const storedAmounts = [...dayAmounts, 'unallocatedNetSales', 'tax', 'tips'] as const;
const venueConfiguration = z.object({
  venueKey: z.enum(['GRANDVIEW', 'ON_THE_VINE']),
  restaurantGuid: toastGuidSchema,
  name: z.string().trim().min(1).max(100),
  expectedRestaurantName: z.string().trim().min(1).max(160),
  historyStart: z.string().refine(isIsoBusinessDate),
}).strict();

export type ToastReportingPublicationInput = {
  venue: ToastReportingVenueConfig;
  restaurant: ToastRestaurant;
  aggregation: ToastDayAggregation;
  /** Capture immediately before fetching this day's complete orders and refunds. */
  requestedAt: Date;
  /** Capture only after both acquisitions have completed successfully. */
  fetchedAt: Date;
  sourceUpdatedAt?: Date | null;
  requestId: string;
  acquisitionComplete: true;
  coverageStatus: 'COMPLETE' | 'PROVISIONAL';
  /** The current RUNNING venue lease is fenced again inside the publication transaction. */
  leaseToken: string;
};

export type ToastReportingPublicationResult = {
  status: 'published' | 'stale';
  businessDate: string;
  restaurantGuid: string;
  reconciliationStatus: 'UNVERIFIED' | 'VERIFIED';
  financialDataChanged: boolean;
};

export class ToastReportingPersistenceError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'ToastReportingPersistenceError';
  }
}

function reject(code: string, message: string): never {
  throw new ToastReportingPersistenceError(code, message);
}

/** Shared by registration, lease acquisition and atomic daily publication. */
export function toastReportingLockKey(restaurantGuid: string): string {
  if (!toastGuidSchema.safeParse(restaurantGuid).success) {
    reject('TOAST_INVALID_IDENTITY', 'Toast restaurant identity is invalid.');
  }
  return `toast-reporting:${organizationId}:${restaurantGuid}`;
}

const dateValue = (value: string) => new Date(`${value}T00:00:00.000Z`);
const validTimestamp = (value: unknown): value is Date => value instanceof Date && Number.isFinite(value.getTime());
const normalizedName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const isWineToGo = (value: string) => value.normalize('NFKC').toLowerCase()
  .replace(/[\u2010-\u2015-]/g, ' ').replace(/\s+/g, ' ').trim() === 'wine to go';

function checkedVenue(venue: ToastReportingVenueConfig, restaurant: ToastRestaurant) {
  const config = venueConfiguration.safeParse(venue);
  const source = toastRestaurantSchema.safeParse(restaurant);
  if (!config.success || !source.success) {
    reject('TOAST_INVALID_IDENTITY', 'Toast venue configuration or restaurant response is invalid.');
  }
  const { general, guid } = source.data;
  if (guid !== config.data.restaurantGuid
    || normalizedName(general.name) !== normalizedName(config.data.expectedRestaurantName)
    || general.timeZone !== TOAST_REPORTING_TIMEZONE || general.currencyCode !== 'USD' || general.archived === true) {
    reject('TOAST_IDENTITY_MISMATCH', 'Toast restaurant identity, timezone or currency does not match the verified venue.');
  }
  return {
    organizationId, restaurantGuid: guid, venueKey: config.data.venueKey, name: config.data.name,
    timezone: general.timeZone, closeoutHour: general.closeoutHour,
    historyStart: dateValue(config.data.historyStart),
    firstBusinessDate: general.firstBusinessDate == null ? null : dateValue(normalizeToastBusinessDate(general.firstBusinessDate)),
    enabled: true,
  };
}

async function requireEligibleOrganization(tx: Prisma.TransactionClient) {
  const organization = await tx.organization.findUnique({
    where: { id: organizationId }, select: { id: true, active: true, accountStatus: true, enabledStates: true },
  });
  if (!organization || organization.id !== organizationId || !organization.active
    || ['SUSPENDED', 'CANCELLED'].includes(organization.accountStatus) || !organization.enabledStates.includes('OH')) {
    reject('TOAST_ORGANIZATION_INELIGIBLE', 'Toast reporting requires the active, eligible Echo organization.');
  }
}

async function lockVenue(tx: Prisma.TransactionClient, restaurantGuid: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${toastReportingLockKey(restaurantGuid)}))`;
}

async function ensureVenue(tx: Prisma.TransactionClient, data: ReturnType<typeof checkedVenue>) {
  const prior = await tx.toastHospitalityVenue.findUnique({
    where: { organizationId_restaurantGuid: { organizationId, restaurantGuid: data.restaurantGuid } },
  });
  if (prior) {
    if (!prior.enabled || prior.venueKey !== data.venueKey || prior.timezone !== data.timezone
      || prior.closeoutHour !== data.closeoutHour || prior.historyStart.getTime() !== data.historyStart.getTime()
      || (prior.firstBusinessDate != null && data.firstBusinessDate != null
        && prior.firstBusinessDate.getTime() !== data.firstBusinessDate.getTime())) {
      reject('TOAST_VENUE_CONFIGURATION_CHANGED', 'Stored Toast venue configuration needs review before publication.');
    }
    return;
  }
  await tx.toastHospitalityVenue.create({ data });
}

/** Register only an explicitly configured venue whose current API identity was checked. */
export async function registerToastReportingVenue(
  venue: ToastReportingVenueConfig, restaurant: ToastRestaurant, db: PrismaClient = prisma,
): Promise<void> {
  const data = checkedVenue(venue, restaurant);
  await db.$transaction(async tx => {
    await requireEligibleOrganization(tx);
    await lockVenue(tx, data.restaurantGuid);
    await ensureVenue(tx, data);
  }, transactionOptions);
}

function amount(value: unknown, nullable = false): Decimal | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || value.length > 64 || !/^-?\d+(?:\.\d+)?$/.test(value)) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast aggregate amounts must be exact decimal strings.');
  }
  const result = new Money(value);
  if (!result.isFinite() || result.decimalPlaces() > 4 || result.abs().gte('10000000000000000')) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast aggregate exceeds the supported exact monetary precision.');
  }
  return result;
}

function requiredAmount(value: unknown) { return amount(value)!; }
const moneyText = (value: Decimal) => value.toFixed(4);
const numericText = (value: { toString(): string } | string | number | null) => value === null ? null : new Money(value.toString()).toFixed(4);

function checkedCategory(category: ToastCategoryTotal) {
  if (!category || typeof category.categoryName !== 'string' || !category.categoryName.trim() || category.categoryName.length > 1000) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast category identity is missing.');
  }
  const synthetic = {
    UNCATEGORIZED: UNCATEGORIZED_CATEGORY_KEY,
    SERVICE_CHARGES: SERVICE_CHARGES_CATEGORY_KEY,
    CUSTOM_REFUNDS: CUSTOM_REFUNDS_CATEGORY_KEY,
  } as const;
  if (category.sourceKind === 'SALES_CATEGORY') {
    if (!toastGuidSchema.safeParse(category.categoryGuid).success || category.categoryKey !== category.categoryGuid) {
      reject('TOAST_INVALID_AGGREGATE', 'Toast category ID does not match its source identity.');
    }
  } else if (!(category.sourceKind in synthetic)
    || category.categoryKey !== synthetic[category.sourceKind as keyof typeof synthetic] || category.categoryGuid !== null) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast synthetic category identity is invalid.');
  }
  const values = Object.fromEntries(categoryAmounts.map(key => [key, requiredAmount(category[key])])) as Record<typeof categoryAmounts[number], Decimal>;
  const quantity = amount(category.quantity, true);
  if (values.grossSales.lt(0) || values.discounts.lt(0) || values.netBeforeRefunds.lt(0) || values.refunds.lt(0)
    || quantity?.lt(0) || !values.grossSales.minus(values.discounts).eq(values.netBeforeRefunds)
    || !values.netBeforeRefunds.minus(values.refunds).eq(values.netSales)) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast category monetary controls do not reconcile.');
  }
  if ((category.sourceKind === 'SERVICE_CHARGES' || category.sourceKind === 'CUSTOM_REFUNDS')
    && (quantity !== null || !values.discounts.isZero()
      || (category.sourceKind === 'CUSTOM_REFUNDS' && !values.grossSales.isZero()))) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast adjustment category is inconsistent.');
  }
  return {
    categoryGuid: category.categoryKey, categoryName: category.categoryName,
    sourceKind: category.sourceKind, quantity: quantity === null ? null : moneyText(quantity),
    ...Object.fromEntries(categoryAmounts.map(key => [key, moneyText(values[key])])) as Record<typeof categoryAmounts[number], string>,
  };
}

function checkedPublication(input: ToastReportingPublicationInput) {
  const venue = checkedVenue(input.venue, input.restaurant);
  const aggregate = input.aggregation;
  if (input.acquisitionComplete !== true || aggregate?.publishable !== true
    || !Array.isArray(aggregate.observations) || aggregate.observations.some(item => item.severity === 'error')) {
    reject('TOAST_UNPUBLISHABLE_AGGREGATE', 'Only a complete, internally validated Toast acquisition can replace a published day.');
  }
  if (!validTimestamp(input.requestedAt) || !validTimestamp(input.fetchedAt)
    || input.requestedAt > input.fetchedAt || (input.sourceUpdatedAt != null && !validTimestamp(input.sourceUpdatedAt))
    || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(input.requestId)
    || typeof input.leaseToken !== 'string' || !input.leaseToken.trim() || input.leaseToken.length > 200) {
    reject('TOAST_INVALID_PROVENANCE', 'Toast publication requires valid acquisition timestamps, request identity and lease.');
  }
  if (aggregate.restaurantGuid !== venue.restaurantGuid || !isIsoBusinessDate(aggregate.businessDate)
    || !['COMPLETE', 'PROVISIONAL'].includes(input.coverageStatus)) {
    reject('TOAST_INVALID_IDENTITY', 'Toast day does not match the configured restaurant and business date.');
  }
  const businessDate = dateValue(aggregate.businessDate);
  const currentBusinessDate = toastBusinessDate(input.fetchedAt, venue.closeoutHour);
  if (businessDate < venue.historyStart || (venue.firstBusinessDate !== null && businessDate < venue.firstBusinessDate)
    || aggregate.businessDate > currentBusinessDate
    || (input.coverageStatus === 'COMPLETE' && aggregate.businessDate === currentBusinessDate)) {
    reject('TOAST_INVALID_COVERAGE', 'Toast coverage must match the restaurant business calendar and configured history.');
  }
  const totals = aggregate.totals;
  for (const value of [totals.validOrderCount, totals.checkCount, ...(totals.guestCount === null ? [] : [totals.guestCount])]) {
    if (!Number.isInteger(value) || value < 0 || value > 2_147_483_647) {
      reject('TOAST_INVALID_AGGREGATE', 'Toast aggregate counts must be bounded nonnegative integers.');
    }
  }
  const values = Object.fromEntries(dayAmounts.map(key => [key, requiredAmount(totals[key])])) as Record<typeof dayAmounts[number], Decimal>;
  const unallocated = requiredAmount(totals.unallocated);
  if (!values.controlDifference.isZero() || !unallocated.isZero()
    || !values.grossSales.minus(values.discounts).plus(values.serviceCharges).eq(values.netBeforeRefunds)
    || !values.netBeforeRefunds.minus(values.refunds).eq(values.netSales)
    || dayAmounts.some(key => key !== 'netSales' && values[key].lt(0))) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast daily monetary controls do not reconcile.');
  }
  if (!Array.isArray(aggregate.categories) || aggregate.categories.length > 10_000) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast category aggregation is invalid.');
  }
  const categories = aggregate.categories.map(checkedCategory);
  if (new Set(categories.map(row => row.categoryGuid)).size !== categories.length) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast day contains duplicate category identities.');
  }
  for (const key of categoryAmounts) {
    const total = categories.reduce((sum, category) => sum.plus(category[key]), new Money(0));
    const expected = key === 'grossSales' ? values[key].plus(values.serviceCharges) : values[key];
    if (!total.eq(expected)) reject('TOAST_INVALID_AGGREGATE', 'Toast category totals do not match the daily control totals.');
  }
  const charges = categories.find(row => row.sourceKind === 'SERVICE_CHARGES');
  const customRefunds = categories.find(row => row.sourceKind === 'CUSTOM_REFUNDS');
  if (!values.serviceCharges.eq(charges?.grossSales ?? 0) || !values.serviceChargeRefunds.eq(charges?.refunds ?? 0)
    || !values.customRefunds.eq(customRefunds?.refunds ?? 0)) {
    reject('TOAST_INVALID_AGGREGATE', 'Toast adjustment totals do not match their source categories.');
  }
  return {
    venue, categories,
    day: {
      organizationId, restaurantGuid: venue.restaurantGuid, businessDate,
      orderCount: totals.validOrderCount, checkCount: totals.checkCount, guestCount: totals.guestCount,
      ...Object.fromEntries(dayAmounts.map(key => [key, moneyText(values[key])])) as Record<typeof dayAmounts[number], string>,
      unallocatedNetSales: moneyText(unallocated), tax: null, tips: null,
      coverageStatus: input.coverageStatus, requestedAt: new Date(input.requestedAt), fetchedAt: new Date(input.fetchedAt),
      sourceUpdatedAt: input.sourceUpdatedAt == null ? null : new Date(input.sourceUpdatedAt), requestId: input.requestId,
    },
  };
}

async function requireLease(tx: Prisma.TransactionClient, restaurantGuid: string, leaseToken: string) {
  const lease = await tx.toastHospitalitySyncState.findUnique({
    where: { organizationId_restaurantGuid: { organizationId, restaurantGuid } },
    select: { status: true, leaseToken: true, leaseExpiresAt: true },
  });
  if (!lease || lease.status !== 'RUNNING' || lease.leaseToken !== leaseToken
    || lease.leaseExpiresAt === null || lease.leaseExpiresAt.getTime() <= Date.now()) {
    reject('TOAST_LEASE_LOST', 'Toast publication lease is missing, expired or replaced.');
  }
}

function sameFinancialData(
  prior: ToastHospitalityDay, priorCategories: ToastHospitalityCategorySales[],
  next: ReturnType<typeof checkedPublication>,
) {
  if (dayCounts.some(key => prior[key] !== next.day[key])
    || storedAmounts.some(key => numericText(prior[key]) !== numericText(next.day[key]))) return false;
  const comparable = (rows: Array<Pick<ToastHospitalityCategorySales, 'categoryGuid' | 'quantity' | typeof categoryAmounts[number]> | ReturnType<typeof checkedCategory>>) =>
    rows.map(row => [row.categoryGuid, numericText(row.quantity), ...categoryAmounts.map(key => numericText(row[key]))])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify(comparable(priorCategories)) === JSON.stringify(comparable(next.categories));
}

/** Last-good rows survive every rejected acquisition or failed replacement transaction. */
export async function publishToastReportingDay(
  input: ToastReportingPublicationInput, db: PrismaClient = prisma,
): Promise<ToastReportingPublicationResult> {
  const checked = checkedPublication(input);
  const { day, categories, venue } = checked;
  const key = { organizationId, restaurantGuid: day.restaurantGuid, businessDate: day.businessDate };
  const businessDate = day.businessDate.toISOString().slice(0, 10);
  const leaseToken = input.leaseToken;
  return db.$transaction(async tx => {
    await requireEligibleOrganization(tx);
    await lockVenue(tx, day.restaurantGuid);
    await requireLease(tx, day.restaurantGuid, leaseToken);
    const prior = await tx.toastHospitalityDay.findUnique({
      where: { organizationId_restaurantGuid_businessDate: key },
    });
    // Compare request start, not completion: a slow old request must never replace a newer request.
    if (prior && (prior.requestedAt > day.requestedAt || (prior.requestedAt.getTime() === day.requestedAt.getTime()
      && (prior.requestId !== day.requestId || prior.fetchedAt >= day.fetchedAt)))) {
      return {
        status: 'stale', businessDate, restaurantGuid: day.restaurantGuid,
        reconciliationStatus: prior.reconciliationStatus === 'VERIFIED' ? 'VERIFIED' : 'UNVERIFIED', financialDataChanged: false,
      };
    }
    await ensureVenue(tx, venue);
    const [priorCategories, mappings] = await Promise.all([
      tx.toastHospitalityCategorySales.findMany({ where: key }),
      tx.toastHospitalityCategory.findMany({ where: {
        organizationId, restaurantGuid: day.restaurantGuid, categoryGuid: { in: categories.map(row => row.categoryGuid) },
      } }),
    ]);
    const financialDataChanged = !prior || !sameFinancialData(prior, priorCategories, checked);
    const existingMappings = new Map(mappings.map(mapping => [mapping.categoryGuid, mapping]));
    for (const category of categories) {
      const existing = existingMappings.get(category.categoryGuid);
      if (existing) {
        if (existing.sourceKind !== category.sourceKind
          || (isWineToGo(category.categoryName) && existing.reportingGroup !== 'SPIRIT_SHOP')) {
          reject('TOAST_CATEGORY_MAPPING_REVIEW', 'An established Toast category mapping needs review before publication.');
        }
        continue;
      }
      const reportingGroup = category.sourceKind === 'SERVICE_CHARGES' || category.sourceKind === 'CUSTOM_REFUNDS'
        ? 'OTHER' : category.sourceKind === 'UNCATEGORIZED' ? 'BAR'
          : isWineToGo(category.categoryName) ? 'SPIRIT_SHOP' : initialToastReportingGroup(category.categoryName);
      await tx.toastHospitalityCategory.create({ data: {
        organizationId, restaurantGuid: day.restaurantGuid, categoryGuid: category.categoryGuid,
        name: category.categoryName, sourceKind: category.sourceKind, reportingGroup,
      } });
    }
    const reconciliationStatus = !financialDataChanged && prior?.reconciliationStatus === 'VERIFIED' ? 'VERIFIED' : 'UNVERIFIED';
    const unverified = { reconciliationStatus: 'UNVERIFIED', reconciledAt: null, reconciliationReference: null };
    await tx.toastHospitalityDay.upsert({
      where: { organizationId_restaurantGuid_businessDate: key },
      create: { ...day, ...unverified },
      update: { ...day, ...(financialDataChanged ? unverified : {}) },
    });
    await tx.toastHospitalityCategorySales.deleteMany({ where: key });
    if (categories.length) await tx.toastHospitalityCategorySales.createMany({ data: categories.map(category => {
      const { sourceKind: _sourceKind, ...financials } = category;
      return { ...key, ...financials };
    }) });
    await requireLease(tx, day.restaurantGuid, leaseToken);
    return { status: 'published', businessDate, restaurantGuid: day.restaurantGuid,
      reconciliationStatus, financialDataChanged };
  }, transactionOptions);
}
