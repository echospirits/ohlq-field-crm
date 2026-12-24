import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaClient, ToastHospitalitySyncState } from '@prisma/client';
import { ToastReportingApiError, type ToastReportingClient } from '../lib/toastReporting/api';
import { TOAST_REPORTING_ORGANIZATION_ID, type ToastReportingConfig } from '../lib/toastReporting/config';
import type { ToastReportingPublicationInput } from '../lib/toastReporting/persistence';
import { planToastBusinessDates, runToastReportingSync, toastAcquisitionFloor, toastModifiedWindow,
  type ToastReportingSyncDependencies, type ToastSyncOptions } from '../lib/toastReporting/sync';
import type { ToastOrder, ToastRestaurant } from '../lib/toastReporting/types';

test('Toast hourly refresh includes current, previous, changed historical, and one backfill business day', () => {
  const plan=planToastBusinessDates({ mode:'hourly', today:'2026-12-21', historyStart:'2025-01-01', changedDates:['2026-10-15','2026-12-22'], backfillCursor:'2026-12-18' });
  assert.deepEqual(plan.dates,['2026-12-21','2026-12-20','2026-12-18','2026-10-15']);
  assert.equal(plan.nextBackfillCursor,'2026-12-17');
});

test('Toast nightly sweep and catch-up do not silently discard a missing date', () => {
  const plan=planToastBusinessDates({ mode:'nightly',today:'2026-12-21',historyStart:'2026-01-01',changedDates:[],backfillCursor:'2026-12-14' });
  assert.equal(plan.dates.length,8);
  assert.equal(plan.dates.at(-1),'2026-12-14');
  assert.equal(plan.nextBackfillCursor,'2026-12-13');
  const large = planToastBusinessDates({mode:'hourly',today:'2026-12-21',historyStart:'2026-01-01',changedDates:Array.from({length:20},(_,i)=>`2026-10-${String(i+1).padStart(2,'0')}`),backfillCursor:null});
  assert.equal(large.dates.length, 14);
  assert.deepEqual(large.dates.slice(0, 3), ['2026-12-21', '2026-12-20', '2026-12-19']);
});

test('Completed backfill cursor stays completed and cannot reset to recent history', () => {
  const plan=planToastBusinessDates({ mode:'hourly',today:'2026-12-21',historyStart:'2025-01-01',changedDates:[],backfillCursor:'2024-12-31' });
  assert.deepEqual(plan.dates,['2026-12-21','2026-12-20']);
  assert.equal(plan.nextBackfillCursor,'2024-12-31');
});

test('Manual backfill rejects unbounded, future and pre-coverage ranges', () => {
  const input={mode:'backfill' as const,today:'2026-12-21',historyStart:'2025-01-01',changedDates:[],backfillCursor:null};
  assert.throws(()=>planToastBusinessDates({...input,from:'2024-12-01',through:'2025-01-01'}));
  assert.throws(()=>planToastBusinessDates({...input,from:'2026-12-01',through:'2026-12-22'}));
  assert.throws(()=>planToastBusinessDates({...input,from:'2026-10-01',through:'2026-12-21'}));
  assert.deepEqual(planToastBusinessDates({...input,from:'2026-12-19',through:'2026-12-21'}).dates,['2026-12-21','2026-12-20','2026-12-19']);
});

test('Modified watermark overlaps, catches up one bounded day, and rejects a reversed clock', () => {
  assert.deepEqual(toastModifiedWindow(new Date('2026-12-19T12:00:00Z'),new Date('2026-12-21T12:00:00Z')),{from:'2026-12-19T11:45:00.000Z',through:'2026-12-20T12:00:00.000Z'});
  assert.throws(()=>toastModifiedWindow(new Date('2026-12-22T12:00:00Z'),new Date('2026-12-21T12:00:00Z')));
});

// Synthetic orchestration fixture. Provider reads, publisher and clock are injected;
// only the real sync control flow and real aggregation execute in these tests.
const organizationId = TOAST_REPORTING_ORGANIZATION_ID;
const restaurantGuid = '00000000-0000-4000-8000-000000000001';
const secondRestaurantGuid = '00000000-0000-4000-8000-000000000002';
type Scope = { organizationId: string; restaurantGuid: string };
type StateWhere = Scope & { leaseToken?: string; status?: string; leaseExpiresAt?: { gt: Date } };
const scopeKey = (scope: Scope) => `${scope.organizationId}:${scope.restaurantGuid}`;
const date = (value: string) => new Date(`${value}T00:00:00Z`);
const configured: ToastReportingConfig = {
  apiHost: 'https://ws-api.toasttab.com', clientId: 'synthetic-client', clientSecret: 'synthetic-client-secret-for-unit-tests',
  venues: [
    { venueKey: 'GRANDVIEW', restaurantGuid, name: 'Synthetic Grandview', expectedRestaurantName: 'Synthetic restaurant', historyStart: '2025-01-01' },
    { venueKey: 'ON_THE_VINE', restaurantGuid: secondRestaurantGuid, name: 'Synthetic OTV', expectedRestaurantName: 'Synthetic restaurant', historyStart: '2025-01-01' },
  ],
};
function changedOrder(day: string, index = 1): ToastOrder {
  return { guid: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, businessDate: Number(day.replaceAll('-', '')),
    modifiedDate: '2026-12-19T18:00:00Z', voided: false, deleted: false, checks: [] };
}
function fixture() {
  let time = Date.parse('2026-12-21T12:00:00Z');
  const now = () => new Date(time);
  const events: string[] = [];
  const organization = { id: organizationId, active: true, accountStatus: 'ACTIVE', enabledStates: ['OH'] };
  const venues = new Map<string, { enabled: boolean }>(configured.venues.map(value => [scopeKey({ organizationId, ...value }), { enabled: true }]));
  const states = new Map<string, ToastHospitalitySyncState>();
  for (const venue of configured.venues) states.set(scopeKey({ organizationId, ...venue }), {
    organizationId, restaurantGuid: venue.restaurantGuid, lastAttemptDate: date('2026-12-19'),
    lastAttemptAt: new Date('2026-12-19T12:00:00Z'), lastSuccessAt: new Date('2026-12-19T12:00:00Z'),
    status: 'SUCCEEDED', lastErrorCode: null, backfillCursor: date('2026-12-19'),
    modifiedThroughAt: new Date('2026-12-19T12:00:00Z'), pendingBusinessDates: [], pendingModifiedThroughAt: null,
    leaseToken: null, leaseExpiresAt: null, updatedAt: now(),
  });
  let beforeStateUpdate: ((data: Partial<ToastHospitalitySyncState>, state: ToastHospitalitySyncState) => void) | undefined;
  const tx = {
    organization: { findUnique: async ({ where }: { where: { id: string } }) => {
      assert.equal(where.id, organizationId); return organization;
    } },
    $executeRaw: async (_strings: TemplateStringsArray, key: string) => {
      assert.ok(key.startsWith(`toast-reporting:${organizationId}:`)); events.push('lock'); return 1;
    },
    toastHospitalityVenue: { findUnique: async ({ where }: { where: { organizationId_restaurantGuid: Scope } }) => {
      assert.equal(where.organizationId_restaurantGuid.organizationId, organizationId);
      return venues.get(scopeKey(where.organizationId_restaurantGuid)) ?? null;
    } },
    toastHospitalitySyncState: {
      findUnique: async ({ where }: { where: { organizationId_restaurantGuid: Scope } }) => {
        const row = states.get(scopeKey(where.organizationId_restaurantGuid)); return row ? structuredClone(row) : null;
      },
      upsert: async ({ where, create, update }: {
        where: { organizationId_restaurantGuid: Scope }; create: Partial<ToastHospitalitySyncState>; update: Partial<ToastHospitalitySyncState>;
      }) => {
        const key = scopeKey(where.organizationId_restaurantGuid); const prior = states.get(key);
        const defaults: ToastHospitalitySyncState = { ...where.organizationId_restaurantGuid,
          lastAttemptDate: null, lastAttemptAt: null, lastSuccessAt: null, status: 'IDLE', lastErrorCode: null,
          backfillCursor: null, modifiedThroughAt: null, pendingBusinessDates: [], pendingModifiedThroughAt: null,
          leaseToken: null, leaseExpiresAt: null, updatedAt: now() };
        const row = { ...(prior ?? defaults), ...(prior ? update : create) };
        states.set(key, row); events.push(`state.${row.status.toLowerCase()}`); return structuredClone(row);
      },
      updateMany: async ({ where, data }: { where: StateWhere; data: Partial<ToastHospitalitySyncState> }) => {
        assert.equal(where.organizationId, organizationId);
        const row = states.get(scopeKey(where));
        if (!row) return { count: 0 };
        beforeStateUpdate?.(data, row);
        if ((where.leaseToken !== undefined && row.leaseToken !== where.leaseToken)
          || (where.status !== undefined && row.status !== where.status)
          || (where.leaseExpiresAt !== undefined && (!row.leaseExpiresAt || row.leaseExpiresAt <= where.leaseExpiresAt.gt))) return { count: 0 };
        Object.assign(row, structuredClone(data));
        events.push(data.pendingModifiedThroughAt instanceof Date ? 'queue.saved'
          : data.modifiedThroughAt instanceof Date ? 'watermark.advanced' : data.status ? `state.${data.status.toLowerCase()}` : 'checkpoint');
        return { count: 1 };
      },
    },
    toastHospitalityCategory: { findMany: async ({ where }: { where: Scope }) => {
      assert.equal(where.organizationId, organizationId); return [];
    } },
  };
  const db = { ...tx, $transaction: async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx) } as unknown as PrismaClient;
  const restaurant: ToastRestaurant = { guid: restaurantGuid, general: { name: 'Synthetic restaurant', timeZone: 'America/New_York',
    closeoutHour: 4, currencyCode: 'USD', firstBusinessDate: 20250101, archived: false } };
  const publications: ToastReportingPublicationInput[] = [];
  const successfulDays = new Set<string>();
  let changed: ToastOrder[] = [];
  let modifiedCalls = 0;
  let failStage: 'restaurant' | 'categories' | 'refunds' | null = null;
  let failPublicationDate: string | null = null;
  let publicationDelay = 0;
  let ordersDelay = 0;
  let refundsDelay = 0;
  let sourceOrders: ToastOrder[] = [];
  let onPublish: ((input: ToastReportingPublicationInput) => void) | undefined;
  const sourceError = () => new ToastReportingApiError('HTTP', 'Synthetic provider body must not leak: secret=unsafe', 503);
  const client: ToastReportingClient = {
    fetchEmployeeReferences: async () => { throw new Error('Venue sync must never read employees'); },
    fetchRestaurant: async guid => {
      events.push('api.restaurant'); if (failStage === 'restaurant') throw sourceError();
      return { ...structuredClone(restaurant), guid };
    },
    fetchCategories: async () => { events.push('api.categories'); if (failStage === 'categories') throw sourceError(); return []; },
    fetchOrdersModified: async () => { events.push('api.modified'); modifiedCalls++; return structuredClone(changed); },
    fetchOrdersByBusinessDate: async (_guid, day) => {
      const iso = String(day); events.push(`api.orders.${iso}`); time += ordersDelay;
      return structuredClone(sourceOrders.filter(order => Number(String(day).replaceAll('-', '')) === order.businessDate));
    },
    fetchRefundOrdersByBusinessDate: async () => {
      events.push('api.refunds'); time += refundsDelay; if (failStage === 'refunds') throw sourceError(); return { orders: [], payments: [] };
    },
  };
  const dependencies: ToastReportingSyncDependencies = {
    getConfig: () => structuredClone(configured), now, sleep: async milliseconds => { time += milliseconds; },
    createClient: options => { assert.equal(options.operationTimeoutMs, 30_000); return client; },
    registerVenue: async (venue, response) => {
      assert.equal(venue.restaurantGuid, response.guid); events.push('venue.registered');
      venues.set(scopeKey({ organizationId, ...venue }), { enabled: true });
    },
    publish: async value => {
      assert.equal(value.acquisitionComplete, true); assert.equal(value.aggregation.publishable, true);
      events.push(`publish.${value.aggregation.businessDate}`);
      publications.push(structuredClone(value)); time += publicationDelay; onPublish?.(value);
      if (value.aggregation.businessDate === failPublicationDate) throw new Error('Synthetic publication failure');
      successfulDays.add(value.aggregation.businessDate);
      return { status: 'published', businessDate: value.aggregation.businessDate, restaurantGuid: value.aggregation.restaurantGuid,
        reconciliationStatus: 'UNVERIFIED', financialDataChanged: true };
    },
  };
  const state = () => states.get(scopeKey({ organizationId, restaurantGuid }))!;
  const run = (options: ToastSyncOptions = {}) => runToastReportingSync({ venueKey: 'GRANDVIEW', ...options }, db, dependencies);
  return { db, states, venues, organization, restaurant, events, publications, successfulDays, state, run, now,
    setChanged: (days: string[]) => { changed = days.map((day, index) => changedOrder(day, 100 + index)); },
    setSourceOrders: (orders: ToastOrder[]) => { sourceOrders = orders; },
    failAt: (stage: typeof failStage) => { failStage = stage; },
    failDay: (day: string | null) => { failPublicationDate = day; },
    delayPublication: (milliseconds: number) => { publicationDelay = milliseconds; },
    delayAcquisition: (orders: number, refunds: number) => { ordersDelay = orders; refundsDelay = refunds; },
    onPublish: (hook: typeof onPublish) => { onPublish = hook; },
    beforeStateUpdate: (hook: typeof beforeStateUpdate) => { beforeStateUpdate = hook; },
    get modifiedCalls() { return modifiedCalls; },
  };
}

test('Run-level partial failure keeps the full pending window and each completed backfill cursor checkpoint', async () => {
  const f = fixture(); f.setChanged(['2026-12-19', '2026-10-01']); f.failDay('2026-10-01');
  const priorWatermark = f.state().modifiedThroughAt!.toISOString();
  const first = await f.run();
  assert.equal(first.errors, 1); assert.equal(first.results[0].daysPublished, 3);
  assert.equal(f.state().status, 'FAILED'); assert.equal(f.state().leaseToken, null);
  assert.deepEqual(f.state().pendingBusinessDates, ['2026-10-01']);
  assert.equal(f.state().pendingModifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.equal(f.state().modifiedThroughAt!.toISOString(), priorWatermark);
  assert.equal(f.state().backfillCursor!.toISOString().slice(0, 10), '2026-12-18');
  assert.ok(f.events.indexOf('queue.saved') < f.events.indexOf('api.orders.2026-12-21'));
  assert.ok(f.successfulDays.has('2026-12-19'));
  f.failDay(null);
  const retry = await f.run();
  assert.equal(retry.errors, 0); assert.equal(f.modifiedCalls, 1, 'Retry must resume the persisted window.');
  assert.deepEqual(f.state().pendingBusinessDates, []); assert.equal(f.state().pendingModifiedThroughAt, null);
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.ok(f.successfulDays.has('2026-10-01'));
});

test('More than fourteen changed dates drain across bounded runs without losing current-day priority', async () => {
  const f = fixture(); f.setChanged(Array.from({ length: 25 }, (_, index) => `2026-10-${String(index + 1).padStart(2, '0')}`));
  const originalWatermark = f.state().modifiedThroughAt!.toISOString();
  const first = await f.run();
  assert.equal(first.errors, 0); assert.equal(first.results[0].daysPublished, 14);
  assert.equal(first.results[0].watermarkAdvanced, false); assert.ok(f.state().pendingBusinessDates.length > 0);
  assert.equal(f.state().modifiedThroughAt!.toISOString(), originalWatermark);
  assert.deepEqual(f.publications.slice(0, 2).map(value => value.aggregation.businessDate), ['2026-12-21', '2026-12-20']);
  let attempts = 1;
  while (f.state().pendingBusinessDates.length) { assert.ok(++attempts < 6); assert.equal((await f.run()).errors, 0); }
  assert.equal(f.modifiedCalls, 1); assert.equal(f.state().pendingModifiedThroughAt, null);
  for (let index = 1; index <= 25; index++) assert.ok(f.successfulDays.has(`2026-10-${String(index).padStart(2, '0')}`));
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
});

test('An empty affected-date queue still retains its target until mandatory current days succeed', async () => {
  const f = fixture(); f.failDay('2026-12-20');
  await f.run();
  assert.deepEqual(f.state().pendingBusinessDates, []);
  assert.equal(f.state().pendingModifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-19T12:00:00.000Z');
  f.failDay(null); await f.run();
  assert.equal(f.modifiedCalls, 1); assert.equal(f.state().pendingModifiedThroughAt, null);
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
});

test('A separate backfill failure cannot pin an already completed modification window', async () => {
  const f = fixture(); f.failDay('2026-12-19');
  const result = await f.run();
  assert.equal(result.errors, 1); assert.equal(f.state().backfillCursor!.toISOString().slice(0, 10), '2026-12-19');
  assert.equal(f.state().pendingModifiedThroughAt, null);
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.ok(f.events.indexOf('watermark.advanced') < f.events.indexOf('publish.2026-12-19'));
});

test('Manual repair removes successful queued dates without certifying the automatic watermark', async () => {
  const f = fixture(); f.state().pendingBusinessDates = ['2026-10-01'];
  f.state().pendingModifiedThroughAt = new Date('2026-12-20T12:00:00Z');
  const manual = await f.run({ mode: 'backfill', from: '2026-10-01', through: '2026-10-01' });
  assert.equal(manual.errors, 0); assert.deepEqual(f.state().pendingBusinessDates, []);
  assert.equal(f.state().pendingModifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-19T12:00:00.000Z');
  await f.run(); assert.equal(f.modifiedCalls, 0);
  assert.equal(f.state().pendingModifiedThroughAt, null);
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-20T12:00:00.000Z');
});

test('Registered venue owns its lease before provider reads and records provider failures accurately', async () => {
  for (const stage of ['restaurant', 'categories', 'refunds'] as const) {
    const f = fixture(); f.failAt(stage); const priorSuccess = f.state().lastSuccessAt;
    const result = await f.run();
    assert.equal(result.results[0].errorCode, 'API_HTTP'); assert.equal(result.errors, 1);
    assert.ok(f.events.indexOf('state.running') < f.events.indexOf('api.restaurant'));
    assert.equal(f.state().status, 'FAILED'); assert.equal(f.state().lastErrorCode, 'API_HTTP');
    assert.equal(f.state().leaseToken, null); assert.deepEqual(f.state().lastSuccessAt, priorSuccess);
    assert.equal(f.state().lastAttemptAt!.toISOString(), '2026-12-21T12:00:00.000Z');
    assert.equal(f.publications.length, 0); assert.ok(!JSON.stringify(result).includes('secret=unsafe'));
  }
});

test('A lease replaced after publication keeps its queue and cannot be released by the old worker', async () => {
  const f = fixture(); f.setChanged(['2026-12-21']);
  f.onPublish(() => { f.state().leaseToken = 'replacement-worker'; f.state().leaseExpiresAt = new Date(f.now().getTime() + 600_000); });
  const result = await f.run();
  assert.equal(result.results[0].errorCode, 'LEASE_LOST');
  assert.deepEqual(f.state().pendingBusinessDates, ['2026-12-21']);
  assert.equal(f.state().leaseToken, 'replacement-worker'); assert.equal(f.state().status, 'RUNNING');
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-19T12:00:00.000Z');
});

test('Replacing the lease at completion cannot mark the replacement worker succeeded or failed', async () => {
  const f = fixture();
  f.beforeStateUpdate((data, row) => {
    if (data.status === 'SUCCEEDED') { row.leaseToken = 'replacement-at-completion'; row.leaseExpiresAt = new Date(f.now().getTime() + 600_000); }
  });
  const result = await f.run();
  assert.equal(result.results[0].errorCode, 'LEASE_LOST');
  assert.equal(f.state().leaseToken, 'replacement-at-completion'); assert.equal(f.state().status, 'RUNNING');
});

test('Budget exhaustion preserves queue progress and reserves the complete next acquisition/publication unit', async () => {
  const f = fixture(); f.setChanged(['2026-12-19', '2026-10-01']); f.delayPublication(60_000);
  const first = await f.run();
  assert.equal(first.results[0].errorCode, 'TIME_BUDGET'); assert.equal(first.results[0].daysPublished, 2);
  assert.ok(!f.events.includes('api.orders.2026-12-19'));
  assert.deepEqual(f.state().pendingBusinessDates, ['2026-10-01', '2026-12-19']);
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-19T12:00:00.000Z');
  f.delayPublication(0); assert.equal((await f.run()).errors, 0);
  assert.equal(f.modifiedCalls, 1); assert.deepEqual(f.state().pendingBusinessDates, []);
});

test('Toast onboarding date limits acquisition while preserving configured history and dashboard denominator inputs', async () => {
  const f = fixture(); f.restaurant.general.firstBusinessDate = 20261220;
  assert.equal(toastAcquisitionFloor('2025-01-01', f.restaurant), '2026-12-20');
  const result = await f.run();
  assert.equal(result.errors, 0);
  assert.deepEqual(f.publications.map(value => value.aggregation.businessDate), ['2026-12-21', '2026-12-20']);
  assert.ok(f.publications.every(value => value.venue.historyStart === '2025-01-01'));
  assert.equal(f.state().backfillCursor!.toISOString().slice(0, 10), '2026-12-19');
});

test('Busy or ineligible tenants perform no provider reads and never overwrite another active lease', async () => {
  const busy = fixture(); busy.state().status = 'RUNNING'; busy.state().leaseToken = 'other-worker';
  busy.state().leaseExpiresAt = new Date(busy.now().getTime() + 60_000);
  assert.equal((await busy.run()).results[0].status, 'busy');
  assert.ok(!busy.events.some(event => event.startsWith('api.'))); assert.equal(busy.state().leaseToken, 'other-worker');
  for (const existing of [true, false]) {
    const f = fixture(); f.organization.active = false;
    if (!existing) f.venues.delete(scopeKey({ organizationId, restaurantGuid }));
    assert.equal((await f.run()).results[0].errorCode, 'ORGANIZATION_INELIGIBLE');
    assert.ok(!f.events.some(event => event.startsWith('api.')));
  }
});

test('A setup-budget failure is recorded without overwriting an equally recent completed attempt', async () => {
  const f = fixture();
  const result = await f.run({ timeBudgetMs: 10_000 });
  assert.equal(result.results[0].errorCode, 'TIME_BUDGET');
  assert.equal(f.state().status, 'FAILED'); assert.equal(f.state().lastErrorCode, 'TIME_BUDGET');
  assert.equal(f.state().lastAttemptAt!.toISOString(), f.now().toISOString());
  assert.ok(!f.events.some(event => event.startsWith('api.')));
  const completed = fixture(); completed.state().lastAttemptAt = completed.now(); completed.state().lastSuccessAt = completed.now();
  await completed.run({ timeBudgetMs: 10_000 });
  assert.equal(completed.state().status, 'SUCCEEDED'); assert.equal(completed.state().lastErrorCode, null);
});

test('New venue bootstrap verifies the restaurant before registering and acquiring its first lease', async () => {
  const f = fixture(); f.venues.delete(scopeKey({ organizationId, restaurantGuid }));
  f.states.delete(scopeKey({ organizationId, restaurantGuid }));
  assert.equal((await f.run()).errors, 0);
  assert.ok(f.events.indexOf('api.restaurant') < f.events.indexOf('venue.registered'));
  assert.ok(f.events.indexOf('venue.registered') < f.events.indexOf('state.running'));
  assert.ok(f.events.indexOf('state.running') < f.events.indexOf('api.categories'));
  assert.equal(f.state().modifiedThroughAt!.toISOString(), '2026-12-21T12:00:00.000Z');
});

test('Acquisition captures both source-call timestamps and excludes scheduled future orders using fetchedAt', async () => {
  const f = fixture(); f.delayAcquisition(5_000, 7_000);
  const order = changedOrder('2026-12-21', 999); order.promisedDate = '2026-12-21T18:00:00Z';
  order.numberOfGuests = 1;
  order.checks = [{ guid: '00000000-0000-4000-8000-000000000998', amount: '10', voided: false, deleted: false,
    appliedServiceCharges: [], payments: [], selections: [{ guid: '00000000-0000-4000-8000-000000000997',
      quantity: '1', price: '10', preDiscountPrice: '10', salesCategory: null, voided: false, deferred: false, modifiers: [] }] }];
  f.setSourceOrders([order]);
  assert.equal((await f.run()).errors, 0);
  const first = f.publications[0];
  assert.equal(first.fetchedAt.getTime() - first.requestedAt.getTime(), 12_000);
  assert.equal(first.aggregation.totals.netSales, '0.0000');
  assert.ok(first.aggregation.observations.some(value => value.code === 'FUTURE_ORDER_EXCLUDED'));
  assert.equal(first.coverageStatus, 'PROVISIONAL');
});
