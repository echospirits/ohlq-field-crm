// Local operator import. Read the exports in memory and produce only a ledger.
// Never pass merchant files, payment references or voucher keys to the app.
import Papa from 'papaparse';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  day,
  ledgerSchema,
  settlement,
  type Group,
  type Ledger,
  type Package,
  type Settlement,
} from './groupon';

const campaign = 'echo-spirits-distilling-co-3';
const options = new Map<string, Package>([
  ['Distillery Tour and Tasting for Two', 'pair'],
  ['Distillery Tour and Tasting for Four', 'four'],
  ['Distillery Tour and Tasting for Two with Two Souvenir Glasses', 'pairGlass'],
  ['Distillery Tour and Tasting for Four with Four Souvenir Glasses', 'fourGlass'],
]);

const controlsSchema = z
  .object({
    from: day,
    through: day,
    vouchersFrom: day,
    redeemedCount: z.number().int().nonnegative().max(10000),
    // Independent processed totals in cents from the Payments screen. Only
    // one posted statement per UTC processing date is supported.
    processed: z.record(day, z.number().int().nonnegative().safe()),
    // Full corrected statements reviewed against See all transactions. Never
    // promote an orphaned line just because a replacement has a similar value.
    reviewed: z.array(settlement).default([]),
    earlier: z.array(settlement).default([]),
  })
  .strict();
export type Controls = z.infer<typeof controlsSchema>;
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
function parseCSV(source: string, fields: string[]) {
  check(source.length <= 16 * 1024 * 1024, 'File too large');
  const { data, errors } = Papa.parse(source, { skipEmptyLines: 'greedy', delimiter: ',' });
  check(!errors.length && data.length >= 1 && data.length <= 20001, 'Check CSV structure');
  const [headers, ...rows] = data as string[][];
  check(
    new Set(headers).size === headers.length && fields.every((h) => headers.includes(h)),
    'Check report headers',
  );
  const indices = fields.map((h) => headers.indexOf(h));
  return rows.map((row) => {
    check(row.length <= headers.length, 'Unexpected extra columns');
    return indices.map((i) => row[i]?.trim() ?? '');
  });
}
function money(value: string) {
  check(/^-?\d{1,7}(\.\d{1,2})?$/.test(value), 'Invalid payment amount');
  const [whole, part = ''] = value.replace('-', '').split('.');
  return (value.startsWith('-') ? -1 : 1) * (Number(whole) * 100 + Number(part.padEnd(2, '0')));
}
const eastern = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function localDate(value: string) {
  check(/^\d{4}-\d\d-\d\d( (?:0[1-9]|1[0-2]):[0-5]\d [AP]M)?$/.test(value), 'Check report date format');
  return day.parse(value.slice(0, 10));
}
function paidDate(value: string) {
  // The export renders the UTC statement date at midnight in Eastern time.
  // Do not shift date-only exports or the Eastern redemption date.
  const d = localDate(value);
  if (d === value) return d;
  check(/ (07|08):00 PM$/.test(value), 'Check statement timezone');
  const at = new Date(Date.parse(d) + 86400000);
  const hour = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
    .format(at)
    .replace(/\s+/g, ' ');
  check(value.endsWith(hour), 'Unexpected statement offset');
  return at.toISOString().slice(0, 10);
}
function groupLines(lines: Group[]) {
  const grouped = new Map<string, Group>();
  for (const g of lines) {
    const key = [g.redeemed, g.option, g.promo, g.base].join('/');
    const old = grouped.get(key);
    if (old) old.count += g.count;
    else grouped.set(key, { ...g });
  }
  return [...grouped.values()].sort(
    (a, b) =>
      a.redeemed.localeCompare(b.redeemed) ||
      a.option.localeCompare(b.option) ||
      a.base - b.base ||
      Number(a.promo) - Number(b.promo),
  );
}

export function checkImportTarget(action: string, environment: string, target: string, url: string) {
  const test = action === '--apply-test' && environment === 'test' && target === 'neon-neat-tst';
  const prod = action === '--apply-production' && environment === 'production' &&
    target === 'ohlq-field-crm' && url === 'https://crm.echospirits.com';
  check(test || prod, 'Verify the Neat deployment and explicit import target');
}

// Import complete exports. A new run may settle previously pending vouchers
// but must never silently remove history or change a reconciled payment.
export function checkReplacement(old: Ledger | undefined, next: Ledger) {
  if (!old) return;
  check(
    next.from <= old.from && next.through >= old.through && next.vouchersFrom <= old.vouchersFrom,
    'Coverage would shrink',
  );
  const receipts = new Map(next.payments.map((b) => [b.paid, b]));
  for (const b of old.payments) {
    const updated = receipts.get(b.paid);
    check(
      updated &&
        b.net === updated.net &&
        b.deduction === updated.deduction &&
        isDeepStrictEqual(groupLines(b.groups), groupLines(updated.groups)),
      'Review a changed historical payment',
    );
  }
  const totals = (v: Ledger) => {
    const counts = new Map<string, number>();
    for (const g of [...v.pending, ...v.payments.flatMap((b) => b.groups)]) {
      const key = g.redeemed + g.option;
      counts.set(key, (counts.get(key) ?? 0) + g.count);
    }
    return counts;
  };
  const incoming = totals(next);
  for (const [key, count] of totals(old))
    check((incoming.get(key) ?? 0) >= count, 'Review missing redemptions');
}

export function reconcileGroupon(payments: string, redeemed: string, input: unknown): Ledger {
  const c = controlsSchema.parse(input);
  check(c.from <= c.vouchersFrom && c.vouchersFrom <= c.through, 'Check coverage dates');
  const vouchers = new Map<string, { redeemed: string; option: Package }>();
  for (const [id, event, deal, optionName, when, refund] of parseCSV(redeemed, [
    'Groupon No.',
    'Payable Event',
    'Deal permalink',
    'Option Name',
    'Redeemed at / Check in date',
    'Refunded at',
  ])) {
    const date = localDate(when);
    if (date < c.vouchersFrom || date > c.through) continue;
    const option = options.get(optionName);
    check(
      id && !vouchers.has(id) && option && event === 'redeemed' && deal === campaign && !refund,
      'Review duplicate, refunded or unrecognized redemptions',
    );
    vouchers.set(id, { redeemed: date, option });
  }
  check(vouchers.size === c.redeemedCount, 'Voucher count differs from the independent control');
  const paidIds = new Set<string>();
  const settled = new Map<string, { ref: string; groups: Group[]; deduction: number }>();
  const voided = new Map<string, { id: string; group: Group }[]>();
  for (const [
    ref,
    at,
    status,
    type,
    deal,
    name,
    count,
    amount,
    currency,
    term,
    id,
    when,
    event,
    changed,
  ] of parseCSV(payments, [
    'ACH/Check Number',
    'Date Processed',
    'Payment Status',
    'Payment Type',
    'Deal Permalink',
    'Option Name',
    'Voucher Count',
    'Payment',
    'Currency',
    'Payment Term',
    'Groupon Number',
    'Redeemed Date',
    'Transaction Status',
    'Status Change Date',
  ])) {
    const paid = paidDate(at);
    check(
      ref && currency === 'USD' && (status === 'Processed' || status === 'Voided'),
      'Review pending statements or currency',
    );
    if (status === 'Processed') {
      check(Object.hasOwn(c.processed, paid), 'Payment missing from processed controls');
      if (!settled.has(paid)) settled.set(paid, { ref, groups: [], deduction: 0 });
      check(settled.get(paid)!.ref === ref, 'Review multiple payments for one day');
    }
    const value = money(amount);
    if (type === 'Groupon Promotions') {
      check(!id && !count && !deal && value <= 0, 'Check promotional adjustments');
      if (status === 'Processed') settled.get(paid)!.deduction -= value;
      continue;
    }
    const option = options.get(name);
    check(
      id &&
        deal === campaign &&
        option &&
        count === '1' &&
        event === 'redeemed' &&
        term === 'Pay On Redemption' &&
        ['Promo', 'Standard'].includes(type) &&
        value >= 0,
      'Review campaign, refund or unexpected payment terms',
    );
    const voucher = vouchers.get(id);
    check(!changed || /Z$|[+-]\d\d:\d\d$/.test(changed), 'Check payment status date');
    const statusDate = changed ? eastern.format(new Date(changed)) : '';
    const date = when ? localDate(when) : voucher?.redeemed;
    check(
      date &&
        (!statusDate || date === statusDate) &&
        ((date < c.vouchersFrom && !voucher) ||
          (voucher && voucher.redeemed === date && voucher.option === option)),
      'Check redemption date and option',
    );
    const group = { redeemed: date, option, count: 1, base: value, promo: type === 'Promo' };
    if (status === 'Voided') {
      const list = voided.get(paid) ?? [];
      list.push({ id, group });
      voided.set(paid, list);
    } else {
      check(!paidIds.has(id), 'Duplicate processed voucher');
      paidIds.add(id);
      settled.get(paid)!.groups.push(group);
    }
  }
  check(settled.size === Object.keys(c.processed).length, 'Incomplete statement export');
  const reviews = new Map(c.reviewed.map((r) => [r.paid, r]));
  check(reviews.size === c.reviewed.length, 'Duplicate statement review');
  const receipts: Settlement[] = [...c.earlier];
  check(
    receipts.every((r) => r.paid < c.vouchersFrom),
    'Historical statements overlap redemption coverage',
  );
  for (const [paid, entry] of settled) {
    const review = reviews.get(paid);
    if (review) {
      const extra = (voided.get(paid) ?? []).filter((x) => !paidIds.has(x.id));
      check(
        extra.length && extra.every((x) => vouchers.has(x.id) && !paidIds.has(x.id)),
        'Check independently verified replacement',
      );
      for (const x of extra) {
        check(!paidIds.has(x.id), 'Duplicate replacement voucher');
        paidIds.add(x.id);
        entry.groups.push(x.group);
      }
      check(
        review.net === c.processed[paid] &&
          review.deduction === entry.deduction &&
          JSON.stringify(groupLines(review.groups)) === JSON.stringify(groupLines(entry.groups)),
        'Corrected statement must match the verified replacement exactly',
      );
      reviews.delete(paid);
    }
    receipts.push(
      settlement.parse({
        paid,
        net: c.processed[paid],
        deduction: entry.deduction,
        groups: groupLines(entry.groups),
      }),
    );
  }
  check(!reviews.size, 'Missing replacement payment');
  const pending = new Map<string, Ledger['pending'][number]>();
  for (const [id, v] of vouchers) {
    if (paidIds.has(id)) continue;
    const key = v.redeemed + v.option;
    const current = pending.get(key);
    if (current) current.count++;
    else pending.set(key, { ...v, count: 1 });
  }
  return ledgerSchema.parse({
    from: c.from,
    vouchersFrom: c.vouchersFrom,
    through: c.through,
    payments: receipts.sort((a, b) => a.paid.localeCompare(b.paid)),
    pending: [...pending.values()],
  });
}
