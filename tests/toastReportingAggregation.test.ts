import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateToastBusinessDay, collectToastAffectedBusinessDates, type AggregateToastBusinessDayInput } from '../lib/toastReporting/aggregation';
import { CUSTOM_REFUNDS_CATEGORY_KEY, SERVICE_CHARGES_CATEGORY_KEY, UNCATEGORIZED_CATEGORY_KEY,
  type ToastCheck, type ToastOrder, type ToastRefundDetails, type ToastSelection } from '../lib/toastReporting/types';

// Structural examples only: no production amounts, check IDs, names or credentials.
const id = (value: number) => `00000000-0000-0000-0000-${value.toString(16).padStart(12, '0')}`;
const restaurantGuid = id(1);
const bar = id(10);
const shop = id(11);
const categories = [{ guid: bar, name: 'Cocktails' }, { guid: shop, name: 'Wine To-Go' }];
const categoryGroups = { [bar]: 'BAR' as const, [UNCATEGORIZED_CATEGORY_KEY]: 'BAR' as const };
function selection(overrides: Partial<ToastSelection> = {}): ToastSelection {
  return { guid: id(100), salesCategory: { guid: bar }, quantity: 1, preDiscountPrice: 20, price: 18,
    voided: false, deferred: false, modifiers: [], ...overrides };
}
function check(overrides: Partial<ToastCheck> = {}): ToastCheck {
  return { guid: id(20), amount: 18, voided: false, deleted: false,
    selections: [selection()], appliedServiceCharges: [], payments: [], ...overrides };
}
function order(overrides: Partial<ToastOrder> = {}): ToastOrder {
  return { guid: id(2), businessDate: 20261219, modifiedDate: '2026-12-20T02:00:00.000Z',
    numberOfGuests: 2, voided: false, deleted: false, checks: [check()], ...overrides };
}
function aggregate(overrides: Partial<AggregateToastBusinessDayInput> = {}) {
  return aggregateToastBusinessDay({ restaurantGuid, businessDate: 20261219, categories, categoryGroups, orders: [order()], ...overrides });
}
function refund(overrides: Partial<ToastRefundDetails> = {}): ToastRefundDetails {
  return { refundAmount: 18, taxRefundAmount: 1.8, refundBusinessDate: 20261221,
    refundTransaction: { guid: id(40) }, ...overrides };
}
function refundedOrder(details: ToastRefundDetails = refund(), paymentAmount = 19.8): ToastOrder {
  return order({ modifiedDate: '2026-12-21T16:00:00.000Z', checks: [check({
    selections: [selection({ refundDetails: details })], payments: [{ guid: id(30), amount: 19.8, tipAmount: 2,
      refundStatus: 'FULL', refund: { refundAmount: paymentAmount, tipRefundAmount: 0,
        refundBusinessDate: 20261221, refundTransaction: { guid: id(40) } } }],
  })] });
}
const codes = (result: ReturnType<typeof aggregate>) => result.observations.map(value => value.code);

test('Toast uses extended net prices once, includes unpaid checks and preserves monetary equations', () => {
  const result = aggregate();
  assert.equal(result.publishable, true);
  assert.equal(result.businessDate, '2026-12-19');
  assert.equal(result.totals.grossSales, '20.0000');
  assert.equal(result.totals.discounts, '2.0000');
  assert.equal(result.totals.netSales, '18.0000');
  assert.equal(result.totals.validOrderCount, 1);
  assert.equal(result.totals.checkCount, 1);
  assert.equal(result.totals.guestCount, 2);
  assert.equal(result.categories[0].quantity, '1.0000');
});

test('Toast split checks preserve exact sales and leave only the unrepresentable item count unknown', () => {
  for (const quantity of [1 / 3, '0.3333333333333333']) {
    const result = aggregate({ orders: [order({ checks: [check({ amount: 12, selections: [
      selection({ quantity, price: '3.12', preDiscountPrice: '3.12', modifiers: [
        selection({ guid: id(104), quantity, price: 1, preDiscountPrice: 1 }),
      ] }),
      selection({ guid: id(101), price: '4.88', preDiscountPrice: '4.88' }),
      selection({ guid: id(102), salesCategory: { guid: shop }, quantity: '0.2500', price: 4, preDiscountPrice: 4 }),
    ] })] })] });
    assert.equal(result.publishable, true);
    assert.equal(result.totals.netSales, '12.0000');
    assert.equal(result.totals.controlDifference, '0.0000');
    assert.equal(result.categories.find(row => row.categoryGuid === bar)?.quantity, null);
    assert.equal(result.categories.find(row => row.categoryGuid === bar)?.netSales, '8.0000');
    assert.equal(result.categories.find(row => row.categoryGuid === shop)?.quantity, '0.2500');
    assert.ok(result.observations.some(o => o.code === 'QUANTITY_PRECISION' && o.severity === 'warning'));
  }
});

test('Toast rejects bad counts, excess monetary precision and unbalanced checks even on split items', () => {
  for (const values of [{ quantity: -1 }, { quantity: 1e13 }, { quantity: 'NaN' }, { quantity: Infinity },
    { quantity: 1 / 3, price: '18.00001' }, { quantity: 1 / 3, preDiscountPrice: 20.00001 },
    { quantity: 1 / 3, price: '17.99' }]) {
    const result = aggregate({ orders: [order({ checks: [check({ selections: [selection(values)] })] })] });
    assert.equal(result.publishable, false);
    assert.ok(result.observations.some(o => o.severity === 'error'));
  }
});

test('Toast nested modifiers are not counted twice and mixed categories use exclusive components', () => {
  const child = selection({ guid: id(101), salesCategory: { guid: shop }, preDiscountPrice: 8, price: 8, optionGroupPricingMode: 'ADJUSTS_PRICE' });
  const result = aggregate({ orders: [order({ checks: [check({ selections: [selection({ quantity: 3, modifiers: [child] })] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.netSales, '18.0000');
  assert.equal(result.categories.find(value => value.categoryGuid === bar)?.netSales, '10.0000');
  const wine = result.categories.find(value => value.categoryGuid === shop)!;
  assert.equal(wine.netSales, '8.0000');
  assert.equal(wine.groupName, 'SPIRIT_SHOP');
  assert.equal(wine.quantity, null);
  assert.ok(codes(result).includes('MODIFIER_CATEGORY_ALLOCATION'));
});

test('Toast same-category modifiers preserve parent item quantity without adding modifier counts', () => {
  const nested = selection({ guid: id(102), quantity: 2, preDiscountPrice: 2, price: 2 });
  const child = selection({ guid: id(101), quantity: 2, preDiscountPrice: 6, price: 5, modifiers: [nested] });
  const result = aggregate({ orders: [order({ checks: [check({ amount: 15,
    selections: [selection({ quantity: 2, preDiscountPrice: 18, price: 15, modifiers: [child] })] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.netSales, '15.0000');
  assert.equal(result.categories[0].quantity, '2.0000');
});

test('Toast group-priced additive modifiers allocate their actual charge to the modifier category', () => {
  const child = selection({ guid: id(101), salesCategory: { guid: shop }, preDiscountPrice: 3, price: 3,
    optionGroupPricingMode: 'FIXED_PRICE' });
  const result = aggregate({ orders: [order({ checks: [check({ amount: 15,
    selections: [selection({ preDiscountPrice: 15, price: 15, modifiers: [child] })] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.controlDifference, '0.0000');
  assert.equal(result.categories.find(value => value.categoryGuid === bar)?.netSales, '12.0000');
  assert.equal(result.categories.find(value => value.categoryGuid === shop)?.netSales, '3.0000');
  assert.ok(!codes(result).includes('COMPLEX_MODIFIER_ALLOCATION'));
});

test('Toast fully comped inclusive selections cannot create sales from unchanged modifier list prices', () => {
  const child = selection({ guid: id(101), salesCategory: null, preDiscountPrice: 4, price: 4, optionGroupPricingMode: 'ADJUSTS_PRICE' });
  const result = aggregate({ orders: [order({ checks: [check({ amount: 0,
    selections: [selection({ preDiscountPrice: 16, price: 0, modifiers: [child] })] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.netSales, '0.0000');
  assert.equal(result.totals.grossSales, '16.0000');
  assert.equal(result.totals.discounts, '16.0000');
  assert.equal(result.totals.controlDifference, '0.0000');
  assert.ok(codes(result).includes('COMPED_MODIFIER_PRICE_IGNORED'));
  assert.ok(result.categories.every(value => value.netSales === '0.0000'));
});

test('Toast partial discounts within one category use its inclusive total without guessing cross-category shares', () => {
  const child = selection({ guid: id(101), preDiscountPrice: 8, price: 8 });
  const result = aggregate({ orders: [order({ checks: [check({ amount: 2,
    selections: [selection({ price: 2, modifiers: [child] })] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.categories.length, 1);
  assert.equal(result.totals.netSales, '2.0000');
  assert.equal(result.totals.discounts, '18.0000');
  assert.equal(result.categories[0].quantity, '1.0000');
});

test('Toast uncategorized size and add-on modifiers stay with the parent category under partial discounts', () => {
  const size = selection({ guid: id(101), salesCategory: null, preDiscountPrice: 12, price: 12,
    optionGroupPricingMode: 'REPLACES_PRICE' });
  const mixer = selection({ guid: id(102), salesCategory: null, preDiscountPrice: 2, price: 2,
    optionGroupPricingMode: 'FIXED_PRICE' });
  const result = aggregate({ orders: [order({ checks: [check({ amount: 7, selections: [
    selection({ quantity: 2, preDiscountPrice: 14, price: 7, modifiers: [size, mixer] }),
  ] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.controlDifference, '0.0000');
  assert.equal(result.categories.length, 1);
  assert.equal(result.categories[0].categoryGuid, bar);
  assert.equal(result.categories[0].grossSales, '14.0000');
  assert.equal(result.categories[0].discounts, '7.0000');
  assert.equal(result.categories[0].netSales, '7.0000');
  assert.equal(result.categories[0].quantity, '2.0000');
});

test('Toast explicit modifier categories override inheritance and their uncategorized descendants inherit that override', () => {
  const nested = selection({ guid: id(102), salesCategory: null, preDiscountPrice: 2, price: 2,
    optionGroupPricingMode: 'ADJUSTS_PRICE' });
  const child = selection({ guid: id(101), salesCategory: { guid: shop }, preDiscountPrice: 5, price: 5,
    optionGroupPricingMode: 'ADJUSTS_PRICE', modifiers: [nested] });
  const result = aggregate({ orders: [order({ checks: [check({ selections: [selection({ modifiers: [child] })] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.categories.find(value => value.categoryGuid === shop)?.netSales, '5.0000');
  assert.equal(result.categories.find(value => value.categoryGuid === bar)?.netSales, '13.0000');
  assert.equal(result.categories.some(value => value.categoryKey === UNCATEGORIZED_CATEGORY_KEY), false);
});

test('Toast unsupported partial-discount or replacement modifier allocation blocks publication', () => {
  const child = selection({ guid: id(101), salesCategory: { guid: shop }, preDiscountPrice: 8, price: 8 });
  const discounted = aggregate({ orders: [order({ checks: [check({ amount: 2,
    selections: [selection({ price: 2, modifiers: [child] })] })] })] });
  assert.equal(discounted.publishable, false);
  assert.ok(codes(discounted).includes('SELECTION_PRICE_INCONSISTENT'));
  const replacement = aggregate({ orders: [order({ checks: [check({ selections: [selection({ modifiers: [{ ...child, optionGroupPricingMode: 'REPLACES_PRICE' }] })] })] })] });
  assert.equal(replacement.publishable, false);
  assert.ok(codes(replacement).includes('COMPLEX_MODIFIER_ALLOCATION'));
});

test('Toast excludes voids, deleted/waste/test orders, deferred sales and house-account payments', () => {
  const retained = order({ checks: [check({ amount: 93, selections: [selection(),
    selection({ guid: id(101), preDiscountPrice: 50, price: 50, deferred: true }),
    selection({ guid: id(102), preDiscountPrice: 25, price: 25, selectionType: 'HOUSE_ACCOUNT_PAY_BALANCE' }),
    selection({ guid: id(103), preDiscountPrice: 20, price: 20, voided: true }),
  ] })] });
  const result = aggregate({ orders: [retained, order({ guid: id(3), voided: true, checks: [] }),
    order({ guid: id(4), deleted: true, checks: [] }), order({ guid: id(5), excessFood: true, checks: [] }),
    order({ guid: id(6), createdInTestMode: true, checks: [] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.netSales, '18.0000');
  assert.equal(result.totals.validOrderCount, 1);
});

test('Toast eligible service charges are separate; gratuity and fundraising do not become revenue', () => {
  const result = aggregate({ orders: [order({ checks: [check({ amount: 25, appliedServiceCharges: [
    { guid: id(50), chargeAmount: 5, gratuity: false, serviceChargeCategory: 'SERVICE_CHARGE' },
    { guid: id(51), chargeAmount: 10, gratuity: true },
    { guid: id(52), chargeAmount: 2, gratuity: false, serviceChargeCategory: 'FUNDRAISING_CAMPAIGN' },
  ] })] })] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.grossSales, '20.0000');
  assert.equal(result.totals.serviceCharges, '5.0000');
  assert.equal(result.totals.netBeforeRefunds, '23.0000');
  assert.equal(result.categories.find(value => value.categoryKey === SERVICE_CHARGES_CATEGORY_KEY)?.netSales, '5.0000');
});

test('Toast refunds reduce revenue on refund business date and exclude tax, without double-subtracting payments', () => {
  const source = refundedOrder();
  const originalDay = aggregate({ orders: [source] });
  assert.equal(originalDay.totals.netSales, '18.0000');
  const refundDay = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(refundDay.publishable, true);
  assert.equal(refundDay.totals.refunds, '18.0000');
  assert.equal(refundDay.totals.netSales, '-18.0000');
  assert.equal(refundDay.totals.unallocated, '0.0000');
  assert.equal(refundDay.totals.validOrderCount, 0);
});

test('Toast parent refund totals include nested modifiers; categories retain their own refunded share', () => {
  const source = refundedOrder();
  source.checks[0].selections[0].modifiers = [selection({ guid: id(101), salesCategory: { guid: shop }, price: 8, preDiscountPrice: 8,
    refundDetails: refund({ refundAmount: 8, taxRefundAmount: 0.8 }) })];
  const result = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.refunds, '18.0000');
  assert.equal(result.categories.find(value => value.categoryGuid === bar)?.refunds, '10.0000');
  assert.equal(result.categories.find(value => value.categoryGuid === shop)?.refunds, '8.0000');
});

test('Toast finds child-only refunds and can use the matching payment business date for older component shapes', () => {
  const source = refundedOrder();
  source.checks[0].selections[0].refundDetails = null;
  source.checks[0].selections[0].modifiers = [selection({ guid: id(101), price: 5, preDiscountPrice: 5,
    refundDetails: refund({ refundAmount: 5, taxRefundAmount: 0.5, refundBusinessDate: null }) })];
  source.checks[0].payments[0].refund!.refundAmount = 5.5;
  const result = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.refunds, '5.0000');
});

test('Toast uncategorized modifier refunds retain the parent sale category without double-counting', () => {
  const source = refundedOrder();
  source.checks[0].selections[0].modifiers = [selection({ guid: id(101), salesCategory: null,
    preDiscountPrice: 5, price: 5, refundDetails: refund({ refundAmount: 5, taxRefundAmount: 0.5 }) })];
  const result = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(result.publishable, true);
  assert.equal(result.categories.length, 1);
  assert.equal(result.categories[0].categoryGuid, bar);
  assert.equal(result.categories[0].refunds, '18.0000');
  assert.equal(result.totals.unallocated, '0.0000');
});

test('Toast tax-only and tip-only refunds never decrease product net sales', () => {
  const taxOnly = aggregate({ businessDate: 20261221, orders: [], refundOrders: [refundedOrder(refund({ refundAmount: 0 }), 1.8)] });
  assert.equal(taxOnly.publishable, true);
  assert.equal(taxOnly.totals.netSales, '0.0000');
  const source = refundedOrder();
  source.checks[0].selections[0].refundDetails = null;
  source.checks[0].payments[0].refund!.refundAmount = 0;
  source.checks[0].payments[0].refund!.tipRefundAmount = 2;
  const tipOnly = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(tipOnly.publishable, true);
  assert.equal(tipOnly.totals.netSales, '0.0000');
});

test('Toast service, gratuity and deferred refunds reconcile payments while reducing only eligible revenue', () => {
  const source = refundedOrder(refund({ refundAmount: 50, taxRefundAmount: 0 }), 66.5);
  source.checks[0].selections[0].deferred = true;
  source.checks[0].appliedServiceCharges = [
    { guid: id(50), chargeAmount: 5, gratuity: false, refundDetails: refund({ refundAmount: 5, taxRefundAmount: 1.5 }) },
    { guid: id(51), chargeAmount: 10, gratuity: true, refundDetails: refund({ refundAmount: 10, taxRefundAmount: 0 }) },
  ];
  const result = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.refunds, '5.0000');
  assert.equal(result.totals.serviceChargeRefunds, '5.0000');
});

test('Toast explicit custom refunds remain separate from product categories; overlapping fields fail closed', () => {
  const source = refundedOrder();
  source.checks[0].selections[0].refundDetails = null;
  source.checks[0].payments[0].refund!.refundAmount = 5;
  source.checks[0].refundDetails = [refund({ refundAmount: 0, taxRefundAmount: 0, openAmountRefund: 5 })];
  const result = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(result.publishable, true);
  assert.equal(result.totals.customRefunds, '5.0000');
  assert.equal(result.categories[0].categoryKey, CUSTOM_REFUNDS_CATEGORY_KEY);
  assert.equal(result.categories[0].netBeforeRefunds, '0.0000');
  assert.equal(result.categories[0].netSales, '-5.0000');
  source.checks[0].refundDetails[0].refundAmount = 5;
  const ambiguous = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(ambiguous.publishable, false);
  assert.equal(ambiguous.totals.netSales, '0.0000');
  assert.equal(ambiguous.totals.unallocated, '5.0000');
  assert.ok(codes(ambiguous).includes('AMBIGUOUS_CUSTOM_REFUND'));
});

test('Toast missing refund details produce an unallocated exception, never balancing negative sales', () => {
  const source = refundedOrder();
  source.checks[0].selections[0].refundDetails = null;
  const result = aggregate({ businessDate: 20261221, orders: [], refundOrders: [source] });
  assert.equal(result.publishable, false);
  assert.equal(result.totals.unallocated, '19.8000');
  assert.equal(result.totals.netSales, '0.0000');
  assert.equal(result.categories.length, 0);
});

test('Toast unknown categories require explicit mapping; null category has its own stable identity', () => {
  const unknown = aggregate({ orders: [order({ checks: [check({ selections: [selection({ salesCategory: { guid: id(99) } })] })] })] });
  assert.equal(unknown.publishable, false);
  assert.equal(unknown.categories[0].groupName, 'UNMAPPED');
  const uncategorized = aggregate({ orders: [order({ checks: [check({ selections: [selection({ salesCategory: null })] })] })] });
  assert.equal(uncategorized.publishable, true);
  assert.equal(uncategorized.categories[0].categoryGuid, null);
  assert.equal(uncategorized.categories[0].categoryKey, UNCATEGORIZED_CATEGORY_KEY);
  assert.equal(uncategorized.categories[0].groupName, 'BAR');
});

test('Toast duplicate snapshots are idempotent and newer corrections replace older amounts', () => {
  const original = order();
  const same = aggregate({ orders: [original, structuredClone(original)] });
  assert.equal(same.publishable, true);
  assert.equal(same.totals.netSales, '18.0000');
  const changed = order({ modifiedDate: '2026-12-20T03:00:00.000Z', checks: [check({ amount: 16, selections: [selection({ price: 16 })] })] });
  const corrected = aggregate({ orders: [original], refundOrders: [changed] });
  assert.equal(corrected.totals.netSales, '16.0000');
  const conflict = aggregate({ orders: [original, { ...changed, modifiedDate: original.modifiedDate }] });
  assert.equal(conflict.publishable, false);
  assert.ok(codes(conflict).includes('CONFLICTING_ORDER_SNAPSHOT'));
});

test('Toast exact decimal amounts survive aggregation and opposite check errors cannot cancel the publication block', () => {
  const decimal = aggregate({ orders: [order({ checks: [check({ amount: '0.3001', selections: [
    selection({ preDiscountPrice: '0.1', price: '0.1' }), selection({ guid: id(101), preDiscountPrice: '0.2001', price: '0.2001' }),
  ] })] })] });
  assert.equal(decimal.publishable, true);
  assert.equal(decimal.totals.netSales, '0.3001');
  const errors = aggregate({ orders: [order({ checks: [check({ amount: 19 }),
    check({ guid: id(21), amount: 17, selections: [selection({ guid: id(101) })] })] })] });
  assert.equal(errors.totals.controlDifference, '0.0000');
  assert.equal(errors.publishable, false);
  assert.equal(errors.observations.filter(value => value.code === 'CHECK_TOTAL_MISMATCH').length, 2);
});

test('Toast zero days differ from invalid amounts or missing guest counts', () => {
  const empty = aggregate({ orders: [] });
  assert.equal(empty.publishable, true);
  assert.equal(empty.totals.validOrderCount, 0);
  assert.equal(empty.totals.netSales, '0.0000');
  const missingGuests = aggregate({ orders: [order({ numberOfGuests: null })] });
  assert.equal(missingGuests.totals.guestCount, null);
  const invalid = order();
  delete (invalid.checks[0].selections[0] as Partial<ToastSelection>).price;
  const bad = aggregate({ orders: [invalid] });
  assert.equal(bad.publishable, false);
  assert.ok(codes(bad).includes('INVALID_ORDER'));
});

test('Toast changed-order dates include original, nested, payment, service and custom refund business dates', () => {
  const source = refundedOrder();
  source.checks[0].selections[0].modifiers = [selection({ guid: id(101), refundDetails: refund({ refundBusinessDate: 20261222 }) })];
  source.checks[0].appliedServiceCharges = [{ guid: id(50), chargeAmount: 1, gratuity: false, refundDetails: refund({ refundBusinessDate: 20261223 }) }];
  source.checks[0].refundDetails = [refund({ refundBusinessDate: 20261224 })];
  assert.deepEqual(collectToastAffectedBusinessDates([source, source]), ['2026-12-19', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
});
