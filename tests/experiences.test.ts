import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExperienceReport } from '../app/analytics/experiences/ExperienceReport';
import { AnalyticsNavigation } from '../app/analytics/AnalyticsNavigation';
import { getInsightsNavigationItems } from '../lib/analytics/reports';
import { POST } from '../app/api/cron/experiences/route';
import { latestExperienceReport, publishExperienceReport } from '../lib/experiences/service';
import { assign, mappingSchema, readSchedule, resolveGuideServers } from '../lib/experiences/guides';
import { createToastReportingClient } from '../lib/toastReporting/api';
import { attribute, categoryMap } from '../lib/experiences/attribution';
import {
  batches,
  parseSessions,
  readEvents,
  validateReport,
  ticketData,
} from '../lib/experiences/eventbrite';
import {
  buildSnapshot,
  emptySales,
  easternDay,
  plan,
  schema,
  summarize,
  type Session,
  type Evidence,
} from '../lib/experiences/model';
import { paceOrderReads, readAttributedSales, toastOptions } from '../lib/experiences/providers';
import { toastOrderSchema, type ToastSelection } from '../lib/toastReporting/types';

const today = '2026-12-23';
const sources = { source: 'snapshot' as const, toast: false, schedule: true };
const day = '2026-11-14';
const ticket = (name: string, quantity_sold: number, quantity_total = 10, hidden = false) => ({
  name,
  quantity_sold,
  quantity_total,
  hidden,
});
const event = (id = '1', series_id = '513424726177', date = day) => ({
  id,
  series_id,
  status: 'completed',
  name: { text: 'Distillery Tour' },
  capacity: 10,
  start: { local: date + 'T17:30:00', timezone: 'America/New_York' },
  end: { local: date + 'T18:30:00' },
  ticket_classes: [ticket('General Admission', 3), ticket('I Already Have a Tour Pass', 6)],
});
const session = parseSessions([event()]).rows[0];
const publicEvent = {
  ...event('2', '764916374467'),
  ticket_classes: [
    ticket('General Admission', 6),
    ticket('Companion Pass', 3, 3),
    ticket('*archived ticket type*', 2, 2, true),
  ],
};
const byob = parseSessions([publicEvent]).rows[0];
const report = {
  event_ids: ['1'],
  totals: { quantity: 9, net: '29.50', fees: '1.50', gross: '31', currency: 'USD' },
};

test('tour pass holders share tour capacity, companions and archived tickets do not occupy bottling spots', () => {
  assert.deepEqual([session.seats, session.capacity, session.passes], [9, 10, 6]);
  assert.deepEqual(
    [byob.tickets, byob.seats, byob.capacity, byob.companions, byob.archived],
    [11, 6, 10, 3, 2],
  );
  const noSales = { ...byob, id: '3', seats: 0, companions: 0, archived: 0, tickets: 0 };
  const total = summarize([byob, noSales], [{ ids: ['2', '3'], net: 10000 }], new Map());
  assert.deepEqual(
    [total.booked, total.sessions, total.net, total.capacity, total.byDay[6].seats],
    [1, 2, 10000, 20, 6],
  );
  assert.equal(summarize([], [], new Map()).net, null);
  assert.equal(summarize([noSales], [{ ids: ['3'], net: 0 }], new Map()).net, 0);
});

test('closed sales reports reconcile IDs, quantities, currency, gross less fees and batch coverage', () => {
  assert.deepEqual(validateReport([session], report), { ids: ['1'], net: 2950 });
  for (const invalid of [{ net: '29.49' }, { currency: 'CAD' }, { quantity: 8 }, { fees: '1.501' }])
    assert.throws(() => validateReport([session], { ...report, totals: { ...report.totals, ...invalid } }));
  assert.throws(() => validateReport([session], { ...report, event_ids: ['2'] }));
  assert.throws(() => summarize([session], [], new Map()), /Missing/);
  assert.throws(() => summarize([session], [{ ids: ['1', '2'], net: 15 }], new Map()), /Mismatched/);
  assert.throws(() => parseSessions([event('9', '999')]), /Unclassified/);
  assert.throws(() => parseSessions([event(), event()]), /Duplicate/);
  assert.throws(() => parseSessions([{ ...event(), capacity: 8 }]), /capacity/);
  assert.equal(parseSessions([{ ...event(), status: 'canceled' }]).rows.length, 0);
});
test('pagination fails closed and upcoming hidden inventory is flagged', async () => {
  const range = plan(today).last.current;
  await assert.rejects(
    readEvents(async () => ({ events: [], pagination: { object_count: 1, has_more_items: false } }), range),
    /Missing/,
  );
  await assert.rejects(
    readEvents(
      async () => ({
        events: [],
        pagination: { object_count: 2, has_more_items: true, continuation: 'repeat' },
      }),
      range,
    ),
    /Incomplete/,
  );
  const data = await ticketData(today, async (path, params) => {
    if (path === 'reports/sales/') {
      assert.equal(params.event_ids, '1');
      return report;
    }
    const events =
      params.time_filter === 'past'
        ? [event()]
        : [
            { ...event('3', '513424726177', '2026-12-24'), status: 'live' },
            {
              ...event('4', '513424726177', '2027-01-22'),
              status: 'live',
              ticket_classes: [ticket('General Admission', 0, 10, true)],
            },
          ];
    return { events, pagination: { object_count: events.length, has_more_items: false } };
  });
  const snap = buildSnapshot(today, data.past, data.future, data.hidden, data.revenue, new Map(), sources);
  assert.equal(snap.last.current.tour.net, 2950);
  assert.equal(snap.ytd.current.tour.net, 2950);
  assert.equal(snap.mtd.current.tour.net, null);
  assert.deepEqual(snap.upcoming.tour, { seats: 9, capacity: 10 });
  assert.equal(snap.upcoming.hidden, 1);
  assert.deepEqual(plan(today).future, { start: '2026-12-24', end: '2027-01-22' });
});
test('calendar windows use completed Eastern days and deduplicated leap year and January comparisons', () => {
  assert.equal(easternDay(new Date('2027-01-01T04:00:00Z')), '2026-12-31');
  assert.equal(plan('2025-03-01').last.prior.end, '2024-02-29');
  assert.equal(plan('2024-03-01').ytd.prior.end, '2023-02-28');
  assert.equal(plan('2027-01-01').last.prior.start, '2025-12-01');
  const records = [
    { ...session, id: '11', start: '2026-12-06T17:30:00' },
    { ...session, id: '12', start: '2026-01-01T17:30:00' },
  ];
  const groups = batches('2027-01-03', records);
  assert.deepEqual(
    groups.map((g) => g.map((r) => r.id)),
    [['11'], ['12']],
  );
});

const guid = (n: number) => 'ca110000-0000-4000-a000-' + String(n).padStart(12, '0');
const header = ['Date', 'Day of Week', 'Time', 'Tour Type', 'Guide', 'BYOB Backup Person'];
const dateSerial = Date.parse(day) / 86400000 + 25569;
const entry = [dateSerial, 'Saturday', 17.5 / 24, 'BYOB', ' Lead  ', 'Reserve'];
const roster = readSchedule([header, entry]);
const staff = mappingSchema.parse({
  employees: [
    { alias: 'lead', guid: guid(1) },
    { alias: 'reserve', guid: guid(2) },
  ],
  generic: [guid(3)],
});
const task = assign([byob], roster, staff).assignments[0];

test('a schedule match requires a unique local start and type and a named primary', () => {
  assert.equal(assign([byob], roster).evidence.get('2')?.status, 'unmapped');
  assert.equal(assign([session], roster, staff).assignments.length, 0);
  assert.equal(assign([byob], [...roster, ...roster], staff).assignments.length, 0);
  assert.equal(
    assign([byob], readSchedule([header, [...entry.slice(0, 4), 'TBD']]), staff).assignments.length,
    0,
  );
  assert.equal(
    assign([byob], readSchedule([header, [dateSerial, 'Saturday', 17 / 24, 'BYOB', 'lead']]), staff)
      .assignments.length,
    0,
  );
  assert.throws(() => readSchedule([['Date', 'Guide']]), /header/);
  assert.throws(() => assign([byob], roster, { ...staff, generic: [guid(1)] }), /generic/);
  assert.throws(
    () => assign([byob], roster, { ...staff, employees: staff.employees.concat(staff.employees) }),
    /Overlapping/,
  );
  assert.deepEqual([...task.servers], [guid(1)]);
  assert.deepEqual(
    [...assign([byob], roster, { ...staff, confirmedBackups: { 2: guid(2) } }).assignments[0].servers],
    [guid(1), guid(2)],
  );
  assert.throws(() => assign([byob], roster, { ...staff, confirmedBackups: { 2: guid(3) } }), /backup/);
});

test('one private account per guide, no ambiguous aliases, shared accounts or extra employee fields', () => {
  assert.throws(() => mappingSchema.parse({ ...staff, employees: [{ alias: '   ', guid: guid(1) }] }));
  assert.throws(() => mappingSchema.parse({
    ...staff, employees: [{ alias: 'lead', guid: guid(1), email: 'unused@example.invalid' }],
  }));
  for (const extra of [
    { alias: 'other', guid: guid(1).toUpperCase() },
    { alias: '  LEAD ', guid: guid(4) },
    { alias: 'shared', guid: guid(3).toUpperCase() },
  ]) {
    assert.throws(
      () => assign([byob], roster, { ...staff, employees: [...staff.employees, extra] }),
      /Overlapping or generic/,
    );
  }
});

const categories = categoryMap([
  { guid: guid(10), name: 'Spirit Shop Bottles' },
  { guid: guid(11), name: 'Menu Cocktails' },
  { guid: guid(12), name: 'Spirit Shop Merch' },
  { guid: guid(13), name: 'Wine To-Go' },
]);
const item = (n = 1, category = 10, price = 10, time = '22:50:00'): ToastSelection => ({
  guid: guid(100 + n),
  salesCategory: { guid: guid(category) },
  price,
  preDiscountPrice: price + 2,
  quantity: '0.3333333333333333',
  createdDate: day + 'T' + time + 'Z',
  voided: false,
  deferred: false,
  modifiers: [],
});
const order = (selections: ToastSelection[] = [item()], server: number | null = 1) =>
  toastOrderSchema.parse({
    guid: guid(21),
    server: server ? { guid: guid(server) } : null,
    businessDate: day,
    modifiedDate: day + 'T23:00:00Z',
    customer: { name: 'ignored' },
    deleted: false,
    voided: false,
    checks: [
      {
        guid: guid(22),
        amount: selections.reduce((n, i) => n + (i.voided ? 0 : Number(i.price)), 0),
        voided: false,
        deleted: false,
        appliedServiceCharges: [],
        payments: [],
        selections,
      },
    ],
  });
test('Grandview prices are net, refunds are subtracted once, modifiers, deferred lines and voids do not inflate totals', () => {
  const bottle = { ...item(), modifiers: [item(7)], refundDetails: { refundAmount: 3, taxRefundAmount: 0 } };
  const check = order([
    bottle,
    item(2, 11, 4),
    item(3, 12, 5),
    item(4, 13, 6),
    { ...item(5), voided: true },
    { ...item(6), deferred: true },
  ]);
  assert.equal('customer' in check, false);
  assert.deepEqual(attribute(task, [check], categories).sales, {
    bar: 400,
    bottles: 700,
    merch: 500,
    shopOther: 600,
  });
});
test('use Eastern item times, an inclusive lead-in and exclusive end, never generic or unconfirmed backup accounts', () => {
  const eligible = order([
    item(1, 11, 9, '22:14:59'),
    item(2, 10, 5, '22:15:00'),
    item(3, 11, 6, '23:59:59'),
  ]);
  const atEnd = order([{ ...item(4), createdDate: '2026-11-15T00:00:00Z' }]);
  const result = attribute(task, [eligible, atEnd, order([item(9)], 3), order([item(10)], 2)], categories);
  assert.deepEqual(result.sales, { bar: 600, bottles: 500, merch: 0, shopOther: 0 });
  assert.equal(attribute(task, [order([item()], 3)], categories).status, 'pending');
  assert.equal(attribute(task, [], categories).status, 'pending');
});
test('only eligible items in this specific window establish coverage, including a real zero', () => {
  const early = order([item(1, 10, 11, '22:14:59')]);
  const late = order([{ ...item(), createdDate: '2026-11-15T00:00:00Z' }]);
  const excluded = order([
    { ...item(5), voided: true },
    { ...item(6), deferred: true },
    { ...item(7), selectionType: 'TOAST_CARD_SELL' },
  ]);
  const voided = order();
  voided.checks[0].voided = true;
  for (const orders of [[early], [late], [voided], [excluded], [order([])], [early, order([item()], 3)]]) {
    assert.deepEqual(attribute(task, orders, categories), { matched: true, status: 'pending' });
  }
  const netZero = order([{ ...item(), refundDetails: { refundAmount: 10, taxRefundAmount: 0 } }]);
  assert.deepEqual(attribute(task, [netZero], categories), {
    matched: true, status: 'verified', sales: emptySales(),
  });
});

test('ambiguous items are held for review, including another private session with no recorded time', () => {
  for (const label of [19 / 24, '']) {
    const adjacent = readSchedule([header, entry, [dateSerial, 'Saturday', label, 'Private Tour', 'Lead']]);
    const a = assign([byob], adjacent, staff).assignments[0];
    assert.equal(attribute(a, [order([item(1, 10, 5, '23:50:00')])], categories).status, 'review');
  }
  const badTotal = order();
  badTotal.checks[0].amount = 20;
  for (const problem of [
    order([item(1, 99)]),
    order([item(), item()]),
    order([{ ...item(), createdDate: null }]),
    order([item()], null),
    badTotal,
  ]) {
    const result = attribute(task, [problem], categories);
    assert.equal(result.status, 'review');
    assert.equal(result.sales, undefined);
  }
});
test('order pagination and concurrent day reads share one queue and respect cancellation', async () => {
  const calls: string[] = [];
  const waits: (() => void)[] = [];
  const send = paceOrderReads(async (input) => {
    calls.push(String(input));
    return new Response('[]');
  }, (ms) => new Promise<void>((resolve) => {
    assert.equal(ms, 300);
    waits.push(resolve);
  }));
  const endpoint = 'https://example.invalid/orders/v2/ordersBulk?page=';
  const abort = new AbortController();
  const first = send(endpoint + 1);
  const second = send(new URL(endpoint + 2));
  const third = send(endpoint + 3, { signal: abort.signal });
  const login = 'https://example.invalid/authentication/v1/authentication/login';
  await Promise.all([first, send(login)]);
  assert.equal(calls.length, 2);
  assert.ok(calls.includes(login) && calls.includes(endpoint + 1));
  waits.shift()!();
  await second;
  assert.equal(calls[2], endpoint + 2);
  abort.abort();
  waits.shift()!();
  await assert.rejects(third, { name: 'AbortError' });
  assert.equal(calls.length, 3);
  waits.shift()!();
});

const references = [1, 2, 3].map(n => ({ guid: guid(n + 40), v2EmployeeGuid: guid(n), deleted: false }));

test('Toast employee lookup strips unrelated fields and refuses incomplete or malformed results', async () => {
  let response = Response.json(references.map(row => ({
    ...row, guid: row.guid.toUpperCase(), firstName: 'Example', email: 'test@example.invalid',
    jobReferences: [{}], wageOverrides: [{ wage: 11 }],
  })));
  let requests = 0;
  const client = createToastReportingClient({
    baseUrl: 'https://ws-api.toasttab.com', clientId: 'fixture', clientSecret: 'fixture',
    maxRetries: 0,
    fetchResponse: async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/authentication/v1/authentication/login')
        return Response.json({ status: 'SUCCESS', token: { accessToken: 'fixture', expiresIn: 600 } });
      requests++;
      assert.equal(path, '/labor/v1/employees');
      assert.equal(options?.method, 'GET');
      assert.equal(options?.cache, 'no-store');
      assert.equal(new Headers(options?.headers).get('Toast-Restaurant-External-ID'), guid(9));
      return response;
    },
  });
  const read = () => client.fetchEmployeeReferences(guid(9));
  assert.deepEqual(await read(), references);
  const pages: HeadersInit[] = [
    { 'Toast-Next-Page-Token': 'more' },
    { Link: '<https://example.invalid/>; rel="next"' },
  ];
  for (const headers of pages) {
    response = Response.json(references, { headers });
    await assert.rejects(read(), /Incomplete/);
  }
  response = Response.json([{ guid: guid(41) }]);
  await assert.rejects(read(), /unexpected reporting response/);
  response = new Response('private details', { status: 403 });
  await assert.rejects(read(), { message: 'Toast reporting request failed (HTTP 403).' });
  assert.equal(requests, 5);
});

test('a shared or duplicated account cannot enter through its other ID', () => {
  const allowed = resolveGuideServers(staff, references);
  assert.deepEqual([...allowed.get(guid(1))!], [guid(41), guid(1)]);
  assert.equal(allowed.size, 2);
  assert.throws(() => resolveGuideServers({ ...staff, generic: [guid(41)] }, references), /generic/);
  assert.throws(() => resolveGuideServers({
    ...staff, employees: [...staff.employees, { alias: 'other', guid: guid(41) }],
  }, references), /Overlapping/);
  assert.throws(() => resolveGuideServers(staff, references.slice(0, 2)), /shared/);
  assert.throws(() => resolveGuideServers(staff, [
    ...references, { guid: guid(1), deleted: true },
  ]), /Ambiguous/);
  const direct = resolveGuideServers(staff, [1, 2, 3].map(n => ({ guid: guid(n), deleted: false })));
  assert.deepEqual([...direct.get(guid(1))!], [guid(1)]);
});

test('the reader only attempts the configured Grandview venue and keeps failed days pending', async () => {
  const venue = {
    venueKey: 'GRANDVIEW' as const,
    restaurantGuid: guid(9),
    name: 'Grandview',
    historyStart: '2026-01-01',
    expectedRestaurantName: 'Grandview',
  };
  let lookups = 0;
  const client = {
    fetchRestaurant: async () => ({
      guid: guid(9),
      general: { name: 'Grandview', timeZone: 'America/New_York', currencyCode: 'USD', closeoutHour: 4 },
    }),
    fetchCategories: async () => [{ guid: guid(10), name: 'Spirit Shop Bottles' }],
    fetchEmployeeReferences: async (restaurant: string) => {
      lookups++;
      assert.equal(restaurant, venue.restaurantGuid);
      return references;
    },
    fetchOrdersByBusinessDate: async () => [
      order([item()], 41), order([item(2)], 43), order([item(3)], 3), order([item(4)], 42),
    ],
  };
  const evidence = new Map<string, Evidence>();
  await assert.rejects(
    readAttributedSales(client, { ...venue, venueKey: 'ON_THE_VINE' }, staff, [task], evidence, Infinity),
    /Grandview/,
  );
  await assert.rejects(
    readAttributedSales(
      client,
      { ...venue, expectedRestaurantName: 'different' },
      staff,
      [task],
      evidence,
      Infinity,
    ),
    /Grandview/,
  );
  assert.equal(lookups, 0);
  assert.equal(
    await readAttributedSales(
      {
        ...client,
        fetchOrdersByBusinessDate: async () => {
          throw new Error('offline');
        },
      },
      venue,
      staff,
      [task],
      evidence,
      Infinity,
    ),
    0,
  );
  assert.equal(evidence.size, 0);
  assert.equal(await readAttributedSales(client, venue, staff, [task], evidence, Infinity), 1);
  assert.equal(evidence.get('2')?.sales?.bottles, 1000);
  assert.equal(lookups, 2);
  assert.deepEqual([...task.servers], [guid(1)]);
  const backup = { ...staff, confirmedBackups: { 2: guid(2) } };
  const team = assign([byob], roster, backup);
  assert.equal(await readAttributedSales(client, venue, backup, team.assignments, team.evidence, Infinity), 1);
  assert.equal(team.evidence.get('2')?.sales?.bottles, 2000);
  const missing = assign([byob], roster, backup);
  let reads = 0;
  const partial = {
    ...client,
    fetchEmployeeReferences: async () => references.map((row, i) => ({ ...row, deleted: i === 1 })),
    fetchOrdersByBusinessDate: async () => { reads++; return [order()]; },
  };
  assert.equal(await readAttributedSales(partial, venue, backup, missing.assignments, missing.evidence, Infinity), 0);
  assert.equal(reads, 0);
  assert.equal(missing.evidence.get('2')?.status, 'pending');
  await assert.rejects(readAttributedSales({
    ...partial, fetchEmployeeReferences: async () => { throw new Error('unavailable'); },
  }, venue, staff, [task], missing.evidence, Infinity), /unavailable/);
  assert.equal(reads, 0);
});
test('only aggregate fields reach storage, partial coverage never implies a complete total', async () => {
  const b: Session = { ...byob, id: '4' };
  const result = new Map<string, Evidence>([
    ['2', { matched: true, status: 'verified', sales: { ...emptySales(), bottles: 4200 } }],
  ]);
  const build = () =>
    buildSnapshot(today, [byob, b], [], 0, [{ ids: ['2', '4'], net: 12000 }], result, {
      ...sources,
      toast: true,
    });
  const render = () =>
    renderToStaticMarkup(
      createElement(ExperienceReport, {
        period: 'last',
        today: '2026-12-26',
        data: build(),
      }),
    );
  const partial = render();
  assert.match(partial, /Partial coverage/);
  assert.match(partial, /Last saved report/);
  assert.match(partial, /\$42\.00/);
  assert.doesNotMatch(partial, /Tickets \+ attributed sales/);
  assert.throws(() => schema.parse({ ...build(), employees: staff.employees }));
  result.set('4', { matched: true, status: 'verified', sales: emptySales() });
  assert.match(render(), /\$162\.00/);
  assert.doesNotMatch(JSON.stringify(build()), /Lead|Reserve|ca110000|customer|server/);
  await assert.rejects(latestExperienceReport('other'), /restricted/);
  await assert.rejects(publishExperienceReport('other', build(), new Date()), /restricted/);
  await assert.rejects(
    publishExperienceReport('org_echo_spirits', build(), new Date('2026-12-26T12:00:00Z')),
    /date/,
  );
  const nav = (eligible: boolean) =>
    renderToStaticMarkup(
      createElement(AnalyticsNavigation, {
        pathname: '/analytics/experiences',
        items: getInsightsNavigationItems(['ANALYTICS'], {
          organizationId: 'org_echo_spirits', role: eligible ? 'ADMIN' : 'USER',
        }),
      }),
    );
  assert.doesNotMatch(nav(false), /analytics\/experiences/);
  assert.match(nav(true), /analytics\/experiences/);
});

test('prepaid tour seats, saved date ranges and weekday utilization are visible on the report', () => {
  const data = buildSnapshot(today, [session, byob], [], 0, [
    { ids: ['1'], net: 2950 },
    { ids: ['2'], net: 10000 },
  ], new Map(), sources);
  for (const date of [today, '2026-12-30']) {
    const html = renderToStaticMarkup(createElement(ExperienceReport, { period: 'last', today: date, data }));
    assert.match(html, /<dt>Prepaid Passes<\/dt><dd>6<\/dd>/);
    assert.match(html, /Next 30 Days/);
    assert.match(html, /Dec 24, 2026.*Jan 22, 2027/);
    assert.doesNotMatch(html, /Advance bookings|Tour pass bookings|analytics-tabs|<summary>Public BYOB/);
    const section = html.split('<section class="card dashboard-panel">').find(s => s.includes('Public BYOB fill by day of week'));
    assert.ok(section);
    assert.match(section, /Saturday.*60\.0%/);
    assert.doesNotMatch(section, /<details/);
  }
  const empty = renderToStaticMarkup(createElement(ExperienceReport, { period: 'mtd', today, data }));
  assert.match(empty, /No public BYOB sessions/);
});
test('anonymous cron requests are rejected and the test environment cannot call providers', async () => {
  const before = process.env.EXPERIENCES_JOB_SECRET;
  try {
    process.env.EXPERIENCES_JOB_SECRET = 'fixture-value-for-test-only';
    const request = (auth: string) =>
      POST(
        new Request('http://localhost/api/cron/experiences', {
          method: 'POST',
          headers: { authorization: auth },
        }),
      );
    assert.equal((await request('')).status, 401);
    assert.equal((await request('Bearer fixture-other-for-test-only')).status, 401);
    assert.deepEqual(await (await request('Bearer fixture-value-for-test-only')).json(), { skipped: true });
    assert.throws(() => toastOptions());
  } finally {
    if (before === undefined) delete process.env.EXPERIENCES_JOB_SECRET;
    else process.env.EXPERIENCES_JOB_SECRET = before;
  }
});
