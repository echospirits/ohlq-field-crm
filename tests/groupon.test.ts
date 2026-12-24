import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExperienceReport } from '../app/analytics/experiences/ExperienceReport';
import { grouponSummary, ledgerSchema, type Ledger } from '../lib/experiences/groupon';
import { checkImportTarget, checkReplacement, reconcileGroupon } from '../lib/experiences/grouponImport';
import { buildSnapshot, schema, type Session } from '../lib/experiences/model';

test('a production import requires a matching explicit action, environment, target and origin', () => {
  const origin = 'https://crm.echospirits.com';
  assert.doesNotThrow(() => checkImportTarget('--apply-production', 'production', 'ohlq-field-crm', origin));
  assert.doesNotThrow(() => checkImportTarget('--apply-test', 'test', 'neon-neat-tst', 'https://test.invalid'));
  assert.throws(() => checkImportTarget('--apply-test', 'production', 'ohlq-field-crm', origin));
  assert.throws(() => checkImportTarget('--apply-production', 'test', 'ohlq-field-crm', origin));
  assert.throws(() => checkImportTarget('--apply-production', 'production', 'neon-neat-tst', origin));
  assert.throws(() => checkImportTarget('--apply-production', 'production', 'ohlq-field-crm', 'https://other.invalid'));
  assert.throws(() => checkImportTarget('--apply', 'production', 'ohlq-field-crm', origin));
});

const campaign = 'echo-spirits-distilling-co-3';
const two = 'Distillery Tour and Tasting for Two';
const four = 'Distillery Tour and Tasting for Four with Four Souvenir Glasses';
const paymentHeader =
  'ACH/Check Number,Date Processed,Payment Status,Payment Type,Deal Permalink,Option Name,Voucher Count,Payment,Currency,Payment Term,Groupon Number,Redeemed Date,Transaction Status,Status Change Date';
const voucherHeader =
  'Groupon No.,Payable Event,Deal permalink,Option Name,Redeemed at / Check in date,Refunded at,Other';
const first = [
  'privateRef',
  '2026-11-17 07:00 PM',
  'Processed',
  'Promo',
  campaign,
  two,
  '1',
  '10.00',
  'USD',
  'Pay On Redemption',
  'fixture-A',
  '',
  'redeemed',
  '2026-11-15T00:15:00Z',
].join(',');
const second = [
  'privateRef',
  '2026-11-17 07:00 PM',
  'Processed',
  'Promo',
  campaign,
  four,
  '1',
  '27.50',
  'USD',
  'Pay On Redemption',
  'fixture-B',
  '2026-11-14',
  'redeemed',
  '',
].join(',');
const adjustment = [
  'privateRef',
  '2026-11-17 07:00 PM',
  'Processed',
  'Groupon Promotions',
  '',
  '',
  '',
  '-6.50',
  'USD',
  '',
  '',
  '',
  '',
  '',
].join(',');
const paymentCsv = [paymentHeader, first, second, adjustment].join('\n');
const a = ['fixture-A', 'redeemed', campaign, two, '2026-11-14 07:15 PM', '', 'discardMe'].join(',');
const b = ['fixture-B', 'redeemed', campaign, four, '2026-11-14', '', 'discardMe'].join(',');
const voucherCsv = [voucherHeader, a, b].join('\n');
const control = {
  from: '2026-01-01',
  vouchersFrom: '2026-01-01',
  through: '2026-12-20',
  redeemedCount: 2,
  processed: { '2026-11-18': 3100 },
};
const nov = { start: '2026-11-01', end: '2026-11-30' };
const ledger = reconcileGroupon(paymentCsv, voucherCsv, control);
const summarize = (l: Ledger) => grouponSummary(l, nov)!;

test('join exact voucher numbers, use Eastern redemption and UTC payment dates, discard provider fields', () => {
  const g = summarize(ledger);
  assert.deepEqual(
    [g.paidCount, g.seats, g.net, g.deduction, g.pooled, g.complete],
    [2, 6, 3100, 650, 2, true],
  );
  assert.equal(g.batches[0].paid, '2026-11-18');
  assert.equal(g.batches[0].groups[0].redeemed, '2026-11-14');
  assert.doesNotMatch(JSON.stringify(ledger), /privateRef|fixture-|discardMe/);
  assert.throws(() =>
    ledgerSchema.parse({ ...ledger, payments: [{ ...ledger.payments[0], code: 'secret' }] }),
  );
  assert.throws(() => ledgerSchema.parse({ ...ledger, payments: [...ledger.payments, ...ledger.payments] }));
  assert.throws(() => ledgerSchema.parse({ ...ledger, payments: [{ ...ledger.payments[0], net: 3101 }] }));
});

test('reject duplicates, mismatched options, refunds, missing payments, non-USD and unsupported terms', () => {
  for (const csv of [
    voucherCsv + '\n' + a,
    voucherCsv.replace(two, four),
    voucherCsv.replace(',,discardMe', ',2026-11-16,discardMe'),
    voucherCsv.replace('fixture-A', 'fixture-C'),
    voucherCsv.replace('2026-11-14', '2026-11-15'),
    voucherCsv.replace(campaign, 'other'),
  ]) {
    assert.throws(() => reconcileGroupon(paymentCsv, csv, control));
  }
  for (const csv of [
    paymentCsv + '\n' + second,
    paymentCsv.replace('USD', 'CAD'),
    paymentCsv.replace('Pay On Redemption', 'Pay On Sale'),
    paymentCsv.replace('07:00 PM', '08:00 PM'),
    paymentCsv.replace('6.50', '6.51'),
    paymentHeader,
    paymentCsv.replace('Processed', 'Voided'),
    paymentCsv.replace('Promo,', 'Refund,'),
  ]) {
    assert.throws(() => reconcileGroupon(csv, voucherCsv, control));
  }
  assert.throws(() => reconcileGroupon(paymentCsv, voucherCsv, { ...control, redeemedCount: 3 }));
});

test('ignore voids and admit orphan lines only after the complete replacement has been checked', () => {
  const voided = second.replace('Processed', 'Voided').replace('privateRef', 'voidRef');
  assert.deepEqual(reconcileGroupon(paymentCsv + '\n' + voided, voucherCsv, control), ledger);
  const mismatch = paymentCsv.replace(second, voided);
  assert.throws(() => reconcileGroupon(mismatch, voucherCsv, control));
  const correct = { ...control, reviewed: ledger.payments };
  assert.deepEqual(reconcileGroupon(mismatch, voucherCsv, correct), ledger);
  const wrong = JSON.parse(JSON.stringify(correct));
  wrong.reviewed[0].groups[0].option = 'pair';
  assert.throws(() => reconcileGroupon(mismatch, voucherCsv, wrong));
  assert.throws(() => reconcileGroupon(mismatch + '\n' + voided, voucherCsv, correct));
});

test('pending is separate from zero and later settlement replaces it once without erasing history', () => {
  const pending = reconcileGroupon(paymentHeader, voucherCsv, { ...control, processed: {} });
  const g = summarize(pending);
  assert.deepEqual([g.vouchers, g.pending, g.complete, g.paidCount], [2, 2, false, 0]);
  assert.equal(grouponSummary(pending, { start: '2025-01-01', end: '2025-12-31' }), null);
  assert.equal(grouponSummary(ledger, { ...nov, end: '2026-12-31' })?.complete, false);
  assert.doesNotThrow(() => checkReplacement(pending, ledger));
  assert.doesNotThrow(() => checkReplacement(ledger, ledger));
  assert.throws(() => checkReplacement(ledger, pending));
  assert.throws(() => checkReplacement(ledger, { ...ledger, through: '2026-12-01' }));
  assert.throws(() => checkReplacement(pending, { ...pending, pending: [] }));
});

test('settle by redemption day, withhold only the inseparable part of a shared adjustment across periods', () => {
  const mixed = structuredClone(ledger);
  mixed.payments[0].groups[0].redeemed = '2026-10-31';
  const g = summarize(mixed);
  assert.deepEqual([g.vouchers, g.paidCount, g.unresolved, g.complete, g.net], [1, 0, 1, false, 0]);
  assert.equal(grouponSummary(mixed, { start: '2026-10-01', end: nov.end })?.net, 3100);
  mixed.payments[0].groups[0].promo = false;
  assert.deepEqual([summarize(mixed).net, summarize(mixed).complete], [350, true]);
  mixed.payments[0].paid = '2027-01-02';
  mixed.through = '2027-01-03';
  assert.equal(summarize(mixed).net, 350);
  assert.equal(grouponSummary(mixed, { start: '2027-01-01', end: '2027-01-02' })?.net, 0);
});

test('only tour revenue changes, pass counts and BYOB stay intact, pooled payouts have no invented individual net', () => {
  const tour: Session = {
    id: 'A',
    kind: 'tour',
    start: '2026-11-14T16:00:00',
    end: '2026-11-14T17:00:00',
    capacity: 10,
    seats: 8,
    passes: 6,
    tickets: 8,
    companions: 0,
    companionCapacity: 0,
    archived: 0,
  };
  const data = buildSnapshot(
    '2026-12-21',
    [tour, { ...tour, id: 'B', kind: 'byob', passes: 0 }],
    [],
    0,
    [
      { ids: ['A'], net: 2200 },
      { ids: ['B'], net: 12000 },
    ],
    new Map(),
    { source: 'snapshot', schedule: false, toast: false },
  );
  const render = (groupon?: Ledger) =>
    renderToStaticMarkup(
      createElement(ExperienceReport, {
        data: schema.parse({ ...data, groupon }),
        period: 'last',
        today: data.today,
      }),
    );
  assert.doesNotMatch(render(), /Groupon tour vouchers/);
  const html = render(ledger);
  assert.match(html, /Net tour revenue.*\$53\.00/);
  assert.match(html, /Prepaid Passes<\/dt><dd>6/);
  assert.match(html, /Net ticket sales.*\$120\.00/);
  assert.match(html, /Tours and BYOB, net.*\$173\.00/);
  assert.match(html, /\$15\.50 average net per voucher/);
  assert.doesNotMatch(html, /net each|fixture-|privateRef/);
  const single = reconcileGroupon(
    paymentCsv.replace(second, second.replace('Promo,', 'Standard,')),
    voucherCsv,
    control,
  );
  assert.match(render(single), /\$3\.50 <small>net each/);
  const pending = reconcileGroupon(paymentHeader, voucherCsv, { ...control, processed: {} });
  assert.match(render(pending), /2 awaiting payment/);
  assert.doesNotMatch(render(pending), /Net tour revenue|average net per voucher/);
});
