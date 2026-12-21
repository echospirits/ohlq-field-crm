import { randomUUID } from 'node:crypto';
import { type Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '../prisma';
import { createToastReportingClient, ToastReportingApiError, type ToastReportingClientOptions } from './api';
import { aggregateToastBusinessDay, collectToastAffectedBusinessDates } from './aggregation';
import { getToastReportingConfig, initialToastReportingGroup, isIsoBusinessDate, TOAST_REPORTING_ORGANIZATION_ID, type ToastReportingConfig } from './config';
import { addToastDays, toastBusinessDate, toastDateRange } from './dates';
import { publishToastReportingDay, registerToastReportingVenue, toastReportingLockKey, ToastReportingPersistenceError } from './persistence';
import { normalizeToastBusinessDate, UNCATEGORIZED_CATEGORY_KEY, type ToastReportingGroup, type ToastRestaurant } from './types';

export type ToastSyncMode = 'hourly' | 'nightly' | 'backfill';
export type ToastSyncOptions = { mode?: ToastSyncMode; from?: string; through?: string; venueKey?: string; timeBudgetMs?: number };
export type ToastReportingSyncDependencies = {
  getConfig?: () => ToastReportingConfig;
  createClient?: (options: ToastReportingClientOptions) => ReturnType<typeof createToastReportingClient>;
  now?: () => Date;
  sleep?: (milliseconds: number) => Promise<void>;
  publish?: typeof publishToastReportingDay;
  registerVenue?: typeof registerToastReportingVenue;
};
export class ToastReportingSyncError extends Error {
  constructor(readonly code: string) { super(`Toast reporting synchronization could not complete (${code}).`); }
}
const dayDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const organizationId = TOAST_REPORTING_ORGANIZATION_ID;
const operationTimeoutMs = 30_000;
// Two complete provider operations, publication's 10s wait + 30s transaction,
// and a fenced checkpoint's 5s wait + 15s transaction, plus cleanup headroom.
const publicationReserveMs = 125_000;
const stateTransactionOptions = { timeout: 15_000, maxWait: 5_000 };
const queueLimit = 3660;

/** Toast onboarding limits source coverage; it never reduces dashboard denominators. */
export function toastAcquisitionFloor(historyStart: string, restaurant: ToastRestaurant): string {
  if (!isIsoBusinessDate(historyStart)) throw new ToastReportingSyncError('INVALID_DATE');
  const first = restaurant.general.firstBusinessDate == null ? historyStart
    : normalizeToastBusinessDate(restaurant.general.firstBusinessDate);
  return first > historyStart ? first : historyStart;
}

function mandatoryBusinessDates(mode: ToastSyncMode, today: string, historyStart: string): string[] {
  if (mode === 'backfill') return [];
  return Array.from({ length: mode === 'nightly' ? 8 : 2 }, (_, offset) => addToastDays(today, -offset))
    .filter(day => day >= historyStart);
}

/** Overlap captures boundary corrections; a bounded catch-up preserves the old watermark. */
export function toastModifiedWindow(previous: Date | null, now: Date): { from: string; through: string } {
  const end = now.getTime();
  const prior = previous?.getTime() ?? end - 24 * 60 * 60_000;
  if (!Number.isFinite(end) || !Number.isFinite(prior) || prior > end) throw new ToastReportingSyncError('INVALID_CLOCK');
  return { from: new Date(prior - 15 * 60_000).toISOString(), through: new Date(Math.min(end, prior + 24 * 60 * 60_000)).toISOString() };
}

export function planToastBusinessDates(input: {
  mode: ToastSyncMode; today: string; historyStart: string; changedDates: string[]; backfillCursor: string | null;
  from?: string; through?: string;
}): { dates: string[]; nextBackfillCursor: string | null } {
  if (!isIsoBusinessDate(input.today) || !isIsoBusinessDate(input.historyStart) || input.historyStart > input.today) {
    throw new ToastReportingSyncError('INVALID_DATE');
  }
  if (input.mode === 'backfill') {
    if (!input.from || !input.through || input.from < input.historyStart || input.through > input.today) throw new ToastReportingSyncError('INVALID_BACKFILL');
    return { dates: toastDateRange(input.from, input.through, 31).reverse(), nextBackfillCursor: input.backfillCursor };
  }
  const requested = new Set(input.changedDates.filter(day => isIsoBusinessDate(day) && day >= input.historyStart && day <= input.today));
  for (const day of mandatoryBusinessDates(input.mode, input.today, input.historyStart)) requested.add(day);
  const cursor = input.backfillCursor ?? addToastDays(input.today, -2);
  if (!isIsoBusinessDate(cursor) || cursor > input.today) throw new ToastReportingSyncError('INVALID_BACKFILL');
  let nextBackfillCursor = cursor;
  if (cursor >= input.historyStart && cursor <= input.today) requested.add(cursor);
  // The full correction set lives in SyncState. Only this work batch is bounded;
  // unprocessed dates and the modification-window target survive every retry.
  const dates = [...requested].sort().reverse().slice(0, 14);
  if (dates.includes(cursor)) nextBackfillCursor = addToastDays(cursor, -1);
  return { dates, nextBackfillCursor };
}

async function requireEligibleOrganization(tx: Pick<Prisma.TransactionClient, 'organization'>) {
  const organization = await tx.organization.findUnique({
    where: { id: organizationId }, select: { id: true, active: true, accountStatus: true, enabledStates: true },
  });
  if (!organization || organization.id !== organizationId || !organization.active
    || ['SUSPENDED', 'CANCELLED'].includes(organization.accountStatus) || !organization.enabledStates.includes('OH')) {
    throw new ToastReportingSyncError('ORGANIZATION_INELIGIBLE');
  }
}

async function acquireLease(db: PrismaClient, restaurantGuid: string, clock: () => Date, leaseMs: number) {
  return db.$transaction(async tx => {
    await requireEligibleOrganization(tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${toastReportingLockKey(restaurantGuid)}))`;
    const where = { organizationId_restaurantGuid: { organizationId, restaurantGuid } };
    const venue = await tx.toastHospitalityVenue.findUnique({ where, select: { enabled: true } });
    if (!venue?.enabled) throw new ToastReportingSyncError('VENUE_DISABLED');
    const state = await tx.toastHospitalitySyncState.findUnique({ where });
    const now = clock();
    if (state?.leaseExpiresAt && state.leaseExpiresAt > now) return null;
    const leaseToken = randomUUID();
    await tx.toastHospitalitySyncState.upsert({ where,
      create: { organizationId, restaurantGuid, lastAttemptAt: now, status: 'RUNNING', leaseToken, leaseExpiresAt: new Date(now.getTime() + leaseMs) },
      update: { lastAttemptAt: now, status: 'RUNNING', lastErrorCode: null, leaseToken, leaseExpiresAt: new Date(now.getTime() + leaseMs) },
    });
    return { token: leaseToken, modifiedThroughAt: state?.modifiedThroughAt ?? null, backfillCursor: state?.backfillCursor ?? null,
      pendingBusinessDates: state?.pendingBusinessDates ?? [], pendingModifiedThroughAt: state?.pendingModifiedThroughAt ?? null };
  }, stateTransactionOptions);
}

async function checkpoint(
  db: PrismaClient, restaurantGuid: string, leaseToken: string, clock: () => Date,
  data: Prisma.ToastHospitalitySyncStateUpdateManyMutationInput,
) {
  await db.$transaction(async tx => {
    await requireEligibleOrganization(tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${toastReportingLockKey(restaurantGuid)}))`;
    const update = await tx.toastHospitalitySyncState.updateMany({
      where: { organizationId, restaurantGuid, leaseToken, status: 'RUNNING', leaseExpiresAt: { gt: clock() } }, data,
    });
    if (update.count !== 1) throw new ToastReportingSyncError('LEASE_LOST');
  }, stateTransactionOptions);
}

/** Failed setup cannot overwrite a newer or currently owned attempt. */
async function recordFailure(
  db: PrismaClient, restaurantGuid: string, token: string | null, attemptedAt: Date, errorCode: string, clock: () => Date,
) {
  await db.$transaction(async tx => {
    await requireEligibleOrganization(tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${toastReportingLockKey(restaurantGuid)}))`;
    const where = { organizationId_restaurantGuid: { organizationId, restaurantGuid } };
    if (token) {
      await tx.toastHospitalitySyncState.updateMany({ where: { organizationId, restaurantGuid, leaseToken: token, status: 'RUNNING' },
        data: { status: 'FAILED', lastErrorCode: errorCode, leaseToken: null, leaseExpiresAt: null } });
      return;
    }
    const venue = await tx.toastHospitalityVenue.findUnique({ where, select: { enabled: true } });
    if (!venue?.enabled) return;
    const state = await tx.toastHospitalitySyncState.findUnique({ where });
    if ((state?.leaseExpiresAt && state.leaseExpiresAt > clock())
      || (state?.lastAttemptAt && state.lastAttemptAt >= attemptedAt)) return;
    const failure = { lastAttemptAt: attemptedAt, status: 'FAILED', lastErrorCode: errorCode, leaseToken: null, leaseExpiresAt: null };
    await tx.toastHospitalitySyncState.upsert({ where, create: { organizationId, restaurantGuid, ...failure }, update: failure });
  }, stateTransactionOptions);
}

export function toastSyncErrorCode(error: unknown): string {
  if (error instanceof ToastReportingSyncError) return error.code;
  if (error instanceof ToastReportingApiError) return `API_${error.code}`;
  if (error instanceof ToastReportingPersistenceError) return error.code;
  return 'SYNC_FAILED';
}

/** Acquisition is independent of dashboard requests. No raw orders or credentials are persisted. */
export async function runToastReportingSync(
  options: ToastSyncOptions = {}, db: PrismaClient = prisma, dependencies: ToastReportingSyncDependencies = {},
) {
  const config = (dependencies.getConfig ?? getToastReportingConfig)();
  const clock = () => {
    const value = (dependencies.now ?? (() => new Date()))();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new ToastReportingSyncError('INVALID_CLOCK');
    return new Date(value.getTime());
  };
  const sleep = dependencies.sleep ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  const publish = dependencies.publish ?? publishToastReportingDay;
  const register = dependencies.registerVenue ?? registerToastReportingVenue;
  const mode = options.mode ?? 'hourly';
  if (!['hourly', 'nightly', 'backfill'].includes(mode)) throw new ToastReportingSyncError('INVALID_MODE');
  const timeBudgetMs = options.timeBudgetMs ?? 240_000;
  if (!Number.isSafeInteger(timeBudgetMs) || timeBudgetMs < 10_000 || timeBudgetMs > 30 * 60_000) throw new ToastReportingSyncError('INVALID_BUDGET');
  const startedAt = clock();
  const deadline = startedAt.getTime() + timeBudgetMs;
  const client = (dependencies.createClient ?? createToastReportingClient)({ baseUrl: config.apiHost, clientId: config.clientId, clientSecret: config.clientSecret,
    operationTimeoutMs, maxPages: 100, maxOrders: 10_000, maxRefundPayments: 100 });
  const venues = options.venueKey ? config.venues.filter(venue => venue.venueKey === options.venueKey) : config.venues;
  if (!venues.length) throw new ToastReportingSyncError('INVALID_VENUE');
  const results: Array<{ venueKey: string; status: 'succeeded' | 'failed' | 'busy'; daysPublished: number; daysStale: number;
    pendingDays?: number; watermarkAdvanced?: boolean; errorCode?: string; validationCodes?: string[] }> = [];
  const budget = (reserveMs: number) => { if (clock().getTime() + reserveMs > deadline) throw new ToastReportingSyncError('TIME_BUDGET'); };

  for (const venue of venues) {
    const attemptedAt = clock();
    let leaseToken: string | null = null;
    let published = 0;
    let stale = 0;
    let validationCodes: string[] | undefined;
    try {
      budget(20_000);
      const existing = await db.toastHospitalityVenue.findUnique({
        where: { organizationId_restaurantGuid: { organizationId, restaurantGuid: venue.restaurantGuid } }, select: { enabled: true },
      });
      let lease: Awaited<ReturnType<typeof acquireLease>> = null;
      if (existing) {
        // A revoked credential or provider outage is now recorded against the
        // owned attempt, without leaving a previous SUCCEEDED status in place.
        lease = await acquireLease(db, venue.restaurantGuid, clock, timeBudgetMs + 60_000);
        if (!lease) { results.push({ venueKey: venue.venueKey, status: 'busy', daysPublished: 0, daysStale: 0 }); continue; }
        leaseToken = lease.token;
      } else await requireEligibleOrganization(db);
      budget(operationTimeoutMs + 10_000);
      const restaurant = await client.fetchRestaurant(venue.restaurantGuid);
      budget(40_000);
      await register(venue, restaurant, db);
      if (!existing) {
        budget(20_000);
        lease = await acquireLease(db, venue.restaurantGuid, clock, timeBudgetMs + 60_000);
        if (!lease) { results.push({ venueKey: venue.venueKey, status: 'busy', daysPublished: 0, daysStale: 0 }); continue; }
        leaseToken = lease.token;
      }
      // Both branches above acquire a current lease before subsequent provider reads.
      if (!leaseToken || !lease) throw new ToastReportingSyncError('LEASE_LOST');
      budget(operationTimeoutMs + 10_000);
      const categories = await client.fetchCategories(venue.restaurantGuid);
      const now = clock();
      const today = toastBusinessDate(now, restaurant.general.closeoutHour, restaurant.general.timeZone);
      const historyStart = toastAcquisitionFloor(venue.historyStart, restaurant);
      let cursor = lease.backfillCursor ? isoDay(lease.backfillCursor) : addToastDays(today, -2);
      let pending = [...lease.pendingBusinessDates];
      let pendingThrough = lease.pendingModifiedThroughAt;
      if (pending.length > queueLimit || pending.some(day => !isIsoBusinessDate(day) || day < historyStart || day > today)
        || (pending.length > 0 && pendingThrough === null)
        || (pendingThrough !== null && (!Number.isFinite(pendingThrough.getTime()) || pendingThrough > now
          || (lease.modifiedThroughAt !== null && pendingThrough < lease.modifiedThroughAt)))) {
        throw new ToastReportingSyncError('INVALID_PENDING_QUEUE');
      }
      if (mode !== 'backfill' && pendingThrough === null) {
        budget(operationTimeoutMs + 25_000);
        const window = toastModifiedWindow(lease.modifiedThroughAt, now);
        const changed = await client.fetchOrdersModified(venue.restaurantGuid, window.from, window.through);
        pending = collectToastAffectedBusinessDates(changed).filter(day => day >= historyStart && day <= today);
        if (pending.length > queueLimit) throw new ToastReportingSyncError('CATCHUP_REQUIRED');
        pendingThrough = new Date(window.through);
        await checkpoint(db, venue.restaurantGuid, leaseToken, clock,
          { pendingBusinessDates: pending, pendingModifiedThroughAt: pendingThrough });
      }
      const mandatory = new Set(mandatoryBusinessDates(mode, today, historyStart));
      const completedMandatory = new Set<string>();
      let watermarkAdvanced = false;
      const plan = planToastBusinessDates({ mode, today, historyStart,
        changedDates: pending, backfillCursor: cursor,
        from: options.from, through: options.through });
      const storedCategories = await db.toastHospitalityCategory.findMany({ where: { organizationId, restaurantGuid: venue.restaurantGuid }, select: { categoryGuid: true, reportingGroup: true } });
      const groups: Record<string, ToastReportingGroup> = Object.fromEntries(categories.map(category => [category.guid, initialToastReportingGroup(category.name)]));
      // Existing Board sources explicitly put "No Sales Category Assigned" in
      // Bar. This reserved missing-source-ID bucket preserves that definition;
      // unfamiliar real Toast category IDs still remain UNMAPPED.
      groups[UNCATEGORIZED_CATEGORY_KEY] = 'BAR';
      for (const category of storedCategories) groups[category.categoryGuid] = category.reportingGroup as ToastReportingGroup;

      for (const day of plan.dates) {
        budget(publicationReserveMs);
        const requestedAt = clock();
        const orders = await client.fetchOrdersByBusinessDate(venue.restaurantGuid, day);
        const refundData = await client.fetchRefundOrdersByBusinessDate(venue.restaurantGuid, day);
        const fetchedAt = clock();
        const aggregation = aggregateToastBusinessDay({ restaurantGuid: venue.restaurantGuid, businessDate: day,
          orders, refundOrders: refundData.orders, refundPayments: refundData.payments, categories, categoryGroups: groups, asOf: fetchedAt });
        if (!aggregation.publishable) {
          validationCodes = [...new Set(aggregation.observations.filter(value => value.severity === 'error').map(value => value.code))];
          throw new ToastReportingSyncError('AGGREGATION_REVIEW');
        }
        const sourceTimes = [...orders, ...refundData.orders].map(order => Date.parse(order.modifiedDate));
        const sourceUpdatedAt = sourceTimes.length ? new Date(Math.max(...sourceTimes)) : null;
        const result = await publish({ venue, restaurant, aggregation, requestedAt, fetchedAt, sourceUpdatedAt,
          requestId: `${leaseToken}:${day}`, acquisitionComplete: true,
          coverageStatus: day < toastBusinessDate(fetchedAt, restaurant.general.closeoutHour, restaurant.general.timeZone) ? 'COMPLETE' : 'PROVISIONAL', leaseToken }, db);
        if (result.status === 'stale') { stale++; throw new ToastReportingSyncError('STALE_PUBLICATION'); }
        published++;
        if (mandatory.has(day)) completedMandatory.add(day);
        pending = pending.filter(value => value !== day);
        if (day === cursor) cursor = addToastDays(cursor, -1);
        const completeWindow = mode !== 'backfill' && pending.length === 0 && pendingThrough !== null
          && [...mandatory].every(value => completedMandatory.has(value));
        await checkpoint(db, venue.restaurantGuid, leaseToken, clock, {
          lastAttemptDate: dayDate(day), pendingBusinessDates: pending, backfillCursor: dayDate(cursor),
          ...(completeWindow ? { modifiedThroughAt: pendingThrough, pendingModifiedThroughAt: null } : {}),
        });
        if (completeWindow) { watermarkAdvanced = true; pendingThrough = null; }
        // Historical source reads are paced and bounded; this is not a dashboard
        // request path. It also avoids a burst during the first backfill.
        if (day < addToastDays(today, -1) && day !== plan.dates.at(-1)) {
          budget(5_000 + 20_000);
          await sleep(5_000);
        }
      }
      const finished = clock();
      await checkpoint(db, venue.restaurantGuid, leaseToken, clock, {
        status: 'SUCCEEDED', lastSuccessAt: finished, lastErrorCode: null, leaseToken: null, leaseExpiresAt: null,
      });
      results.push({ venueKey: venue.venueKey, status: 'succeeded', daysPublished: published, daysStale: stale,
        pendingDays: pending.length, watermarkAdvanced });
    } catch (error) {
      const errorCode = toastSyncErrorCode(error);
      await recordFailure(db, venue.restaurantGuid, leaseToken, attemptedAt, errorCode, clock).catch(() => undefined);
      results.push({ venueKey: venue.venueKey, status: 'failed', daysPublished: published, daysStale: stale, errorCode, ...(validationCodes ? { validationCodes } : {}) });
    }
  }
  return { startedAt: startedAt.toISOString(), finishedAt: clock().toISOString(), mode, results, errors: results.filter(result => result.status === 'failed').length };
}
