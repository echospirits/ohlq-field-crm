import { z } from 'zod';
import {
  toastBusinessDateParameter, toastCategorySchema, toastGuidSchema, toastTimestampSchema,
  toastOrderSchema, toastPaymentSchema, toastRestaurantSchema,
  type ToastBusinessDateInput, type ToastCategory, type ToastOrder, type ToastRefundOrders,
} from './types';

type ErrorCode = 'CONFIGURATION' | 'HTTP' | 'NETWORK' | 'TIMEOUT' | 'INVALID_RESPONSE'
  | 'UNSAFE_URL' | 'PAGINATION_LIMIT' | 'RECORD_LIMIT' | 'IDENTITY_MISMATCH';

/** Messages intentionally omit URLs, response bodies, credentials and tokens. */
export class ToastReportingApiError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly status?: number) {
    super(message);
    this.name = 'ToastReportingApiError';
  }
}

export type ToastReportingClientOptions = {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchResponse?: typeof fetch;
  timeoutMs?: number;
  operationTimeoutMs?: number;
  maxRetries?: number;
  maxPages?: number;
  maxOrders?: number;
  maxCategories?: number;
  maxRefundPayments?: number;
  maxResponseBytes?: number;
  maxRetryDelayMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
};

const limitsSchema = z.object({
  timeoutMs: z.number().int().min(1).max(60_000),
  operationTimeoutMs: z.number().int().min(1).max(15 * 60_000),
  maxRetries: z.number().int().min(0).max(4),
  maxPages: z.number().int().min(1).max(1_000),
  maxOrders: z.number().int().min(1).max(100_000),
  maxCategories: z.number().int().min(1).max(100_000),
  maxRefundPayments: z.number().int().min(1).max(10_000),
  maxResponseBytes: z.number().int().min(1).max(32 * 1024 * 1024),
  maxRetryDelayMs: z.number().int().min(0).max(60_000),
});

const authSchema = z.object({
  status: z.literal('SUCCESS'),
  token: z.object({
    accessToken: z.string().min(1).max(100_000).regex(/^\S+$/),
    expiresIn: z.number().finite().positive().max(31_536_000),
  }),
});
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const timeoutError = () => new ToastReportingApiError('TIMEOUT', 'Toast reporting request exceeded its time limit.');

function configuredBaseUrl(value: string): URL {
  try {
    const url = new URL(value);
    // This is the production API access host verified for this integration. Never
    // accept arbitrary hosts or suffix lookalikes when transmitting credentials.
    if (url.protocol !== 'https:' || url.hostname !== 'ws-api.toasttab.com' || url.port
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    return url;
  } catch {
    throw new ToastReportingApiError('CONFIGURATION', 'Toast reporting requires the approved HTTPS API origin.');
  }
}

/** Bounds recursive data before the recursive Zod selection schema is evaluated. */
function validateSelectionDepth(body: unknown): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: body, depth: 0 }];
  let visited = 0;
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (++visited > 250_000 || depth > 80) {
      throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast returned reporting data beyond the structural limit.');
    }
    if (Array.isArray(value)) {
      for (const child of value) stack.push({ value: child, depth: depth + 1 });
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) stack.push({ value: child, depth: depth + 1 });
    }
  }
}

export function createToastReportingClient(options: ToastReportingClientOptions) {
  const base = configuredBaseUrl(options.baseUrl);
  const credentials = z.object({
    clientId: z.string().trim().min(1).max(1000).regex(/^\S+$/),
    clientSecret: z.string().min(1).max(4000).regex(/^\S+$/),
  }).safeParse({ clientId: options.clientId, clientSecret: options.clientSecret });
  const parsedLimits = limitsSchema.safeParse({
    timeoutMs: options.timeoutMs ?? 15_000,
    operationTimeoutMs: options.operationTimeoutMs ?? 120_000,
    maxRetries: options.maxRetries ?? 2,
    maxPages: options.maxPages ?? 200,
    maxOrders: options.maxOrders ?? 20_000,
    maxCategories: options.maxCategories ?? 10_000,
    maxRefundPayments: options.maxRefundPayments ?? 500,
    maxResponseBytes: options.maxResponseBytes ?? 8 * 1024 * 1024,
    maxRetryDelayMs: options.maxRetryDelayMs ?? 30_000,
  });
  if (!credentials.success || !parsedLimits.success) {
    throw new ToastReportingApiError('CONFIGURATION', 'Toast reporting credentials or request limits are invalid.');
  }
  const credential = credentials.data;
  const limits = parsedLimits.data;
  const fetchResponse = options.fetchResponse ?? fetch;
  const sleep = options.sleep ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  const now = options.now ?? Date.now;
  let token: { value: string; expiresAt: number; refreshMarginMs: number } | null = null;
  let authenticating: Promise<string> | null = null;

  function remaining(deadline: number): number {
    const duration = deadline - now();
    if (!Number.isFinite(duration) || duration <= 0) throw timeoutError();
    return duration;
  }

  function requestUrl(path: string, params: Record<string, string> = {}): URL {
    const url = new URL(path, base);
    url.search = new URLSearchParams(params).toString();
    if (url.origin !== base.origin || url.username || url.password || url.hash) {
      throw new ToastReportingApiError('UNSAFE_URL', 'Toast returned an unsafe reporting URL.');
    }
    return url;
  }

  async function readBoundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
    const declared = response.headers.get('content-length');
    if (declared && Number(declared) > limits.maxResponseBytes) {
      throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast reporting response exceeded the size limit.');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast returned an empty reporting response.');
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', cancel, { once: true });
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (signal.aborted) throw timeoutError();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > limits.maxResponseBytes) {
          void reader.cancel().catch(() => undefined);
          throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast reporting response exceeded the size limit.');
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
      const body: unknown = JSON.parse(text);
      validateSelectionDepth(body);
      return body;
    } catch (error) {
      if (error instanceof ToastReportingApiError) throw error;
      throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast returned an invalid reporting response.');
    } finally {
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  }

  async function attemptRequest(url: URL, init: RequestInit, deadline: number) {
    const controller = new AbortController();
    const milliseconds = Math.min(limits.timeoutMs, remaining(deadline));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(timeoutError()); }, milliseconds);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchResponse(url, {
            ...init, signal: controller.signal, redirect: 'error', cache: 'no-store',
          });
          if (response.status >= 300 && response.status < 400) {
            throw new ToastReportingApiError('UNSAFE_URL', 'Toast reporting redirects are not allowed.', response.status);
          }
          // Never read provider error bodies: they can contain submitted secrets.
          if (!response.ok) {
            void response.body?.cancel().catch(() => undefined);
            return { status: response.status, headers: response.headers, body: null };
          }
          return { status: response.status, headers: response.headers, body: await readBoundedJson(response, controller.signal) };
        })(),
        expired,
      ]);
    } catch (error) {
      if (error instanceof ToastReportingApiError) throw error;
      if (controller.signal.aborted) throw timeoutError();
      throw new ToastReportingApiError('NETWORK', 'Toast reporting could not be reached.');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async function request<T>(url: URL, init: RequestInit, schema: z.ZodType<T, z.ZodTypeDef, unknown>, deadline: number) {
    for (let attempt = 0; attempt <= limits.maxRetries; attempt++) {
      let retryDelay = Math.min(250 * 2 ** attempt, limits.maxRetryDelayMs);
      try {
        const response = await attemptRequest(url, init, deadline);
        if (response.status < 200 || response.status >= 300) {
          const error = new ToastReportingApiError('HTTP', `Toast reporting request failed (HTTP ${response.status}).`, response.status);
          if (!transientStatuses.has(response.status) || attempt === limits.maxRetries) throw error;
          const retryAfter = response.headers.get('retry-after');
          if (retryAfter !== null) {
            const seconds = Number(retryAfter);
            const requested = Number.isFinite(seconds) && seconds >= 0
              ? seconds * 1000 : Date.parse(retryAfter) - now();
            if (Number.isFinite(requested) && requested > limits.maxRetryDelayMs) throw error;
            if (Number.isFinite(requested) && requested >= 0) retryDelay = Math.max(retryDelay, requested);
          }
        } else {
          const parsed = schema.safeParse(response.body);
          if (!parsed.success) {
            throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast returned an unexpected reporting response.');
          }
          return { data: parsed.data, headers: response.headers };
        }
      } catch (error) {
        if (!(error instanceof ToastReportingApiError)
          || !['NETWORK', 'TIMEOUT'].includes(error.code) || attempt === limits.maxRetries) throw error;
      }
      if (retryDelay >= remaining(deadline)) throw timeoutError();
      await sleep(retryDelay);
    }
    throw new ToastReportingApiError('NETWORK', 'Toast reporting exhausted its retry limit.');
  }

  async function accessToken(deadline: number): Promise<string> {
    if (token && token.expiresAt - now() > token.refreshMarginMs) return token.value;
    if (authenticating) return authenticating;
    authenticating = (async () => {
      const { data } = await request(requestUrl('/authentication/v1/authentication/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...credential, userAccessType: 'TOAST_MACHINE_CLIENT' }),
      }, authSchema, deadline);
      token = {
        value: data.token.accessToken,
        expiresAt: now() + data.token.expiresIn * 1000,
        refreshMarginMs: Math.min(60_000, data.token.expiresIn * 100),
      };
      return token.value;
    })();
    try { return await authenticating; } finally { authenticating = null; }
  }

  async function get<T>(url: URL, restaurantGuid: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, deadline: number) {
    for (let refresh = 0; refresh < 2; refresh++) {
      const currentToken = await accessToken(deadline);
      try {
        return await request(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${currentToken}`, 'Toast-Restaurant-External-ID': restaurantGuid },
        }, schema, deadline);
      } catch (error) {
        if (!(error instanceof ToastReportingApiError) || error.status !== 401 || refresh > 0) throw error;
        if (token?.value === currentToken) token = null;
      }
    }
    throw new ToastReportingApiError('HTTP', 'Toast reporting authentication failed.', 401);
  }

  function validRestaurantGuid(value: string): string {
    const result = toastGuidSchema.safeParse(value);
    if (!result.success) throw new ToastReportingApiError('CONFIGURATION', 'Toast reporting requires a restaurant GUID.');
    return result.data;
  }

  function businessDate(value: ToastBusinessDateInput): string {
    try { return toastBusinessDateParameter(value); } catch {
      throw new ToastReportingApiError('CONFIGURATION', 'Toast reporting requires a valid business date.');
    }
  }

  async function fetchRestaurant(restaurantGuid: string) {
    const guid = validRestaurantGuid(restaurantGuid);
    const { data } = await get(requestUrl(`/restaurants/v1/restaurants/${guid}`), guid,
      toastRestaurantSchema, now() + limits.operationTimeoutMs);
    if (data.guid !== guid) throw new ToastReportingApiError('IDENTITY_MISMATCH', 'Toast returned a different restaurant.');
    return data;
  }

  // Experiences only. Strip the labor response at the API boundary, including
  // names, contact details, jobs and pay. Never cache or log the employee list.
  async function fetchEmployeeReferences(restaurantGuid: string) {
    const guid = validRestaurantGuid(restaurantGuid);
    const references = z.array(z.object({
      guid: toastGuidSchema.toLowerCase(),
      v2EmployeeGuid: toastGuidSchema.toLowerCase().nullish(),
      deleted: z.boolean(),
    }).strip()).min(1).max(5000);
    const { data, headers } = await get(requestUrl('/labor/v1/employees'), guid,
      references, now() + limits.operationTimeoutMs);
    if (headers.get('Toast-Next-Page-Token') || /\bnext\b/i.test(headers.get('Link') ?? '')) {
      throw new ToastReportingApiError('INVALID_RESPONSE', 'Incomplete Toast employee references.');
    }
    return data;
  }

  async function fetchCategories(restaurantGuid: string): Promise<ToastCategory[]> {
    const guid = validRestaurantGuid(restaurantGuid);
    const deadline = now() + limits.operationTimeoutMs;
    const categories = new Map<string, ToastCategory>();
    const seenTokens = new Set<string>();
    let pageToken: string | null = null;
    let restarts = 0;
    for (let page = 0; page < limits.maxPages; page++) {
      try {
        const result: { data: ToastCategory[]; headers: Headers } = await get(requestUrl('/config/v2/salesCategories', pageToken ? { pageToken } : {}),
          guid, z.array(toastCategorySchema).max(limits.maxCategories), deadline);
        const { data, headers } = result;
        for (const category of data) {
          const previous = categories.get(category.guid);
          if (previous && previous.name !== category.name) {
            throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast category data changed during retrieval.');
          }
          categories.set(category.guid, category);
        }
        if (categories.size > limits.maxCategories) throw new ToastReportingApiError('RECORD_LIMIT', 'Toast category limit was reached.');
        pageToken = headers.get('Toast-Next-Page-Token');
        if (!pageToken) return [...categories.values()];
        if (pageToken.length > 32_768 || seenTokens.has(pageToken)) {
          throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast repeated or invalid category pagination.');
        }
        seenTokens.add(pageToken);
      } catch (error) {
        if (!(error instanceof ToastReportingApiError) || error.status !== 409 || restarts++ >= 1) throw error;
        pageToken = null;
        categories.clear();
        seenTokens.clear();
      }
    }
    throw new ToastReportingApiError('PAGINATION_LIMIT', 'Toast category pagination limit was reached.');
  }

  function nextOrderPage(headers: Headers, current: URL): URL | null {
    const link = headers.get('link');
    if (!link) return null;
    const matches = [...link.matchAll(/<([^>]+)>\s*;[^,]*?\brel\s*=\s*(?:"([^"]+)"|([^\s,;]+))/g)];
    const next = matches.filter(match => (match[2] ?? match[3]).split(/\s+/).includes('next'));
    if (next.length === 0) {
      if (/\bnext\b/i.test(link)) throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast returned invalid order pagination.');
      return null;
    }
    if (next.length !== 1) throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast returned ambiguous order pagination.');
    let url: URL;
    try { url = new URL(next[0][1], base); } catch {
      throw new ToastReportingApiError('UNSAFE_URL', 'Toast returned an unsafe reporting URL.');
    }
    if (url.origin !== base.origin || url.pathname !== current.pathname || url.username || url.password || url.hash) {
      throw new ToastReportingApiError('UNSAFE_URL', 'Toast returned an unsafe reporting URL.');
    }
    const permitted = new Set([...current.searchParams.keys()]);
    for (const key of url.searchParams.keys()) {
      if (!permitted.has(key) || url.searchParams.getAll(key).length !== 1) {
        throw new ToastReportingApiError('UNSAFE_URL', 'Toast changed the reporting pagination query.');
      }
    }
    for (const [key, value] of current.searchParams) {
      const expected = key === 'page' ? String(Number(value) + 1) : value;
      if (url.searchParams.get(key) !== expected) {
        throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast changed the order pagination sequence or filters.');
      }
    }
    return url;
  }

  async function fetchOrders(restaurantGuid: string, params: Record<string, string>, expectedBusinessDate?: string): Promise<ToastOrder[]> {
    const guid = validRestaurantGuid(restaurantGuid);
    const deadline = now() + limits.operationTimeoutMs;
    const orders = new Map<string, ToastOrder>();
    let url = requestUrl('/orders/v2/ordersBulk', { ...params, pageSize: '100', page: '1' });
    for (let page = 0; page < limits.maxPages; page++) {
      const { data, headers } = await get(url, guid, z.array(toastOrderSchema).max(100), deadline);
      for (const order of data) {
        if (expectedBusinessDate && String(order.businessDate) !== expectedBusinessDate) {
          throw new ToastReportingApiError('IDENTITY_MISMATCH', 'Toast returned an order outside the requested business date.');
        }
        if (params.startDate && (Date.parse(order.modifiedDate) < Date.parse(params.startDate)
          || Date.parse(order.modifiedDate) >= Date.parse(params.endDate))) {
          throw new ToastReportingApiError('IDENTITY_MISMATCH', 'Toast returned an order outside the modification window.');
        }
        // Overlap can mean a moving offset skipped another order. Require a clean
        // complete read rather than presenting a deduplicated partial day as final.
        if (orders.has(order.guid)) throw new ToastReportingApiError('INVALID_RESPONSE', 'Toast repeated an order during pagination.');
        orders.set(order.guid, order);
      }
      if (orders.size > limits.maxOrders) throw new ToastReportingApiError('RECORD_LIMIT', 'Toast order limit was reached.');
      const next = nextOrderPage(headers, url);
      if (!next) return [...orders.values()];
      url = next;
    }
    throw new ToastReportingApiError('PAGINATION_LIMIT', 'Toast order pagination limit was reached.');
  }

  async function fetchOrdersByBusinessDate(restaurantGuid: string, requestedDate: ToastBusinessDateInput) {
    const date = businessDate(requestedDate);
    return fetchOrders(restaurantGuid, { businessDate: date }, date);
  }

  async function fetchOrdersModified(restaurantGuid: string, startDateISO: string, endDateISO: string) {
    if (!toastTimestampSchema.safeParse(startDateISO).success || !toastTimestampSchema.safeParse(endDateISO).success) {
      throw new ToastReportingApiError('CONFIGURATION', 'Toast modification windows require timezone-qualified timestamps.');
    }
    const start = Date.parse(startDateISO);
    const end = Date.parse(endDateISO);
    if (end <= start || end - start > 31 * 86_400_000 || start < Date.parse('2015-12-01T00:00:00.000Z')) {
      throw new ToastReportingApiError('CONFIGURATION', 'Toast modification windows must be positive and at most 31 days.');
    }
    return fetchOrders(restaurantGuid, { startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString() });
  }

  async function fetchRefundOrdersByBusinessDate(restaurantGuid: string, requestedDate: ToastBusinessDateInput): Promise<ToastRefundOrders> {
    const guid = validRestaurantGuid(restaurantGuid);
    const date = businessDate(requestedDate);
    const deadline = now() + limits.operationTimeoutMs;
    const { data: paymentGuids } = await get(requestUrl('/orders/v2/payments', { refundBusinessDate: date }), guid,
      z.array(toastGuidSchema).max(limits.maxRefundPayments), deadline);
    const payments: ToastRefundOrders['payments'] = [];
    const orders = new Map<string, ToastOrder>();
    for (const paymentGuid of new Set(paymentGuids)) {
      const { data: payment } = await get(requestUrl(`/orders/v2/payments/${paymentGuid}`), guid, toastPaymentSchema, deadline);
      if (payment.guid !== paymentGuid || !payment.orderGuid || !payment.checkGuid || !payment.refund
        || payment.refundStatus === 'NONE' || String(payment.refund.refundBusinessDate) !== date) {
        throw new ToastReportingApiError('IDENTITY_MISMATCH', 'Toast returned incomplete or mismatched refund payment data.');
      }
      if (!orders.has(payment.orderGuid)) {
        if (orders.size >= limits.maxOrders) throw new ToastReportingApiError('RECORD_LIMIT', 'Toast refund order limit was reached.');
        const { data: order } = await get(requestUrl(`/orders/v2/orders/${payment.orderGuid}`), guid, toastOrderSchema, deadline);
        if (order.guid !== payment.orderGuid) throw new ToastReportingApiError('IDENTITY_MISMATCH', 'Toast returned a different refund order.');
        orders.set(order.guid, order);
      }
      const check = orders.get(payment.orderGuid)!.checks.find(candidate => candidate.guid === payment.checkGuid);
      if (!check || !check.payments.some(candidate => candidate.guid === payment.guid)) {
        throw new ToastReportingApiError('IDENTITY_MISMATCH', 'Toast refund payment does not belong to its reported check.');
      }
      payments.push(payment);
    }
    return { orders: [...orders.values()], payments };
  }

  return { fetchRestaurant, fetchEmployeeReferences, fetchCategories, fetchOrdersByBusinessDate, fetchRefundOrdersByBusinessDate, fetchOrdersModified };
}

export type ToastReportingClient = ReturnType<typeof createToastReportingClient>;
