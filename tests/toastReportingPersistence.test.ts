import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  PrismaClient, ToastHospitalityCategory, ToastHospitalityCategorySales,
  ToastHospitalityDay, ToastHospitalityVenue,
} from '@prisma/client';
import { TOAST_REPORTING_ORGANIZATION_ID, type ToastReportingVenueConfig } from '../lib/toastReporting/config';
import { aggregateToastBusinessDay } from '../lib/toastReporting/aggregation';
import {
  publishToastReportingDay, registerToastReportingVenue, toastReportingLockKey,
  type ToastReportingPublicationInput,
} from '../lib/toastReporting/persistence';
import { UNCATEGORIZED_CATEGORY_KEY, type ToastCategoryTotal, type ToastDayAggregation,
  type ToastOrder, type ToastReportingGroup, type ToastRestaurant } from '../lib/toastReporting/types';

// Every identity and amount in this file is synthetic.
const organizationId = TOAST_REPORTING_ORGANIZATION_ID;
const restaurantGuid = '00000000-0000-4000-8000-000000000001';
const secondRestaurantGuid = '00000000-0000-4000-8000-000000000002';
const wineGuid = '00000000-0000-4000-8000-000000000101';
const shopGuid = '00000000-0000-4000-8000-000000000102';
const extraGuid = '00000000-0000-4000-8000-000000000103';
const leaseToken = 'synthetic-lease-token';
const venue: ToastReportingVenueConfig = {
  venueKey: 'GRANDVIEW', restaurantGuid, name: 'Example venue',
  expectedRestaurantName: 'Example restaurant', historyStart: '2025-01-01',
};
const restaurant: ToastRestaurant = {
  guid: restaurantGuid,
  general: { name: 'Example restaurant', timeZone: 'America/New_York', closeoutHour: 4,
    currencyCode: 'USD', firstBusinessDate: 20250101, archived: false },
};
type Scope = { organizationId: string; restaurantGuid: string };
type DayScope = Scope & { businessDate: Date };
type CategoryScope = Scope & { categoryGuid: string };
type MoneyField = 'grossSales' | 'discounts' | 'netBeforeRefunds' | 'refunds' | 'netSales'
  | 'serviceCharges' | 'serviceChargeRefunds' | 'customRefunds' | 'controlDifference' | 'unallocatedNetSales' | 'tax' | 'tips';
type Day = Omit<ToastHospitalityDay, MoneyField> & Record<MoneyField, string | null>;
type Sales = Omit<ToastHospitalityCategorySales, 'quantity' | 'grossSales' | 'discounts' | 'netBeforeRefunds' | 'refunds' | 'netSales'> & {
  quantity: string | null; grossSales: string; discounts: string; netBeforeRefunds: string; refunds: string; netSales: string;
};
const scopeKey = (key: Scope) => JSON.stringify([key.organizationId, key.restaurantGuid]);
const dayKey = (key: DayScope) => JSON.stringify([key.organizationId, key.restaurantGuid, key.businessDate.toISOString()]);
const categoryKey = (key: CategoryScope) => JSON.stringify([key.organizationId, key.restaurantGuid, key.categoryGuid]);
const saleKey = (key: DayScope & CategoryScope) => JSON.stringify([dayKey(key), key.categoryGuid]);
const sameScope = (row: Scope, key: Scope) => row.organizationId === key.organizationId && row.restaurantGuid === key.restaurantGuid;
const sameDay = (row: DayScope, key: DayScope) => sameScope(row, key) && row.businessDate.getTime() === key.businessDate.getTime();

function fixture() {
  const venues = new Map<string, ToastHospitalityVenue>();
  const categories = new Map<string, ToastHospitalityCategory>();
  const days = new Map<string, Day>();
  const sales = new Map<string, Sales>();
  const leases = new Map<string, { status: string; leaseToken: string; leaseExpiresAt: Date }>();
  for (const guid of [restaurantGuid, secondRestaurantGuid]) leases.set(scopeKey({ organizationId, restaurantGuid: guid }), {
    status: 'RUNNING', leaseToken, leaseExpiresAt: new Date(Date.now() + 600_000),
  });
  const organization = { id: organizationId, active: true, accountStatus: 'ACTIVE', enabledStates: ['OH'] };
  const events: string[] = [];
  let failSalesInsertion = false;
  let expireAtCommit = false;
  let leaseReads = 0;
  const tx = {
    organization: { findUnique: async ({ where }: { where: { id: string } }) => {
      assert.equal(where.id, organizationId); events.push('organization.read'); return organization;
    } },
    $executeRaw: async (_strings: TemplateStringsArray, key: string) => {
      assert.ok(key.startsWith(`toast-reporting:${organizationId}:`)); events.push('lock'); return 1;
    },
    toastHospitalityVenue: {
      findUnique: async ({ where }: { where: { organizationId_restaurantGuid: Scope } }) => venues.get(scopeKey(where.organizationId_restaurantGuid)) ?? null,
      create: async ({ data }: { data: Omit<ToastHospitalityVenue, 'createdAt' | 'updatedAt'> }) => {
        events.push('venue.create');
        assert.ok(!venues.has(scopeKey(data)));
        assert.ok(![...venues.values()].some(row => row.organizationId === data.organizationId && row.venueKey === data.venueKey));
        const row = { ...data, createdAt: new Date(), updatedAt: new Date() }; venues.set(scopeKey(row), row); return row;
      },
    },
    toastHospitalitySyncState: { findUnique: async ({ where }: { where: { organizationId_restaurantGuid: Scope } }) => {
      events.push('lease.read'); leaseReads++;
      const row = leases.get(scopeKey(where.organizationId_restaurantGuid));
      return expireAtCommit && leaseReads % 2 === 0 && row ? { ...row, leaseExpiresAt: new Date(0) } : row ?? null;
    } },
    toastHospitalityDay: {
      findUnique: async ({ where }: { where: { organizationId_restaurantGuid_businessDate: DayScope } }) => {
        events.push('day.read'); return days.get(dayKey(where.organizationId_restaurantGuid_businessDate)) ?? null;
      },
      upsert: async ({ where, create, update }: {
        where: { organizationId_restaurantGuid_businessDate: DayScope }; create: Day; update: Partial<Day>;
      }) => {
        events.push('day.upsert');
        const key = dayKey(where.organizationId_restaurantGuid_businessDate);
        const prior = days.get(key); const row = prior ? { ...prior, ...update } : { ...create };
        days.set(key, row); return row;
      },
    },
    toastHospitalityCategory: {
      findMany: async ({ where }: { where: Scope & { categoryGuid: { in: string[] } } }) => {
        events.push('category.read'); return [...categories.values()].filter(row => sameScope(row, where) && where.categoryGuid.in.includes(row.categoryGuid));
      },
      create: async ({ data }: { data: Omit<ToastHospitalityCategory, 'createdAt' | 'updatedAt'> }) => {
        events.push('category.create'); assert.ok(!categories.has(categoryKey(data)));
        const row = { ...data, createdAt: new Date(), updatedAt: new Date() }; categories.set(categoryKey(row), row); return row;
      },
    },
    toastHospitalityCategorySales: {
      findMany: async ({ where }: { where: DayScope }) => [...sales.values()].filter(row => sameDay(row, where)),
      deleteMany: async ({ where }: { where: DayScope }) => {
        events.push('sales.delete'); let count = 0;
        for (const [key, row] of sales) if (sameDay(row, where)) { sales.delete(key); count++; }
        return { count };
      },
      createMany: async ({ data }: { data: Sales[] }) => {
        events.push('sales.create');
        if (failSalesInsertion) throw new Error('Synthetic write failure');
        for (const row of data) {
          assert.ok(days.has(dayKey(row)), 'The day must exist before category rows are inserted.');
          assert.ok(categories.has(categoryKey(row)), 'Each sale must retain its category foreign key.');
          assert.ok(!sales.has(saleKey(row)), 'Replacement cannot duplicate a category.');
          sales.set(saleKey(row), { ...row });
        }
        return { count: data.length };
      },
    },
  };
  function copy<T>(map: Map<string, T>) { return new Map([...map].map(([key, value]) => [key, structuredClone(value)])); }
  function restore<T>(target: Map<string, T>, snapshot: Map<string, T>) {
    target.clear(); for (const [key, value] of snapshot) target.set(key, value);
  }
  const db = { $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => {
    events.push('transaction.begin'); leaseReads = 0;
    const before = { venues: copy(venues), categories: copy(categories), days: copy(days), sales: copy(sales) };
    try { const result = await callback(tx); events.push('transaction.commit'); return result; }
    catch (error) {
      restore(venues, before.venues); restore(categories, before.categories); restore(days, before.days); restore(sales, before.sales);
      events.push('transaction.rollback'); throw error;
    }
  } } as unknown as PrismaClient;
  const day = (date = '2026-12-19', guid = restaurantGuid) => days.get(dayKey({ organizationId, restaurantGuid: guid, businessDate: new Date(`${date}T00:00:00Z`) }))!;
  return { db, venues, categories, days, sales, leases, organization, events, day,
    failSales: () => { failSalesInsertion = true; }, expireBeforeCommit: () => { expireAtCommit = true; } };
}

function category(overrides: Partial<ToastCategoryTotal> = {}): ToastCategoryTotal {
  return { categoryGuid: wineGuid, categoryKey: wineGuid, categoryName: 'Wine', sourceKind: 'SALES_CATEGORY', groupName: 'BAR',
    grossSales: '100.0000', discounts: '10.0000', netBeforeRefunds: '90.0000', refunds: '0.0000', netSales: '90.0000', quantity: '2.0000', ...overrides };
}
function aggregation(): ToastDayAggregation {
  return { restaurantGuid, businessDate: '2026-12-19', publishable: true, observations: [], categories: [category(), category({
    categoryGuid: shopGuid, categoryKey: shopGuid, categoryName: 'Spirit Shop Bottles', groupName: 'SPIRIT_SHOP',
    grossSales: '20.0000', discounts: '0.0000', netBeforeRefunds: '20.0000', netSales: '20.0000', quantity: '1.0000',
  })], totals: { validOrderCount: 3, checkCount: 3, guestCount: 4, grossSales: '120.0000', discounts: '10.0000',
    netBeforeRefunds: '110.0000', refunds: '0.0000', netSales: '110.0000', serviceCharges: '0.0000',
    serviceChargeRefunds: '0.0000', customRefunds: '0.0000', controlDifference: '0.0000', unallocated: '0.0000' } };
}
function input(overrides: Partial<ToastReportingPublicationInput> = {}): ToastReportingPublicationInput {
  return { venue: structuredClone(venue), restaurant: structuredClone(restaurant), aggregation: aggregation(),
    requestedAt: new Date('2026-12-20T18:00:00Z'), fetchedAt: new Date('2026-12-20T18:01:00Z'),
    sourceUpdatedAt: new Date('2026-12-20T17:59:00Z'), requestId: 'synthetic-request-1',
    acquisitionComplete: true, coverageStatus: 'COMPLETE', leaseToken, ...overrides };
}
function later(): ToastReportingPublicationInput {
  return input({ requestedAt: new Date('2026-12-20T19:00:00Z'), fetchedAt: new Date('2026-12-20T19:01:00Z'), requestId: 'synthetic-request-2' });
}
function certify(row: Day) {
  row.reconciliationStatus = 'VERIFIED'; row.reconciledAt = new Date('2026-12-20T18:30:00Z');
  row.reconciliationReference = 'Synthetic independent report comparison';
}
async function registered() {
  const f = fixture(); await registerToastReportingVenue(venue, restaurant, f.db); f.events.length = 0; return f;
}

test('Toast registration checks fixed tenant, API identity and immutable venue configuration', async () => {
  const f = fixture();
  const wrong = structuredClone(restaurant); wrong.guid = secondRestaurantGuid;
  await assert.rejects(registerToastReportingVenue(venue, wrong, f.db), /identity/);
  wrong.guid = restaurantGuid; wrong.general.currencyCode = 'CAD';
  await assert.rejects(registerToastReportingVenue(venue, wrong, f.db), /currency/);
  f.organization.id = 'foreign-organization';
  await assert.rejects(registerToastReportingVenue(venue, restaurant, f.db), /eligible Echo/);
  f.organization.id = organizationId;
  await registerToastReportingVenue(venue, restaurant, f.db);
  await registerToastReportingVenue(venue, restaurant, f.db);
  assert.equal(f.venues.size, 1);
  assert.equal([...f.venues.values()][0].enabled, true);
  const changed = structuredClone(restaurant); changed.general.closeoutHour = 5;
  await assert.rejects(registerToastReportingVenue(venue, changed, f.db), /needs review/);
  [...f.venues.values()][0].enabled = false;
  await assert.rejects(registerToastReportingVenue(venue, restaurant, f.db), /needs review/);
  assert.equal([...f.venues.values()][0].enabled, false);
  assert.equal(toastReportingLockKey(restaurantGuid), `toast-reporting:${organizationId}:${restaurantGuid}`);
});

test('Toast publication keeps real acquisition times, source IDs, unknown tax/tips and transaction boundaries', async () => {
  const f = await registered(); const publication = input();
  const result = await publishToastReportingDay(publication, f.db);
  assert.equal(result.status, 'published'); assert.equal(result.reconciliationStatus, 'UNVERIFIED');
  assert.equal(f.day().requestId, publication.requestId);
  assert.deepEqual(f.day().requestedAt, publication.requestedAt);
  assert.deepEqual(f.day().fetchedAt, publication.fetchedAt);
  assert.deepEqual(f.day().sourceUpdatedAt, publication.sourceUpdatedAt);
  assert.equal(f.day().tax, null); assert.equal(f.day().tips, null);
  assert.equal(f.sales.size, 2); assert.equal(f.day().netSales, '110.0000');
  assert.deepEqual([...f.categories.values()].map(row => [row.categoryGuid, row.reportingGroup]), [[wineGuid, 'BAR'], [shopGuid, 'SPIRIT_SHOP']]);
  assert.ok(f.events.indexOf('lock') < f.events.indexOf('day.read'));
  assert.ok(f.events.indexOf('day.upsert') < f.events.indexOf('sales.delete'));
  assert.equal(f.events.at(-1), 'transaction.commit');
  assert.equal(f.events.filter(value => value === 'lease.read').length, 2);
});

test('An older slow request and exact replay cannot replace newer data or touch shared categories', async () => {
  const f = await registered(); await publishToastReportingDay(later(), f.db); certify(f.day());
  const before = structuredClone([...f.days]);
  const old = input({ fetchedAt: new Date('2026-12-20T20:00:00Z') });
  old.aggregation.categories[0].categoryGuid = extraGuid; old.aggregation.categories[0].categoryKey = extraGuid;
  f.events.length = 0;
  const result = await publishToastReportingDay(old, f.db);
  assert.equal(result.status, 'stale'); assert.equal(result.reconciliationStatus, 'VERIFIED');
  assert.deepEqual([...f.days], before); assert.equal(f.categories.size, 2);
  assert.ok(!f.events.includes('category.read')); assert.ok(!f.events.includes('sales.delete'));
  assert.equal((await publishToastReportingDay(later(), f.db)).status, 'stale');
  const tiedDifferentRequest = later(); tiedDifferentRequest.requestId = 'different-request-same-millisecond';
  tiedDifferentRequest.fetchedAt = new Date('2026-12-20T20:00:00Z');
  assert.equal((await publishToastReportingDay(tiedDifferentRequest, f.db)).status, 'stale');
});

test('Unchanged financials retain independent reconciliation despite new fetch times and source labels', async () => {
  const f = await registered(); await publishToastReportingDay(input(), f.db); certify(f.day());
  const reference = f.day().reconciliationReference; const reconciledAt = f.day().reconciledAt;
  const changed = later(); changed.aggregation.categories.reverse();
  changed.aggregation.categories[1].categoryName = 'Wine renamed';
  changed.aggregation.categories[1].grossSales = '100';
  const result = await publishToastReportingDay(changed, f.db);
  assert.equal(result.financialDataChanged, false); assert.equal(result.reconciliationStatus, 'VERIFIED');
  assert.equal(f.day().reconciliationReference, reference); assert.deepEqual(f.day().reconciledAt, reconciledAt);
  assert.equal(f.categories.get(categoryKey({ organizationId, restaurantGuid, categoryGuid: wineGuid }))!.name, 'Wine');
  assert.equal([...f.sales.values()].find(row => row.categoryGuid === wineGuid)!.categoryName, 'Wine renamed');
});

test('Category redistribution, count changes and unknown quantity invalidate prior reconciliation', async () => {
  for (const mutate of [
    (value: ToastReportingPublicationInput) => {
      Object.assign(value.aggregation.categories[0], { grossSales: '101', netBeforeRefunds: '91', netSales: '91' });
      Object.assign(value.aggregation.categories[1], { grossSales: '19', netBeforeRefunds: '19', netSales: '19' });
    },
    (value: ToastReportingPublicationInput) => { value.aggregation.totals.guestCount = null; },
    (value: ToastReportingPublicationInput) => { value.aggregation.categories[0].quantity = null; },
  ]) {
    const f = await registered(); await publishToastReportingDay(input(), f.db); certify(f.day());
    const changed = later(); mutate(changed);
    const result = await publishToastReportingDay(changed, f.db);
    assert.equal(result.financialDataChanged, true); assert.equal(f.day().netSales, '110.0000');
    assert.equal(f.day().reconciliationStatus, 'UNVERIFIED'); assert.equal(f.day().reconciledAt, null);
    assert.equal(f.day().reconciliationReference, null);
  }
});

test('Failed row replacement rolls back day, deleted categories and newly discovered mappings', async () => {
  const f = await registered(); await publishToastReportingDay(input(), f.db); certify(f.day());
  const before = structuredClone({ days: [...f.days], categories: [...f.categories], sales: [...f.sales] });
  const changed = later(); changed.aggregation.categories[0].categoryGuid = extraGuid;
  changed.aggregation.categories[0].categoryKey = extraGuid;
  f.failSales();
  await assert.rejects(publishToastReportingDay(changed, f.db), /Synthetic write failure/);
  assert.deepEqual({ days: [...f.days], categories: [...f.categories], sales: [...f.sales] }, before);
  assert.equal(f.events.at(-1), 'transaction.rollback');
});

test('Lease loss and expiry fence publication at entry and before commit', async () => {
  for (const change of ['missing', 'expired', 'replaced', 'not-running', 'expires-during-write']) {
    const f = await registered(); await publishToastReportingDay(input(), f.db);
    const before = structuredClone({ days: [...f.days], sales: [...f.sales] });
    const key = scopeKey({ organizationId, restaurantGuid }); const lease = f.leases.get(key)!;
    if (change === 'missing') f.leases.delete(key);
    else if (change === 'expired') lease.leaseExpiresAt = new Date(0);
    else if (change === 'replaced') lease.leaseToken = 'different-token';
    else if (change === 'not-running') lease.status = 'SUCCEEDED';
    else f.expireBeforeCommit();
    await assert.rejects(publishToastReportingDay(later(), f.db), /lease/);
    assert.deepEqual({ days: [...f.days], sales: [...f.sales] }, before);
  }
});

test('Existing reviewed mappings survive new names and proposed groups; Wine To-Go conflicts fail closed', async () => {
  const f = await registered(); await publishToastReportingDay(input(), f.db);
  const mapping = f.categories.get(categoryKey({ organizationId, restaurantGuid, categoryGuid: wineGuid }))!;
  mapping.reportingGroup = 'OTHER';
  const changed = later(); changed.aggregation.categories[0].groupName = 'BAR';
  changed.aggregation.categories[0].categoryName = 'Unfamiliar new label';
  await publishToastReportingDay(changed, f.db);
  assert.equal(f.categories.get(categoryKey(mapping))!.reportingGroup, 'OTHER');
  const conflict = input({ requestedAt: new Date('2026-12-20T20:00:00Z'), fetchedAt: new Date('2026-12-20T20:01:00Z'), requestId: 'synthetic-request-3' });
  conflict.aggregation.categories[0].categoryName = 'Wine To-Go';
  await assert.rejects(publishToastReportingDay(conflict, f.db), /mapping needs review/);
  assert.equal(f.day().requestId, 'synthetic-request-2');
  const fresh = await registered(); const newCategory = input();
  newCategory.aggregation.categories[0].categoryName = 'Wine To-Go';
  newCategory.aggregation.categories[0].groupName = 'BAR';
  newCategory.aggregation.categories[1].categoryName = 'Unfamiliar category';
  await publishToastReportingDay(newCategory, fresh.db);
  assert.equal(fresh.categories.get(categoryKey({ organizationId, restaurantGuid, categoryGuid: wineGuid }))!.reportingGroup, 'SPIRIT_SHOP');
  assert.equal(fresh.categories.get(categoryKey({ organizationId, restaurantGuid, categoryGuid: shopGuid }))!.reportingGroup, 'UNMAPPED');
});

test('Approved uncategorized Bar mapping remains publishable after loading the next run’s stored mappings', async () => {
  const f = await registered();
  const order: ToastOrder = {
    guid: '00000000-0000-4000-8000-000000000201', businessDate: 20261219,
    modifiedDate: '2026-12-20T17:59:00Z', voided: false, deleted: false, numberOfGuests: 1,
    checks: [{ guid: '00000000-0000-4000-8000-000000000202', amount: '10', voided: false, deleted: false,
      appliedServiceCharges: [], payments: [], selections: [{ guid: '00000000-0000-4000-8000-000000000203',
        salesCategory: null, quantity: '1', preDiscountPrice: '10', price: '10', voided: false, deferred: false, modifiers: [] }] }],
  };
  const first = input();
  first.aggregation = aggregateToastBusinessDay({ restaurantGuid, businessDate: '2026-12-19', orders: [order],
    categories: [], categoryGroups: { [UNCATEGORIZED_CATEGORY_KEY]: 'BAR' }, asOf: first.fetchedAt });
  assert.equal(first.aggregation.publishable, true);
  await publishToastReportingDay(first, f.db);
  const storedGroups = Object.fromEntries([...f.categories.values()].map(row =>
    [row.categoryGuid, row.reportingGroup as ToastReportingGroup]));
  assert.equal(storedGroups[UNCATEGORIZED_CATEGORY_KEY], 'BAR');
  const next = later();
  next.aggregation = aggregateToastBusinessDay({ restaurantGuid, businessDate: '2026-12-19', orders: [order],
    categories: [], categoryGroups: { [UNCATEGORIZED_CATEGORY_KEY]: 'BAR', ...storedGroups }, asOf: next.fetchedAt });
  assert.equal(next.aggregation.publishable, true);
  assert.equal((await publishToastReportingDay(next, f.db)).status, 'published');
  assert.equal(f.categories.size, 1);
  assert.equal([...f.categories.values()][0].reportingGroup, 'BAR');
  assert.equal(f.day().netSales, '10.0000');
});

test('Incomplete, inconsistent, unsupported and mismatched acquisitions never replace last-good data', async () => {
  const mutations: Array<(value: ToastReportingPublicationInput) => void> = [
    value => { value.aggregation.publishable = false; },
    value => { Object.assign(value, { acquisitionComplete: false }); },
    value => { value.aggregation.observations.push({ code: 'UNSUPPORTED', severity: 'error', message: 'Synthetic unsupported data' }); },
    value => { value.aggregation.restaurantGuid = secondRestaurantGuid; },
    value => { value.aggregation.totals.controlDifference = '0.01'; },
    value => { value.aggregation.totals.unallocated = '1'; },
    value => { value.aggregation.categories[0].grossSales = '100.00001'; },
    value => { value.aggregation.categories[0].quantity = '-1'; },
    value => { value.aggregation.categories[1].categoryGuid = wineGuid; value.aggregation.categories[1].categoryKey = wineGuid; },
    value => { value.aggregation.categories[0].categoryKey = extraGuid; },
    value => { value.aggregation.totals.guestCount = 1.5; },
    value => { value.aggregation.totals.netSales = '0'; },
    value => { value.requestedAt = new Date('2026-12-20T20:00:00Z'); },
    value => { value.aggregation.businessDate = '2026-12-20'; },
    value => { value.aggregation.businessDate = '2025-02-30'; },
  ];
  for (const mutate of mutations) {
    const f = await registered(); await publishToastReportingDay(input(), f.db);
    const before = structuredClone({ days: [...f.days], sales: [...f.sales], categories: [...f.categories] });
    const invalid = later(); mutate(invalid);
    await assert.rejects(publishToastReportingDay(invalid, f.db));
    assert.deepEqual({ days: [...f.days], sales: [...f.sales], categories: [...f.categories] }, before);
  }
});

test('Verified complete empty acquisition publishes zero; unknown guests and absent days remain unknown', async () => {
  const f = await registered(); const empty = input(); empty.aggregation.categories = [];
  empty.aggregation.totals = { validOrderCount: 0, checkCount: 0, guestCount: null, grossSales: '0', discounts: '0', netBeforeRefunds: '0',
    refunds: '0', netSales: '0', serviceCharges: '0', serviceChargeRefunds: '0', customRefunds: '0', controlDifference: '0', unallocated: '0' };
  await publishToastReportingDay(empty, f.db);
  assert.equal(f.day().netSales, '0.0000'); assert.equal(f.day().guestCount, null); assert.equal(f.sales.size, 0);
  assert.equal(f.day('2026-12-18'), undefined); assert.equal(f.day('2026-12-19', secondRestaurantGuid), undefined);
  const current = later(); current.aggregation.businessDate = '2026-12-20'; current.coverageStatus = 'PROVISIONAL';
  await publishToastReportingDay(current, f.db);
  assert.equal(f.day('2026-12-20').coverageStatus, 'PROVISIONAL');
  assert.equal(f.day('2026-12-19').netSales, '0.0000');
});

test('Replacing a day leaves other dates and the second venue untouched', async () => {
  const f = await registered(); await publishToastReportingDay(input(), f.db);
  const historical = input(); historical.aggregation.businessDate = '2026-12-18';
  await publishToastReportingDay(historical, f.db);
  const second = input(); second.venue = { ...venue, venueKey: 'ON_THE_VINE', restaurantGuid: secondRestaurantGuid };
  second.restaurant.guid = secondRestaurantGuid; second.aggregation.restaurantGuid = secondRestaurantGuid;
  await registerToastReportingVenue(second.venue, second.restaurant, f.db);
  await publishToastReportingDay(second, f.db);
  const otherDays = () => [...f.days.values()].filter(row => row.restaurantGuid === secondRestaurantGuid
    || row.businessDate.toISOString().slice(0, 10) === '2026-12-18');
  const otherSales = () => [...f.sales.values()].filter(row => row.restaurantGuid === secondRestaurantGuid
    || row.businessDate.toISOString().slice(0, 10) === '2026-12-18');
  const before = structuredClone({ days: otherDays(), sales: otherSales() });
  const changed = later(); changed.aggregation.categories[0].quantity = null;
  await publishToastReportingDay(changed, f.db);
  assert.deepEqual({ days: otherDays(), sales: otherSales() }, before);
  assert.equal(f.days.size, 3); assert.equal(f.sales.size, 6);
});

test('Service charges and custom refunds persist distinct source categories without balancing unexplained revenue', async () => {
  const f = await registered(); const adjusted = input();
  adjusted.aggregation.categories.push(category({ categoryGuid: null, categoryKey: '__SERVICE_CHARGES__', categoryName: 'Service Charges',
    sourceKind: 'SERVICE_CHARGES', groupName: 'OTHER', grossSales: '3', discounts: '0', netBeforeRefunds: '3', refunds: '0', netSales: '3', quantity: null }),
  category({ categoryGuid: null, categoryKey: '__CUSTOM_REFUNDS__', categoryName: 'Custom Amount Refunds', sourceKind: 'CUSTOM_REFUNDS',
    groupName: 'OTHER', grossSales: '0', discounts: '0', netBeforeRefunds: '0', refunds: '2', netSales: '-2', quantity: null }));
  Object.assign(adjusted.aggregation.totals, { serviceCharges: '3', customRefunds: '2', refunds: '2', netBeforeRefunds: '113', netSales: '111' });
  await publishToastReportingDay(adjusted, f.db);
  assert.equal(f.day().grossSales, '120.0000'); assert.equal(f.day().netSales, '111.0000');
  assert.equal(f.day().unallocatedNetSales, '0.0000');
  const adjustments = [...f.categories.values()].filter(row => row.sourceKind !== 'SALES_CATEGORY');
  assert.deepEqual(adjustments.map(row => row.reportingGroup), ['OTHER', 'OTHER']);
  assert.equal([...f.sales.values()].find(row => row.categoryGuid === '__CUSTOM_REFUNDS__')!.netSales, '-2.0000');
});

test('Inactive, suspended and non-Ohio tenants cannot publish existing data', async () => {
  for (const mutate of [
    (value: ReturnType<typeof fixture>) => { value.organization.active = false; },
    (value: ReturnType<typeof fixture>) => { value.organization.accountStatus = 'SUSPENDED'; },
    (value: ReturnType<typeof fixture>) => { value.organization.accountStatus = 'CANCELLED'; },
    (value: ReturnType<typeof fixture>) => { value.organization.enabledStates = ['KY']; },
  ]) {
    const f = await registered(); await publishToastReportingDay(input(), f.db); const before = structuredClone([...f.days]);
    mutate(f); await assert.rejects(publishToastReportingDay(later(), f.db), /eligible Echo/);
    assert.deepEqual([...f.days], before);
  }
});
