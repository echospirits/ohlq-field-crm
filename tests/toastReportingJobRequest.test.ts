import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { isToastReportingJobAuthorized } from '../lib/toastReporting/jobAuth';
import { parseToastReportingJobRequest, ToastReportingJobRequestError, type ToastReportingJobRequest } from '../lib/toastReporting/jobRequest';

const baseUrl = 'https://example.test/api/cron/toast-reporting';
const dedicatedSecret = 'synthetic-toast-operator-secret-for-tests';
const sharedSecret = 'synthetic-shared-cron-secret-for-tests';
const backfill = 'mode=backfill&venueKey=GRANDVIEW&from=2026-10-01&through=2026-10-07';
const parse = (query = '') => parseToastReportingJobRequest(`${baseUrl}${query ? `?${query}` : ''}`);

test('Toast job requests retain hourly defaults and the existing nightly schedule mode', () => {
  assert.deepEqual(parse(), { mode: 'hourly' });
  assert.deepEqual(parse('mode=hourly'), { mode: 'hourly' });
  assert.deepEqual(parse('mode=nightly'), { mode: 'nightly' });
});

test('Toast operator backfill accepts only exact venues and one through seven inclusive calendar dates', () => {
  assert.deepEqual(parse(backfill), { mode: 'backfill', venueKey: 'GRANDVIEW', from: '2026-10-01', through: '2026-10-07' });
  assert.deepEqual(parse('mode=backfill&venueKey=ON_THE_VINE&from=2026-10-04&through=2026-10-04'),
    { mode: 'backfill', venueKey: 'ON_THE_VINE', from: '2026-10-04', through: '2026-10-04' });
  for (const [from, through] of [
    ['2024-02-27', '2024-03-04'], // Leap-day boundary.
    ['2026-03-05', '2026-03-11'], // Local DST never changes calendar-day counting.
    ['2026-12-29', '2027-01-04'],
  ]) {
    assert.deepEqual(parse(`mode=backfill&venueKey=GRANDVIEW&from=${from}&through=${through}`),
      { mode: 'backfill', venueKey: 'GRANDVIEW', from, through });
  }
});

test('Toast operator backfill rejects invalid calendar dates, non-ISO formats and oversized or reversed ranges', () => {
  for (const value of ['2026-02-29', '2026-04-31', '2026-13-01', '0000-01-01', '2026-1-01',
    '20261001', '2026-10-01T00:00:00Z', ' 2026-10-01', '2026-10-01 ']) {
    assert.throws(() => parse(`mode=backfill&venueKey=GRANDVIEW&from=${encodeURIComponent(value)}&through=${encodeURIComponent(value)}`),
      ToastReportingJobRequestError, value);
  }
  for (const [from, through] of [['2026-10-02', '2026-10-01'], ['2026-10-01', '2026-10-08'], ['2026-01-01', '2026-12-31']]) {
    assert.throws(() => parse(`mode=backfill&venueKey=GRANDVIEW&from=${from}&through=${through}`), ToastReportingJobRequestError);
  }
  assert.throws(() => parseToastReportingJobRequest('not-a-url'), ToastReportingJobRequestError);
});

const invalidQueries = [
  'mode=', 'mode=BACKFILL', 'mode=unknown',
  'mode=hourly&mode=hourly', 'mode=nightly&m%6fde=nightly',
  `${backfill}&mode=backfill`, `${backfill}&from=2026-10-01`, `${backfill}&through=2026-10-07`,
  `${backfill}&%76enueKey=GRANDVIEW`,
  'mode=backfill', 'mode=backfill&venueKey=GRANDVIEW&from=2026-10-01',
  'mode=backfill&venueKey=GRANDVIEW&through=2026-10-01',
  'mode=backfill&from=2026-10-01&through=2026-10-01',
  'mode=backfill&venueKey=&from=2026-10-01&through=2026-10-01',
  'mode=backfill&venueKey=FOREIGN_VENUE&from=2026-10-01&through=2026-10-01',
  'mode=backfill&venueKey=grandview&from=2026-10-01&through=2026-10-01',
  'mode=backfill&venueKey=GRANDVIEW,ON_THE_VINE&from=2026-10-01&through=2026-10-01',
  'mode=backfill&venueKey=GRANDVIEW&from=&through=2026-10-01',
  'mode=backfill&venueKey=GRANDVIEW&from=2026-02-30&through=2026-03-01',
  'mode=backfill&venueKey=GRANDVIEW&from=2026-10-01&through=2026-10-08',
  'mode=hourly&venueKey=GRANDVIEW', 'mode=nightly&from=2026-10-01', 'mode=nightly&through=',
  'venueKey=GRANDVIEW&from=2026-10-01&through=2026-10-01',
  'mode=hourly&secret=synthetic-query-secret', `${backfill}&organizationId=foreign-tenant`,
  `${backfill}&restaurantGuid=foreign-restaurant`, `${backfill}&apiHost=https%3A%2F%2Fforeign.test`,
  `${backfill}&timeBudgetMs=1800000`, `${backfill}&token=synthetic-token`,
  'mode=hourly&unexpected=', 'mode=hourly&=value', 'mode=%ZZ',
];

test('Toast job requests reject duplicate, missing, unknown and cross-mode inputs without broadening scope', () => {
  for (const query of invalidQueries) assert.throws(() => parse(query), ToastReportingJobRequestError, query);
});

type Receipt = { errors: number; [key: string]: unknown };
const compiledRoute = ts.transpileModule(readFileSync(new URL('../app/api/cron/toast-reporting/route.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

// Execute the real route while replacing its provider/database boundary. This
// verifies request ordering and HTTP responses without opening a live client.
function routeFixture(options: { enabled?: boolean; runSync?: (input: ToastReportingJobRequest) => Promise<Receipt> } = {}) {
  const calls: ToastReportingJobRequest[] = [];
  const events: string[] = [];
  const exports: { GET?: (request: Request) => Promise<Response> } = {};
  const mocks: Record<string, unknown> = {
    'next/server': { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } },
    '../../../../lib/toastReporting/config': { toastReportingEnabled: () => { events.push('enabled'); return options.enabled ?? true; } },
    '../../../../lib/toastReporting/jobAuth': { isToastReportingJobAuthorized: (authorization: string | null) => {
      events.push('authorize');
      return isToastReportingJobAuthorized(authorization, { CRON_SECRET: sharedSecret, TOAST_REPORTING_JOB_SECRET: dedicatedSecret });
    } },
    '../../../../lib/toastReporting/jobRequest': { ToastReportingJobRequestError,
      parseToastReportingJobRequest: (url: string) => { events.push('parse'); return parseToastReportingJobRequest(url); } },
    '../../../../lib/toastReporting/sync': { runToastReportingSync: async (input: ToastReportingJobRequest) => {
      events.push('sync'); calls.push(input);
      return options.runSync ? options.runSync(input) : { errors: 0, mode: input.mode, results: [] };
    } },
  };
  runInNewContext(compiledRoute, { exports, require: (name: string) => {
    assert.ok(name in mocks, `Unexpected route dependency: ${name}`);
    return mocks[name];
  } });
  assert.equal(typeof exports.GET, 'function');
  return { calls, events, request: (query = '', authorization: string | null = `Bearer ${dedicatedSecret}`) => exports.GET!(
    new Request(`${baseUrl}${query ? `?${query}` : ''}`, { headers: authorization ? { authorization } : {} }),
  ) };
}

test('Toast route authenticates before environment checks or parsing and never accepts a query secret', async () => {
  for (const authorization of [null, 'Bearer incorrect', `bearer ${dedicatedSecret}`]) {
    const fixture = routeFixture();
    const response = await fixture.request(`mode=backfill&secret=${dedicatedSecret}`, authorization);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { error: 'Unauthorized' });
    assert.deepEqual(fixture.events, ['authorize']);
    assert.equal(fixture.calls.length, 0);
  }
});

test('Toast disabled route retains its no-op response without parsing or synchronization', async () => {
  const fixture = routeFixture({ enabled: false });
  const response = await fixture.request('mode=backfill&unexpected=invalid');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { environmentDisabled: true });
  assert.deepEqual(fixture.events, ['authorize', 'enabled']);
  assert.equal(fixture.calls.length, 0);
});

test('Toast enabled route rejects every invalid request with 400 before provider or database access', async () => {
  const fixture = routeFixture();
  for (const query of invalidQueries) {
    const response = await fixture.request(query);
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { error: 'Invalid Toast reporting job request.' });
  }
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.events.includes('sync'), false);
});

test('Toast route passes only validated options and preserves both authorized job headers', async () => {
  for (const secret of [dedicatedSecret, sharedSecret]) {
    for (const query of ['', 'mode=hourly', 'mode=nightly', backfill, backfill.replace('GRANDVIEW', 'ON_THE_VINE')]) {
      const fixture = routeFixture();
      const response = await fixture.request(query, `Bearer ${secret}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(fixture.calls, [parse(query)]);
      assert.deepEqual(fixture.events, ['authorize', 'enabled', 'parse', 'sync']);
      assert.deepEqual(await response.json(), { errors: 0, mode: parse(query).mode, results: [] });
    }
  }
});

test('Toast route preserves failed-run receipts and hides unexpected exception details', async () => {
  const receipt = { errors: 1, mode: 'backfill', results: [{ venueKey: 'GRANDVIEW', status: 'failed', errorCode: 'TIME_BUDGET' }] };
  const failed = await routeFixture({ runSync: async () => receipt }).request(backfill);
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await failed.json(), receipt);
  const threw = await routeFixture({ runSync: async () => { throw new Error('synthetic-private-provider-detail'); } }).request(backfill);
  assert.equal(threw.status, 503);
  assert.equal(threw.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await threw.json(), { error: 'Toast reporting could not run.' });
});
