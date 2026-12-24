import { z } from 'zod';

// Only these aggregate fields may cross the reporting boundary. Monetary
// values are integer USD cents. A purchase for four is one voucher.
export const packages = {
  pair: { seats: 2, label: 'Two' },
  four: { seats: 4, label: 'Four' },
  pairGlass: { seats: 2, label: 'Two with glasses' },
  fourGlass: { seats: 4, label: 'Four with glasses' },
} as const;
export type Package = keyof typeof packages;
export const day = z
  .string()
  .regex(/^20\d\d-\d\d-\d\d$/)
  .refine((s) => {
    const ms = Date.parse(s);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
  });
const count = z.number().int().positive().max(10000);
const cents = z.number().int().nonnegative().max(100000000);
const option = z.enum(['pair', 'four', 'pairGlass', 'fourGlass']);
const redemption = z.object({ redeemed: day, option, count }).strict();
const line = redemption.extend({ base: cents, promo: z.boolean() }).strict();
export type Group = z.infer<typeof line>;
export const settlement = z
  .object({
    paid: day,
    net: cents,
    deduction: cents,
    groups: z.array(line).min(1).max(500),
  })
  .strict()
  .refine((b) => {
    const sum = b.groups.reduce((a, g) => a + g.base * g.count, 0);
    const promos = b.groups.reduce((a, g) => a + (g.promo ? g.base * g.count : 0), 0);
    return (
      sum === b.net + b.deduction && b.deduction <= promos && b.groups.every((g) => g.redeemed <= b.paid)
    );
  }, 'Unbalanced Groupon settlement');
export type Settlement = z.infer<typeof settlement>;
export const ledgerSchema = z
  .object({
    from: day,
    vouchersFrom: day,
    through: day,
    payments: z.array(settlement).max(1000),
    pending: z.array(redemption).max(5000),
  })
  .strict()
  .refine((v) => {
    const dates = new Set(v.payments.map((b) => b.paid));
    return (
      dates.size === v.payments.length &&
      v.from <= v.vouchersFrom &&
      v.vouchersFrom <= v.through &&
      v.payments.every((b) => b.paid <= v.through && b.groups.every((g) => g.redeemed >= v.from)) &&
      v.pending.every((g) => g.redeemed >= v.vouchersFrom && g.redeemed <= v.through)
    );
  }, 'Check duplicate payment dates or coverage');
export type Ledger = z.infer<typeof ledgerSchema>;

export function grouponSummary(ledger: Ledger | undefined, span: { start: string; end: string }) {
  if (!ledger || span.start > span.end || span.start < ledger.from || span.start > ledger.through)
    return null;
  const inRange = (g: { redeemed: string }) => g.redeemed >= span.start && g.redeemed <= span.end;
  const batches: Settlement[] = [];
  let vouchers = 0,
    seats = 0,
    paidCount = 0,
    deduction = 0,
    net = 0,
    unresolved = 0,
    pooled = 0;
  function include(g: { count: number; option: Package }) {
    vouchers += g.count;
    seats += g.count * packages[g.option].seats;
  }
  for (const g of ledger.pending.filter(inRange)) include(g);
  for (const payment of ledger.payments) {
    const selected = payment.groups.filter(inRange);
    if (!selected.length) continue;
    selected.forEach(include);
    const hasPromoOutside = payment.deduction > 0 && payment.groups.some((g) => g.promo && !inRange(g));
    // A single pooled deduction cannot be split across months by guessing.
    const groups = selected.filter((g) => {
      if (!hasPromoOutside || !g.promo) return true;
      unresolved += g.count;
      return false;
    });
    if (!groups.length) continue;
    const promos = groups.reduce((n, g) => n + (g.promo ? g.count : 0), 0);
    const discount = promos ? payment.deduction : 0;
    const amount = groups.reduce((n, g) => n + g.base * g.count, 0) - discount;
    if (discount && promos > 1) pooled += promos;
    paidCount += groups.reduce((n, g) => n + g.count, 0);
    net += amount;
    deduction += discount;
    batches.push({ paid: payment.paid, groups, deduction: discount, net: amount });
  }
  return {
    vouchers,
    seats,
    paidCount,
    net,
    deduction,
    unresolved,
    pooled,
    pending: vouchers - paidCount - unresolved,
    complete: span.end <= ledger.through && unresolved === 0 && paidCount === vouchers,
    through: ledger.through,
    statementsOnly: span.start < ledger.vouchersFrom,
    batches: batches.sort((a, b) => b.paid.localeCompare(a.paid)),
  };
}
export type GrouponSummary = NonNullable<ReturnType<typeof grouponSummary>>;
