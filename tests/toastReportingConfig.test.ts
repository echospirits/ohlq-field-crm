import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialToastReportingGroup, parseToastReportingVenues, toastReportingEnabled } from '../lib/toastReporting/config';
import { addToastDays, toastBusinessDate, toastDateRange, toastMonday } from '../lib/toastReporting/dates';
import { isToastReportingJobAuthorized } from '../lib/toastReporting/jobAuth';

test('Toast only activates explicitly in production; test and development stay disabled', () => {
  assert.equal(toastReportingEnabled({ NODE_ENV: 'test', APP_ENV: 'production' }), false);
  assert.equal(toastReportingEnabled({ NODE_ENV: 'test', APP_ENV: 'production', TOAST_REPORTING_ENABLED: 'true' }), true);
  assert.equal(toastReportingEnabled({ NODE_ENV: 'test', APP_ENV: 'test', TOAST_REPORTING_ENABLED: 'true' }), false);
  assert.equal(toastReportingEnabled({ NODE_ENV: 'test', APP_ENV: 'development', TOAST_REPORTING_ENABLED: 'true' }), false);
});

test('Toast venue configuration requires two distinct IDs and location keys', () => {
  const venue = { venueKey: 'GRANDVIEW', restaurantGuid: '00000000-0000-4000-8000-000000000001', name: 'Example', expectedRestaurantName: 'Example Restaurant', historyStart: '2025-01-01' };
  assert.throws(() => parseToastReportingVenues(JSON.stringify([venue, venue])));
  assert.throws(() => parseToastReportingVenues(JSON.stringify([{ ...venue, historyStart: '2025-02-30' }])));
  assert.equal(parseToastReportingVenues(JSON.stringify([venue, { ...venue, venueKey: 'ON_THE_VINE', restaurantGuid: '00000000-0000-4000-8000-000000000002' }])).length, 2);
});

test('Wine To-Go always starts in Spirit Shop; unfamiliar categories remain unmapped', () => {
  assert.equal(initialToastReportingGroup(' Wine To-Go '), 'SPIRIT_SHOP');
  assert.equal(initialToastReportingGroup('Spirit Shop TWO CATS'), 'SPIRIT_SHOP');
  assert.equal(initialToastReportingGroup('Wine'), 'BAR');
  assert.equal(initialToastReportingGroup('New wine category'), 'UNMAPPED');
});

test('Toast business days retain a 4am local cutoff across DST and year boundaries', () => {
  assert.equal(toastBusinessDate(new Date('2026-03-08T07:59:00Z'), 4), '2026-03-07');
  assert.equal(toastBusinessDate(new Date('2026-03-08T08:00:00Z'), 4), '2026-03-08');
  assert.equal(toastBusinessDate(new Date('2026-11-01T08:59:00Z'), 4), '2026-10-31');
  assert.equal(toastBusinessDate(new Date('2026-11-01T09:00:00Z'), 4), '2026-11-01');
  assert.equal(toastBusinessDate(new Date('2027-01-01T08:00:00Z'), 4), '2026-12-31');
  assert.equal(toastMonday('2026-12-27'), '2026-12-21');
  assert.equal(toastMonday('2026-12-28'), '2026-12-28');
  assert.equal(addToastDays('2024-03-01', -1), '2024-02-29');
  assert.throws(() => toastDateRange('2026-10-01', '2026-12-21'));
});

test('Toast cron rejects missing, malformed or short keys and accepts the dedicated key', () => {
  const secret = 'synthetic-toast-job-secret-for-tests-only';
  assert.equal(isToastReportingJobAuthorized(null, { TOAST_REPORTING_JOB_SECRET: secret }), false);
  assert.equal(isToastReportingJobAuthorized(`Bearer ${secret}`, { TOAST_REPORTING_JOB_SECRET: secret }), true);
  assert.equal(isToastReportingJobAuthorized(`bearer ${secret}`, { TOAST_REPORTING_JOB_SECRET: secret }), false);
  assert.equal(isToastReportingJobAuthorized('Bearer short', { TOAST_REPORTING_JOB_SECRET: 'short' }), false);
});
