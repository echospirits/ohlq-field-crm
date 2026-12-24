import { Decimal } from '@prisma/client/runtime/library';
import { initialToastReportingGroup } from '../toastReporting/config';
import { type ToastCategory, type ToastOrder, type ToastSelection } from '../toastReporting/types';
import { type Assignment, windowFor } from './guides';
import { type Evidence, type Sales } from './model';

export function categoryMap(categories: ToastCategory[]) {
  const map = new Map<string, keyof Sales>();
  for (const c of categories) {
    const group = initialToastReportingGroup(c.name);
    const key = c.name.trim().toLowerCase().replace(/\s+/g, ' ');
    if (group === 'BAR' || key === 'uncategorized') map.set(c.guid, 'bar');
    if (group === 'SPIRIT_SHOP')
      map.set(
        c.guid,
        key === 'spirit shop bottles' ? 'bottles' : key === 'spirit shop merch' ? 'merch' : 'shopOther',
      );
  }
  return map;
}
const local = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const stamp = (iso: string) => Date.parse(local.format(new Date(iso)).replace(' ', 'T') + 'Z');
const excluded = (s: ToastSelection) =>
  s.voided ||
  s.deferred ||
  ['HOUSE_ACCOUNT_PAY_BALANCE', 'TOAST_CARD_SELL', 'TOAST_CARD_RELOAD'].includes(s.selectionType ?? '');
const dollars = (n: string | number) => new Decimal(n);
const pennies = (n: Decimal) => n.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber();
function categoryConflict(s: ToastSelection, category: string | undefined): boolean {
  return s.modifiers.some(
    (m) =>
      !m.voided &&
      ((m.salesCategory && m.salesCategory.guid !== category && !dollars(m.price).isZero()) ||
        (m.refundDetails && !s.refundDetails) ||
        categoryConflict(m, m.salesCategory?.guid ?? category)),
  );
}
// Server is the assigned server on the order, not an audit trail of key presses.
// Selection prices include modifiers and allocated discounts. Never add modifier
// prices again. Ambiguous refunds and unsupported checks do not become zeroes.
export function attribute(
  a: Assignment,
  orders: readonly ToastOrder[],
  categories: Map<string, keyof Sales>,
): Evidence {
  const window = windowFor(a.session.start, a.session.end);
  const review: Evidence = { matched: true, status: 'review' };
  const sum = { bar: dollars(0), bottles: dollars(0), merch: dollars(0), shopOther: dollars(0) };
  const seen = new Set<string>();
  for (const order of orders) {
    if (order.deleted || order.voided || order.excessFood || order.createdInTestMode) continue;
    if (!order.server) {
      if (
        order.checks.some(
          (c) =>
            !c.voided &&
            !c.deleted &&
            c.selections.some((s) => {
              if (excluded(s)) return false;
              if (!s.createdDate) return true;
              const t = stamp(s.createdDate);
              return t >= window.from && t < window.until;
            }),
        )
      )
        return review;
      continue;
    }
    if (!a.servers.has(order.server.guid.toLowerCase())) continue;
    if (String(order.businessDate) !== a.session.start.slice(0, 10).replaceAll('-', '')) return review;
    for (const check of order.checks) {
      if (check.voided || check.deleted) continue;
      for (const item of check.selections) {
        if (excluded(item)) continue;
        if (!item.createdDate) return review;
        const at = stamp(item.createdDate);
        if (!Number.isFinite(at)) return review;
        if (at < window.from || at >= window.until) continue;
        if (seen.has(item.guid) || a.conflicts.some((t) => at >= t.from && at < t.until)) return review;
        seen.add(item.guid);
        if (check.refundDetails?.length || categoryConflict(item, item.salesCategory?.guid)) return review;
        const key = item.salesCategory ? categories.get(item.salesCategory.guid) : 'bar';
        if (!key) return review;
        const amount = dollars(item.price),
          refund = dollars(item.refundDetails?.refundAmount ?? 0);
        if (
          refund.isNegative() ||
          amount.lessThan(refund) ||
          Number(item.refundDetails?.openAmountRefund ?? 0) !== 0
        )
          return review;
        sum[key] = sum[key].plus(amount.minus(refund));
      }
      if (check.selections.some((s) => seen.has(s.guid))) {
        const discountTotal = check.selections
          .filter((s) => !s.voided)
          .reduce((n, s) => n.plus(s.price), dollars(0));
        const expected = check.appliedServiceCharges
          .filter((c) => !c.gratuity)
          .reduce((n, c) => n.plus(c.chargeAmount), discountTotal);
        if (pennies(expected.minus(check.amount)) !== 0) return review;
        // A later refund must be itemized, otherwise it cannot safely be assigned.
        if (check.payments.some((p) => p.refund || (p.refundStatus && p.refundStatus !== 'NONE'))) {
          const paid = check.payments.reduce((n, p) => n.plus(p.refund?.refundAmount ?? 0), dollars(0));
          const items = check.selections.reduce(
            (n, s) => n.plus(s.refundDetails?.refundAmount ?? 0).plus(s.refundDetails?.taxRefundAmount ?? 0),
            dollars(0),
          );
          if (paid.isZero() || !paid.equals(items)) return review;
        }
      }
    }
  }
  // A login elsewhere on the same business day is not evidence for this
  // session. A fully discounted or refunded eligible item still counts.
  if (!seen.size) return { matched: true, status: 'pending' };
  return {
    matched: true,
    status: 'verified',
    sales: {
      bar: pennies(sum.bar),
      bottles: pennies(sum.bottles),
      merch: pennies(sum.merch),
      shopOther: pennies(sum.shopOther),
    },
  };
}
