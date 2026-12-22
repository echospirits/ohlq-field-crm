import { Decimal } from '@prisma/client/runtime/library';
import {
  CUSTOM_REFUNDS_CATEGORY_KEY, SERVICE_CHARGES_CATEGORY_KEY, UNCATEGORIZED_CATEGORY_KEY,
  normalizeToastBusinessDate, toastCategorySchema, toastGuidSchema, toastOrderSchema, toastPaymentSchema,
  type ToastBusinessDateInput, type ToastCategory, type ToastCategorySourceKind, type ToastCategoryTotal,
  type ToastDayAggregation, type ToastMoney, type ToastOrder, type ToastPayment,
  type ToastRefundDetails, type ToastReportingGroup, type ToastSelection, type ToastValidationObservation,
} from './types';

// Clone rather than changing the Decimal configuration used by other domains.
const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });
const zero = () => new Money(0);
const moneyText = (value: Decimal) => value.toFixed(4);
const sum = (values: Decimal[]) => values.reduce((total, value) => total.plus(value), zero());
const groups = new Set<ToastReportingGroup>(['BAR', 'SPIRIT_SHOP', 'OTHER', 'UNMAPPED']);
const chargeTypes = new Set(['SERVICE_CHARGE', 'CREDIT_CARD_SURCHARGE', 'CASH_ROUNDING', 'FUNDRAISING_CAMPAIGN']);

type Context = Pick<ToastValidationObservation, 'orderGuid' | 'checkGuid' | 'selectionGuid' | 'refundTransactionGuid'>;
type Bucket = {
  categoryGuid: string | null;
  categoryKey: string;
  categoryName: string;
  sourceKind: ToastCategorySourceKind;
  groupName: ToastReportingGroup;
  gross: Decimal;
  net: Decimal;
  refunds: Decimal;
  quantity: Decimal | null;
};
type RefundGroup = { paymentAmount: Decimal | null; representedAmount: Decimal; context: Context };
type RefundComponent = { amount: Decimal; tax: Decimal };

export type AggregateToastBusinessDayInput = {
  restaurantGuid: string;
  businessDate: ToastBusinessDateInput;
  orders: readonly ToastOrder[];
  refundOrders?: readonly ToastOrder[];
  refundPayments?: readonly ToastPayment[];
  categories: readonly ToastCategory[];
  /** Historical category GUIDs, or __UNCATEGORIZED__, mapped by the operator. */
  categoryGroups?: Readonly<Record<string, ToastReportingGroup>>;
  /** Supply a fixed run timestamp to omit not-yet-fulfilled scheduled orders. */
  asOf?: string | Date;
};

/** Days that must be rebuilt after a changed order, including its refund dates. */
export function collectToastAffectedBusinessDates(orders: readonly ToastOrder[]): string[] {
  const dates = new Set<string>();
  const add = (value: number | null | undefined) => {
    if (value != null) dates.add(normalizeToastBusinessDate(value));
  };
  for (const order of orders) {
    add(order.businessDate);
    for (const check of order.checks) {
      for (const payment of check.payments) add(payment.refund?.refundBusinessDate);
      for (const charge of check.appliedServiceCharges) add(charge.refundDetails?.refundBusinessDate);
      for (const refund of check.refundDetails ?? []) add(refund.refundBusinessDate);
      const pending = check.selections.map(selection => ({ selection, depth: 0 }));
      while (pending.length) {
        const { selection, depth } = pending.pop()!;
        if (depth > 32) throw new Error('Toast modifier nesting exceeded the supported limit.');
        add(selection.refundDetails?.refundBusinessDate);
        for (const child of selection.modifiers) pending.push({ selection: child, depth: depth + 1 });
      }
    }
  }
  return [...dates].sort();
}

/**
 * Rebuild one restaurant business date from complete, authoritative snapshots.
 * Internal consistency is not external Toast-report certification. The caller
 * must retain a separate report-verification gate before publishing a new source.
 * Official contracts: doc.toasttab.com/openapi/orders/tag/Data-definitions/schema/
 * Selection/, RefundDetails/, Refund/, AppliedServiceCharge/, Check/.
 */
export function aggregateToastBusinessDay(input: AggregateToastBusinessDayInput): ToastDayAggregation {
  if (!toastGuidSchema.safeParse(input.restaurantGuid).success) throw new Error('A restaurant GUID is required.');
  const businessDate = normalizeToastBusinessDate(input.businessDate);
  const observations: ToastValidationObservation[] = [];
  const observed = new Set<string>();
  const buckets = new Map<string, Bucket>();
  const categories = new Map<string, ToastCategory>();
  const orders = new Map<string, ToastOrder>();
  const externalPayments = new Map<string, ToastPayment>();
  const seenChecks = new Set<string>();
  const seenSelections = new Set<string>();
  const seenPayments = new Set<string>();
  let validOrderCount = 0;
  let checkCount = 0;
  let guestCount: number | null = 0;
  let controlDifference = zero();
  let unallocated = zero();
  const asOf = input.asOf === undefined ? undefined : new Date(input.asOf).valueOf();
  if (asOf !== undefined && !Number.isFinite(asOf)) throw new Error('A valid aggregation timestamp is required.');

  function observe(code: string, message: string, context: Context = {}, amount?: Decimal, severity: 'error' | 'warning' = 'error') {
    const observation: ToastValidationObservation = {
      code, severity, message, ...context, ...(amount === undefined ? {} : { amount: moneyText(amount) }),
    };
    const identity = JSON.stringify(observation);
    if (!observed.has(identity)) { observed.add(identity); observations.push(observation); }
  }

  function amount(value: ToastMoney, context: Context, allowNegative = false): Decimal | null {
    try {
      const parsed = new Money(value);
      if (!parsed.isFinite() || parsed.abs().gt('1000000000000') || parsed.decimalPlaces() > 4
        || (!allowNegative && parsed.lt(0))) throw new Error();
      return parsed;
    } catch {
      observe('INVALID_AMOUNT', 'A source amount is missing, negative, too large, or more precise than supported.', context);
      return null;
    }
  }

  // Validated counts can carry more precision than the nullable category column.
  // Prices already include the split. Never multiply them by the item count.
  function itemQuantity(value: ToastSelection['quantity'], context: Context): Decimal | null {
    const count = new Money(value);
    if (!count.isFinite() || count.lt(0) || count.gt('1000000000000')) {
      observe('INVALID_QUANTITY', 'An item count is outside the supported range.', context);
      return null;
    }
    if (count.decimalPlaces() > 4) {
      observe('QUANTITY_PRECISION', 'The exact item count cannot be represented for this category.', context, undefined, 'warning');
      return null;
    }
    return count;
  }

  for (const raw of input.categories) {
    const parsed = toastCategorySchema.safeParse(raw);
    if (!parsed.success) { observe('INVALID_CATEGORY', 'A sales category could not be validated.'); continue; }
    const previous = categories.get(parsed.data.guid);
    if (previous && previous.name !== parsed.data.name) {
      observe('CONFLICTING_CATEGORY', 'A sales category has conflicting names.');
    }
    categories.set(parsed.data.guid, parsed.data);
  }
  for (const value of Object.values(input.categoryGroups ?? {})) {
    if (!groups.has(value)) observe('INVALID_CATEGORY_GROUP', 'A category has an invalid reporting group.');
  }

  function bucket(categoryGuid: string | null, context: Context, synthetic?: ToastCategorySourceKind): Bucket {
    const key = categoryGuid ?? UNCATEGORIZED_CATEGORY_KEY;
    const existing = buckets.get(key);
    if (existing) return existing;
    const category = categoryGuid ? categories.get(categoryGuid) : undefined;
    const sourceKind = synthetic ?? (categoryGuid ? 'SALES_CATEGORY' : 'UNCATEGORIZED');
    const isAdjustment = sourceKind === 'SERVICE_CHARGES' || sourceKind === 'CUSTOM_REFUNDS';
    const categoryName = sourceKind === 'SERVICE_CHARGES' ? 'Service Charges'
      : sourceKind === 'CUSTOM_REFUNDS' ? 'Custom Amount Refunds'
        : categoryGuid === null ? 'Uncategorized' : category?.name ?? 'Unknown sales category';
    let groupName = isAdjustment ? 'OTHER' as const : input.categoryGroups?.[key] ?? 'UNMAPPED';
    const normalizedName = categoryName.normalize('NFKC').toLowerCase().replace(/[\u2010-\u2015-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (normalizedName === 'wine to go') groupName = 'SPIRIT_SHOP';
    if (!groups.has(groupName)) groupName = 'UNMAPPED';
    if (!isAdjustment && categoryGuid && !category) {
      observe('UNKNOWN_CATEGORY', 'A transaction category is absent from the category dictionary.', context,
        undefined, groupName === 'UNMAPPED' ? 'error' : 'warning');
    }
    if (groupName === 'UNMAPPED') observe('UNMAPPED_CATEGORY', 'A sales category requires an explicit reporting group.', context);
    const result: Bucket = {
      categoryGuid, categoryKey: key, categoryName, sourceKind, groupName,
      gross: zero(), net: zero(), refunds: zero(), quantity: isAdjustment ? null : zero(),
    };
    buckets.set(key, result);
    return result;
  }

  const rawOrders = [...input.orders, ...input.refundOrders ?? []];
  if (rawOrders.length > 100_000) throw new Error('Toast aggregation order limit exceeded.');
  for (const raw of rawOrders) {
    let parsed: ReturnType<typeof toastOrderSchema.safeParse>;
    try { parsed = toastOrderSchema.safeParse(raw); } catch {
      observe('INVALID_ORDER', 'An order exceeded the supported structure.'); continue;
    }
    if (!parsed.success) { observe('INVALID_ORDER', 'An order could not be validated.'); continue; }
    const order = parsed.data;
    const previous = orders.get(order.guid);
    if (previous && previous.modifiedDate === order.modifiedDate && JSON.stringify(previous) !== JSON.stringify(order)) {
      observe('CONFLICTING_ORDER_SNAPSHOT', 'An order has different snapshots with the same source timestamp.', { orderGuid: order.guid });
    }
    if (!previous || Date.parse(order.modifiedDate) > Date.parse(previous.modifiedDate)) orders.set(order.guid, order);
  }
  for (const raw of input.orders) {
    try {
      if (normalizeToastBusinessDate(raw.businessDate) !== businessDate) {
        observe('WRONG_BUSINESS_DATE', 'The original-sale input includes another business date.', { orderGuid: raw.guid });
      }
    } catch { /* Invalid source was already recorded above. */ }
  }
  for (const raw of input.refundPayments ?? []) {
    const parsed = toastPaymentSchema.safeParse(raw);
    if (!parsed.success) { observe('INVALID_REFUND_PAYMENT', 'A refund payment could not be validated.'); continue; }
    const payment = parsed.data;
    const previous = externalPayments.get(payment.guid);
    if (previous && JSON.stringify(previous) !== JSON.stringify(payment)) {
      observe('CONFLICTING_REFUND_PAYMENT', 'A refund payment has conflicting snapshots.');
    }
    externalPayments.set(payment.guid, payment);
  }

  function excludedSelection(selection: ToastSelection): boolean {
    return selection.deferred || selection.selectionType === 'HOUSE_ACCOUNT_PAY_BALANCE'
      || selection.selectionType === 'TOAST_CARD_SELL' || selection.selectionType === 'TOAST_CARD_RELOAD';
  }

  function effectiveCategory(selection: ToastSelection, parentCategory: string | null): string | null {
    // Toast Sales Summary reports an uncategorized modifier with its parent
    // item. Only an explicit modifier category starts a different allocation.
    // A top-level item without a category remains genuinely uncategorized.
    return selection.salesCategory?.guid ?? parentCategory;
  }

  function singleCategoryTree(selection: ToastSelection, parentCategory: string | null): boolean {
    const category = effectiveCategory(selection, parentCategory);
    const pending = [{ selection, depth: 0, parentCategory }];
    while (pending.length) {
      const entry = pending.pop()!;
      if (entry.selection.voided) continue;
      const currentCategory = effectiveCategory(entry.selection, entry.parentCategory);
      if (entry.depth > 32 || excludedSelection(entry.selection)
        || currentCategory !== category) return false;
      for (const child of entry.selection.modifiers) {
        pending.push({ selection: child, depth: entry.depth + 1, parentCategory: currentCategory });
      }
    }
    return true;
  }

  function allocateSale(selection: ToastSelection, context: Context, depth = 0, parentFullyDiscounted = false,
    sameCategoryParent = false, parentCategory: string | null = null): {
    net: Decimal; gross: Decimal; excluded: Decimal; categoryKeys: Set<string>;
  } {
    const empty = () => ({ net: zero(), gross: zero(), excluded: zero(), categoryKeys: new Set<string>() });
    const selectionContext = { ...context, selectionGuid: selection.guid };
    if (depth > 32) { observe('SELECTION_DEPTH', 'Modifier nesting exceeded the supported limit.', selectionContext); return empty(); }
    if (seenSelections.has(selection.guid)) {
      observe('DUPLICATE_SELECTION', 'A selection appears more than once in the day.', selectionContext); return empty();
    }
    seenSelections.add(selection.guid);
    if (selection.voided) return empty();
    const sourceNet = amount(selection.price, selectionContext);
    const gross = amount(selection.preDiscountPrice, selectionContext);
    if (!sourceNet || !gross) return empty();
    const net = parentFullyDiscounted ? zero() : sourceNet;
    if (excludedSelection(selection)) return { net: zero(), gross: zero(), excluded: net, categoryKeys: new Set() };
    const category = effectiveCategory(selection, parentCategory);
    const children = selection.modifiers.filter(child => !child.voided);
    const fullyDiscounted = net.isZero();
    const childNets = children.map(child => {
      const source = amount(child.price, { ...context, selectionGuid: child.guid });
      if (source && fullyDiscounted && !source.isZero()) {
        observe('COMPED_MODIFIER_PRICE_IGNORED', 'A fully discounted parent retains modifier list prices; effective descendant net sales are zero.',
          { ...context, selectionGuid: child.guid }, undefined, 'warning');
      }
      return source === null ? null : fullyDiscounted ? zero() : source;
    });
    const childGrosses = children.map(child => amount(child.preDiscountPrice, { ...context, selectionGuid: child.guid }));
    if (childNets.some(value => value === null) || childGrosses.some(value => value === null)) return empty();
    const ownNet = net.minus(sum(childNets as Decimal[]));
    const ownGross = gross.minus(sum(childGrosses as Decimal[]));
    // Parent discounts need not update modifier list prices. If every component
    // has the same category, the inclusive root is authoritative and these
    // internal differences telescope to that exact category total. No allocation
    // assumption across categories is needed.
    const sameCategory = sameCategoryParent || (gross.gte(net) && singleCategoryTree(selection, parentCategory));
    const categoryKeys = new Set<string>();
    if ((ownNet.lt(0) || ownGross.lt(0) || ownGross.lt(ownNet)) && !sameCategory) {
      observe('SELECTION_PRICE_INCONSISTENT', 'Inclusive selection prices do not support a nonnegative category allocation.', selectionContext);
    } else if (!ownNet.isZero() || !ownGross.isZero() || depth === 0) {
      const target = bucket(category, selectionContext);
      target.gross = target.gross.plus(ownGross);
      target.net = target.net.plus(ownNet);
      categoryKeys.add(target.categoryKey);
    }
    let excluded = zero();
    for (const child of children) {
      const allocated = allocateSale(child, context, depth + 1, fullyDiscounted, sameCategory, category);
      excluded = excluded.plus(allocated.excluded);
      for (const key of allocated.categoryKeys) categoryKeys.add(key);
      const childCategory = effectiveCategory(child, category);
      if (childCategory !== category && !new Money(child.price).isZero()) {
        // Both modes add the modifier charge: ADJUSTS_PRICE prices the option,
        // while FIXED_PRICE determines its charge at the modifier-group level.
        // Other modes, especially a size that replaces the parent price, need
        // separate category evidence and must not be treated as an add-on.
        const complex = child.optionGroupPricingMode
          && !['ADJUSTS_PRICE', 'FIXED_PRICE'].includes(child.optionGroupPricingMode);
        observe(complex ? 'COMPLEX_MODIFIER_ALLOCATION' : 'MODIFIER_CATEGORY_ALLOCATION',
          complex ? 'This modifier pricing mode needs report-verified category allocation.'
            : 'Modifier revenue was separated from its parent using inclusive source prices.',
          { ...context, selectionGuid: child.guid }, undefined, complex ? 'error' : 'warning');
      }
    }
    if (depth === 0) {
      const quantity = itemQuantity(selection.quantity, selectionContext);
      if (quantity === null || categoryKeys.size > 1) {
        for (const key of categoryKeys) buckets.get(key)!.quantity = null;
      } else if (categoryKeys.size === 1) {
        const target = buckets.get([...categoryKeys][0])!;
        // Same-category modifiers never create additional item counts. A prior
        // unknown count stays unknown for this category/day.
        if (target.quantity !== null) target.quantity = target.quantity.plus(quantity);
      }
    }
    return { net: net.minus(excluded), gross, excluded, categoryKeys };
  }

  for (const order of orders.values()) {
    const context: Context = { orderGuid: order.guid };
    const sameDay = normalizeToastBusinessDate(order.businessDate) === businessDate;
    const excludedOrder = order.voided || order.deleted || order.excessFood === true || order.createdInTestMode === true;
    const future = asOf !== undefined && !!order.promisedDate && Date.parse(order.promisedDate) > asOf;
    if (sameDay && future) observe('FUTURE_ORDER_EXCLUDED', 'A scheduled order is not yet due for fulfillment.', context, undefined, 'warning');
    if (sameDay && !excludedOrder && !future && order.checks.some(check => !check.voided && !check.deleted)) {
      validOrderCount++;
      guestCount = guestCount !== null && order.numberOfGuests != null ? guestCount + order.numberOfGuests : null;
    }
    for (const check of order.checks) {
      const checkContext = { ...context, checkGuid: check.guid };
      if (seenChecks.has(check.guid)) { observe('DUPLICATE_CHECK', 'A check appears in more than one order.', checkContext); continue; }
      seenChecks.add(check.guid);
      const excludedCheck = excludedOrder || check.voided || check.deleted;
      if (sameDay && !excludedCheck && !future) {
        checkCount++;
        const before = sum([...buckets.values()].map(value => value.net));
        const checkAmount = amount(check.amount, checkContext, true);
        let excludedItems = zero();
        let fundraising = zero();
        for (const selection of check.selections) excludedItems = excludedItems.plus(allocateSale(selection, checkContext).excluded);
        const seenCharges = new Set<string>();
        for (const charge of check.appliedServiceCharges) {
          if (seenCharges.has(charge.guid)) { observe('DUPLICATE_SERVICE_CHARGE', 'A service charge is duplicated.', checkContext); continue; }
          seenCharges.add(charge.guid);
          const category = charge.serviceChargeCategory ?? 'SERVICE_CHARGE';
          const chargeAmount = amount(charge.chargeAmount, checkContext, category === 'CASH_ROUNDING');
          if (!chargeAmount || charge.gratuity) continue;
          if (!chargeTypes.has(category)) observe('UNKNOWN_SERVICE_CHARGE_TYPE', 'A service charge type requires review.', checkContext);
          if (category === 'FUNDRAISING_CAMPAIGN') { fundraising = fundraising.plus(chargeAmount); continue; }
          const target = bucket(SERVICE_CHARGES_CATEGORY_KEY, checkContext, 'SERVICE_CHARGES');
          target.net = target.net.plus(chargeAmount);
          target.gross = target.gross.plus(chargeAmount);
        }
        if (checkAmount) {
          const after = sum([...buckets.values()].map(value => value.net));
          const difference = checkAmount.minus(excludedItems).minus(fundraising).minus(after.minus(before));
          controlDifference = controlDifference.plus(difference);
          if (!difference.isZero()) observe('CHECK_TOTAL_MISMATCH', 'Category and service-charge amounts do not reconcile to the check.', checkContext, difference);
        }
      }

      const refundGroups = new Map<string, RefundGroup>();
      const payments: ToastPayment[] = [];
      for (const embedded of check.payments) {
        const external = externalPayments.get(embedded.guid);
        if (external && (external.orderGuid !== order.guid || external.checkGuid !== check.guid)) {
          observe('REFUND_PAYMENT_IDENTITY_MISMATCH', 'A refund payment belongs to another order or check.', checkContext);
        }
        const payment = external ?? embedded;
        if (seenPayments.has(payment.guid)) { observe('DUPLICATE_PAYMENT', 'A payment appears on more than one check.', checkContext); continue; }
        seenPayments.add(payment.guid);
        payments.push(payment);
        const refund = payment.refund;
        if (!refund) continue;
        if (!refund.refundBusinessDate) { observe('REFUND_DATE_MISSING', 'A payment refund has no business date.', checkContext); continue; }
        if (normalizeToastBusinessDate(refund.refundBusinessDate) !== businessDate) continue;
        if (excludedCheck) observe('REFUND_ON_EXCLUDED_SOURCE', 'A refund is attached to a voided, deleted, waste, or test source.', checkContext);
        const refundAmount = amount(refund.refundAmount, checkContext);
        const tip = amount(refund.tipRefundAmount, checkContext);
        if (!refundAmount || !tip) continue;
        const transaction = refund.refundTransaction?.guid;
        if (!transaction) {
          observe('REFUND_TRANSACTION_MISSING', 'A payment refund cannot be associated with its item details.', checkContext);
          unallocated = unallocated.plus(refundAmount);
          continue;
        }
        if (payment.refundStatus === 'NONE') observe('REFUND_STATUS_CONFLICT', 'Payment refund status conflicts with its refund details.', checkContext);
        const group = refundGroups.get(transaction) ?? {
          paymentAmount: zero(), representedAmount: zero(), context: { ...checkContext, refundTransactionGuid: transaction },
        };
        group.paymentAmount = group.paymentAmount!.plus(refundAmount);
        refundGroups.set(transaction, group);
      }

      function currentRefund(details: ToastRefundDetails | null | undefined): { transaction: string; net: Decimal; tax: Decimal } | null {
        if (!details) return null;
        const transaction = details.refundTransaction?.guid;
        const matchingDates = new Set(payments.filter(payment => transaction && payment.refund?.refundTransaction?.guid === transaction)
          .map(payment => payment.refund?.refundBusinessDate).filter((date): date is number => date != null));
        const refundDate = details.refundBusinessDate ?? (matchingDates.size === 1 ? [...matchingDates][0] : undefined);
        if (!refundDate) { observe('REFUND_DATE_MISSING', 'A refund component has no reliable business date.', checkContext); return null; }
        if (normalizeToastBusinessDate(refundDate) !== businessDate) return null;
        if (!transaction) { observe('REFUND_TRANSACTION_MISSING', 'A refund component has no transaction identifier.', checkContext); return null; }
        if (!refundGroups.has(transaction)) {
          observe('REFUND_WITHOUT_PAYMENT', 'Refund components have no matching refunded payment.', { ...checkContext, refundTransactionGuid: transaction });
          refundGroups.set(transaction, { paymentAmount: null, representedAmount: zero(), context: { ...checkContext, refundTransactionGuid: transaction } });
        }
        const net = amount(details.refundAmount, checkContext);
        const tax = amount(details.taxRefundAmount, checkContext);
        if (!net || !tax) return null;
        return { transaction, net, tax };
      }

      function allocateRefund(selection: ToastSelection, inheritedExclusion = false, depth = 0,
        parentCategory: string | null = null): Map<string, RefundComponent> {
        if (depth > 32) { observe('REFUND_DEPTH', 'Refund modifier nesting exceeded the supported limit.', checkContext); return new Map(); }
        const excluded = inheritedExclusion || excludedSelection(selection);
        const category = effectiveCategory(selection, parentCategory);
        const result = new Map<string, RefundComponent>();
        for (const child of selection.modifiers) {
          for (const [transaction, component] of allocateRefund(child, excluded, depth + 1, category)) {
            const previous = result.get(transaction) ?? { amount: zero(), tax: zero() };
            result.set(transaction, { amount: previous.amount.plus(component.amount), tax: previous.tax.plus(component.tax) });
          }
        }
        const refund = currentRefund(selection.refundDetails);
        if (!refund) return result;
        const children = result.get(refund.transaction) ?? { amount: zero(), tax: zero() };
        const ownNet = refund.net.minus(children.amount);
        const ownTax = refund.tax.minus(children.tax);
        const refundContext = { ...checkContext, selectionGuid: selection.guid, refundTransactionGuid: refund.transaction };
        if (ownNet.lt(0) || ownTax.lt(0)) {
          observe('REFUND_TREE_INCONSISTENT', 'Nested refund values cannot be separated without a negative component.', refundContext);
        } else {
          const group = refundGroups.get(refund.transaction)!;
          group.representedAmount = group.representedAmount.plus(ownNet).plus(ownTax);
          if (!excluded && !ownNet.isZero()) {
            if (selection.voided || excludedCheck) observe('REFUND_ON_EXCLUDED_SOURCE', 'A refunded selection is currently excluded from sales.', refundContext);
            const target = bucket(category, refundContext);
            target.refunds = target.refunds.plus(ownNet);
          }
        }
        result.set(refund.transaction, { amount: refund.net, tax: refund.tax });
        return result;
      }
      for (const selection of check.selections) allocateRefund(selection);
      const seenChargeRefunds = new Set<string>();
      for (const charge of check.appliedServiceCharges) {
        const refund = currentRefund(charge.refundDetails);
        if (!refund) continue;
        const refundKey = `${charge.guid}:${refund.transaction}`;
        if (seenChargeRefunds.has(refundKey)) { observe('DUPLICATE_SERVICE_REFUND', 'A service-charge refund is duplicated.', checkContext); continue; }
        seenChargeRefunds.add(refundKey);
        const group = refundGroups.get(refund.transaction)!;
        group.representedAmount = group.representedAmount.plus(refund.net).plus(refund.tax);
        if (!charge.gratuity && charge.serviceChargeCategory !== 'FUNDRAISING_CAMPAIGN' && !refund.net.isZero()) {
          const target = bucket(SERVICE_CHARGES_CATEGORY_KEY, checkContext, 'SERVICE_CHARGES');
          target.refunds = target.refunds.plus(refund.net);
        }
      }
      if ((check.refundDetails?.length ?? 0) > 1) observe('MULTIPLE_OPEN_REFUNDS', 'Multiple open refunds require source-specific review.', checkContext);
      for (const details of check.refundDetails ?? []) {
        const refund = currentRefund(details);
        if (!refund) continue;
        const openAmount = details.openAmountRefund == null ? null : amount(details.openAmountRefund, checkContext);
        // The public schema does not say whether refundAmount duplicates the open
        // amount. Only the unambiguous separate representation is accepted.
        if (!openAmount || !refund.net.isZero() || !refund.tax.isZero()) {
          observe('AMBIGUOUS_CUSTOM_REFUND', 'Open refund fields require comparison with the Toast report before allocation.',
            { ...checkContext, refundTransactionGuid: refund.transaction });
          continue;
        }
        const group = refundGroups.get(refund.transaction)!;
        group.representedAmount = group.representedAmount.plus(openAmount);
        if (!openAmount.isZero()) {
          const target = bucket(CUSTOM_REFUNDS_CATEGORY_KEY, checkContext, 'CUSTOM_REFUNDS');
          target.refunds = target.refunds.plus(openAmount);
        }
      }
      for (const group of refundGroups.values()) {
        if (group.paymentAmount === null) continue;
        const difference = group.paymentAmount.minus(group.representedAmount);
        if (!difference.isZero()) {
          unallocated = unallocated.plus(difference);
          observe('REFUND_TOTAL_MISMATCH', 'Payment refunds do not reconcile with item, tax, service-charge, and confirmed custom details.', group.context, difference);
        }
      }
    }
  }
  for (const payment of externalPayments.values()) {
    if (!seenPayments.has(payment.guid)) observe('REFUND_ORDER_MISSING', 'A discovered refund payment has no matching order/check snapshot.');
  }

  const rows: ToastCategoryTotal[] = [...buckets.values()].map(value => ({
    categoryGuid: value.categoryGuid, categoryKey: value.categoryKey, categoryName: value.categoryName,
    sourceKind: value.sourceKind, groupName: value.groupName,
    grossSales: moneyText(value.gross), discounts: moneyText(value.gross.minus(value.net)),
    netBeforeRefunds: moneyText(value.net), refunds: moneyText(value.refunds), netSales: moneyText(value.net.minus(value.refunds)),
    quantity: value.quantity === null ? null : moneyText(value.quantity),
  })).sort((a, b) => a.categoryKey.localeCompare(b.categoryKey));
  const ordinary = [...buckets.values()].filter(value => value.sourceKind === 'SALES_CATEGORY' || value.sourceKind === 'UNCATEGORIZED');
  const serviceCharges = buckets.get(SERVICE_CHARGES_CATEGORY_KEY)?.net ?? zero();
  const serviceChargeRefunds = buckets.get(SERVICE_CHARGES_CATEGORY_KEY)?.refunds ?? zero();
  const customRefunds = buckets.get(CUSTOM_REFUNDS_CATEGORY_KEY)?.refunds ?? zero();
  const grossSales = sum(ordinary.map(value => value.gross));
  const itemNet = sum(ordinary.map(value => value.net));
  const netBeforeRefunds = itemNet.plus(serviceCharges);
  const refunds = sum([...buckets.values()].map(value => value.refunds));
  return {
    restaurantGuid: input.restaurantGuid, businessDate, categories: rows,
    totals: {
      validOrderCount, checkCount, guestCount, grossSales: moneyText(grossSales), discounts: moneyText(grossSales.minus(itemNet)),
      netBeforeRefunds: moneyText(netBeforeRefunds), refunds: moneyText(refunds), netSales: moneyText(netBeforeRefunds.minus(refunds)),
      serviceCharges: moneyText(serviceCharges), serviceChargeRefunds: moneyText(serviceChargeRefunds), customRefunds: moneyText(customRefunds),
      controlDifference: moneyText(controlDifference), unallocated: moneyText(unallocated),
    },
    observations,
    publishable: !observations.some(observation => observation.severity === 'error'),
  };
}
