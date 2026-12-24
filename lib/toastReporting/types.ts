import { z } from 'zod';

/** Only the reporting fields are retained. Guest and payment identity data are stripped. The assigned server reference is used transiently. */
export type ToastMoney = string | number;
export type ToastBusinessDateInput = string | number;
export type ToastReportingGroup = 'BAR' | 'SPIRIT_SHOP' | 'OTHER' | 'UNMAPPED';
export type ToastCategorySourceKind = 'SALES_CATEGORY' | 'UNCATEGORIZED' | 'SERVICE_CHARGES' | 'CUSTOM_REFUNDS';

export const UNCATEGORIZED_CATEGORY_KEY = '__UNCATEGORIZED__';
export const SERVICE_CHARGES_CATEGORY_KEY = '__SERVICE_CHARGES__';
export const CUSTOM_REFUNDS_CATEGORY_KEY = '__CUSTOM_REFUNDS__';

export function normalizeToastBusinessDate(input: ToastBusinessDateInput): string {
  const compact = String(input).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1$2$3');
  if (!/^\d{8}$/.test(compact)) throw new Error('Toast requires a valid business date.');
  const iso = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== iso) {
    throw new Error('Toast requires a valid business date.');
  }
  return iso;
}

export function toastBusinessDateParameter(input: ToastBusinessDateInput): string {
  return normalizeToastBusinessDate(input).replaceAll('-', '');
}

export const toastGuidSchema = z.string().uuid();
export const toastMoneySchema = z.union([
  z.number().finite(),
  z.string().regex(/^-?\d+(?:\.\d{1,8})?$/).max(32),
]);
// A split item may have a recurring fractional count even when all prices are exact.
const toastQuantitySchema = z.union([
  z.number().finite(),
  z.string().max(32).regex(/^-?\d+(?:\.\d+)?$/),
]);
export const toastTimestampSchema = z.string().max(64)
  .regex(/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/)
  .refine(value => Number.isFinite(Date.parse(value)));
export const toastBusinessDateSchema = z.union([z.number().int(), z.string()])
  .refine(value => {
    try { normalizeToastBusinessDate(value); return true; } catch { return false; }
  }).transform(value => Number(toastBusinessDateParameter(value)));

export type ToastReference = { guid: string };
const referenceSchema = z.object({ guid: toastGuidSchema });

/** Only financial discount fields; approvers, notes and loyalty identifiers are omitted. */
export type ToastAppliedDiscount = {
  guid: string;
  discountAmount: ToastMoney;
  nonTaxDiscountAmount?: ToastMoney | null;
  discountType?: string | null;
  discountPercent?: ToastMoney | null;
  processingState?: string | null;
};
const appliedDiscountSchema: z.ZodType<ToastAppliedDiscount, z.ZodTypeDef, unknown> = z.object({
  guid: toastGuidSchema,
  discountAmount: toastMoneySchema,
  nonTaxDiscountAmount: toastMoneySchema.nullish(),
  discountType: z.string().max(64).nullish(),
  discountPercent: toastMoneySchema.nullish(),
  processingState: z.string().max(64).nullish(),
});

export type ToastRefundDetails = {
  refundAmount: ToastMoney;
  taxRefundAmount: ToastMoney;
  tipRefundAmount?: ToastMoney | null;
  openAmountRefund?: ToastMoney | null;
  refundTransaction?: ToastReference | null;
  refundBusinessDate?: number | null;
  refundDate?: string | null;
};
export const toastRefundDetailsSchema: z.ZodType<ToastRefundDetails, z.ZodTypeDef, unknown> = z.object({
  refundAmount: toastMoneySchema,
  taxRefundAmount: toastMoneySchema,
  tipRefundAmount: toastMoneySchema.nullish(),
  openAmountRefund: toastMoneySchema.nullish(),
  refundTransaction: referenceSchema.nullish(),
  refundBusinessDate: toastBusinessDateSchema.nullish(),
  refundDate: toastTimestampSchema.nullish(),
});

export type ToastPaymentRefund = {
  refundAmount: ToastMoney;
  tipRefundAmount: ToastMoney;
  refundTransaction?: ToastReference | null;
  refundBusinessDate?: number | null;
  refundDate?: string | null;
};
const paymentRefundSchema: z.ZodType<ToastPaymentRefund, z.ZodTypeDef, unknown> = z.object({
  refundAmount: toastMoneySchema,
  tipRefundAmount: toastMoneySchema,
  refundTransaction: referenceSchema.nullish(),
  refundBusinessDate: toastBusinessDateSchema.nullish(),
  refundDate: toastTimestampSchema.nullish(),
});

export type ToastPayment = {
  guid: string;
  orderGuid?: string | null;
  checkGuid?: string | null;
  amount: ToastMoney;
  tipAmount: ToastMoney;
  refundStatus?: string | null;
  refund?: ToastPaymentRefund | null;
  paymentStatus?: string | null;
};
export const toastPaymentSchema: z.ZodType<ToastPayment, z.ZodTypeDef, unknown> = z.object({
  guid: toastGuidSchema,
  orderGuid: toastGuidSchema.nullish(),
  checkGuid: toastGuidSchema.nullish(),
  amount: toastMoneySchema,
  tipAmount: toastMoneySchema,
  refundStatus: z.string().max(64).nullish(),
  refund: paymentRefundSchema.nullish(),
  paymentStatus: z.string().max(64).nullish(),
});

export type ToastSelection = {
  createdDate?: string | null;
  guid: string;
  item?: ToastReference | null;
  displayName?: string | null;
  salesCategory?: ToastReference | null;
  quantity: z.infer<typeof toastQuantitySchema>;
  preDiscountPrice: ToastMoney;
  price: ToastMoney;
  receiptLinePrice?: ToastMoney | null;
  appliedDiscounts?: ToastAppliedDiscount[] | null;
  voided: boolean;
  deferred: boolean;
  selectionType?: string | null;
  optionGroupPricingMode?: string | null;
  optionGroup?: ToastReference | null;
  modifiers: ToastSelection[];
  refundDetails?: ToastRefundDetails | null;
};
export const toastSelectionSchema: z.ZodType<ToastSelection, z.ZodTypeDef, unknown> = z.lazy(() => z.object({
  createdDate: toastTimestampSchema.nullish(),
  guid: toastGuidSchema,
  item: referenceSchema.nullish(),
  displayName: z.string().max(2048).nullish(),
  salesCategory: referenceSchema.nullish(),
  quantity: toastQuantitySchema,
  preDiscountPrice: toastMoneySchema,
  price: toastMoneySchema,
  receiptLinePrice: toastMoneySchema.nullish(),
  appliedDiscounts: z.array(appliedDiscountSchema).nullish(),
  voided: z.boolean(),
  deferred: z.boolean(),
  selectionType: z.string().max(64).nullish(),
  optionGroupPricingMode: z.string().max(64).nullish(),
  optionGroup: referenceSchema.nullish(),
  modifiers: z.array(toastSelectionSchema),
  refundDetails: toastRefundDetailsSchema.nullish(),
}));

export type ToastServiceCharge = {
  guid: string;
  name?: string | null;
  chargeAmount: ToastMoney;
  gratuity: boolean;
  serviceChargeCategory?: string | null;
  refundDetails?: ToastRefundDetails | null;
};
const serviceChargeSchema: z.ZodType<ToastServiceCharge, z.ZodTypeDef, unknown> = z.object({
  guid: toastGuidSchema,
  name: z.string().max(2048).nullish(),
  chargeAmount: toastMoneySchema,
  gratuity: z.boolean(),
  serviceChargeCategory: z.string().max(64).nullish(),
  refundDetails: toastRefundDetailsSchema.nullish(),
});

export type ToastCheck = {
  guid: string;
  amount: ToastMoney;
  voided: boolean;
  deleted: boolean;
  selections: ToastSelection[];
  appliedServiceCharges: ToastServiceCharge[];
  appliedDiscounts?: ToastAppliedDiscount[] | null;
  payments: ToastPayment[];
  refundDetails?: ToastRefundDetails[] | null;
};
const checkSchema: z.ZodType<ToastCheck, z.ZodTypeDef, unknown> = z.object({
  guid: toastGuidSchema,
  amount: toastMoneySchema,
  voided: z.boolean(),
  deleted: z.boolean(),
  selections: z.array(toastSelectionSchema),
  appliedServiceCharges: z.array(serviceChargeSchema),
  appliedDiscounts: z.array(appliedDiscountSchema).nullish(),
  payments: z.array(toastPaymentSchema),
  refundDetails: z.array(toastRefundDetailsSchema).nullish(),
});

export type ToastOrder = {
  server?: ToastReference | null;
  guid: string;
  businessDate: number;
  modifiedDate: string;
  openedDate?: string | null;
  promisedDate?: string | null;
  numberOfGuests?: number | null;
  voided: boolean;
  deleted: boolean;
  excessFood?: boolean | null;
  createdInTestMode?: boolean | null;
  checks: ToastCheck[];
};
export const toastOrderSchema: z.ZodType<ToastOrder, z.ZodTypeDef, unknown> = z.object({
  server: referenceSchema.nullish(),
  guid: toastGuidSchema,
  businessDate: toastBusinessDateSchema,
  modifiedDate: toastTimestampSchema,
  openedDate: toastTimestampSchema.nullish(),
  promisedDate: toastTimestampSchema.nullish(),
  numberOfGuests: z.number().finite().nonnegative().nullish(),
  voided: z.boolean(),
  deleted: z.boolean(),
  excessFood: z.boolean().nullish(),
  createdInTestMode: z.boolean().nullish(),
  checks: z.array(checkSchema),
});

const timeZoneSchema = z.string().max(100).refine(value => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
});
export const toastRestaurantSchema = z.object({
  guid: toastGuidSchema,
  general: z.object({
    name: z.string().max(1000),
    locationName: z.string().max(1000).nullish(),
    locationCode: z.string().max(100).nullish(),
    timeZone: timeZoneSchema,
    closeoutHour: z.number().int().min(0).max(23),
    currencyCode: z.string().regex(/^[A-Z]{3}$/),
    firstBusinessDate: toastBusinessDateSchema.nullish(),
    managementGroupGuid: toastGuidSchema.nullish(),
    archived: z.boolean().nullish(),
  }),
});
export type ToastRestaurant = z.infer<typeof toastRestaurantSchema>;
export const toastCategorySchema = z.object({ guid: toastGuidSchema, name: z.string().trim().min(1).max(1000) });
export type ToastCategory = z.infer<typeof toastCategorySchema>;
export type ToastRefundOrders = { orders: ToastOrder[]; payments: ToastPayment[] };

export type ToastValidationObservation = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  orderGuid?: string;
  checkGuid?: string;
  selectionGuid?: string;
  refundTransactionGuid?: string;
  amount?: string;
};

export type ToastCategoryTotal = {
  categoryGuid: string | null;
  categoryKey: string;
  categoryName: string;
  sourceKind: ToastCategorySourceKind;
  groupName: ToastReportingGroup;
  grossSales: string;
  discounts: string;
  netBeforeRefunds: string;
  refunds: string;
  netSales: string;
  /** Null for adjustments, mixed categories or counts that cannot be stored exactly. */
  quantity: string | null;
};

export type ToastDayAggregation = {
  restaurantGuid: string;
  businessDate: string;
  categories: ToastCategoryTotal[];
  totals: {
    validOrderCount: number;
    checkCount: number;
    guestCount: number | null;
    grossSales: string;
    discounts: string;
    netBeforeRefunds: string;
    refunds: string;
    netSales: string;
    serviceCharges: string;
    serviceChargeRefunds: string;
    customRefunds: string;
    controlDifference: string;
    /** Unexplained payment refund difference; never posted as balancing revenue. */
    unallocated: string;
  };
  observations: ToastValidationObservation[];
  /** Internal consistency only. An external Toast report comparison is still required. */
  publishable: boolean;
};
