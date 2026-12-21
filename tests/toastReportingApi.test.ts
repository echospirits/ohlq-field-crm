import assert from 'node:assert/strict';
import test from 'node:test';
import { createToastReportingClient, ToastReportingApiError, type ToastReportingClientOptions } from '../lib/toastReporting/api';
import { normalizeToastBusinessDate, type ToastOrder, type ToastPayment } from '../lib/toastReporting/types';

// Entirely synthetic fixtures; never copy production checks or credentials here.
const id = (value: number) => `00000000-0000-0000-0000-${value.toString(16).padStart(12, '0')}`;
const restaurantGuid = id(1);
const baseUrl = 'https://ws-api.toasttab.com';
const credential = { baseUrl, clientId: 'synthetic-client', clientSecret: 'synthetic-secret' };
const auth = () => Response.json({ status: 'SUCCESS', token: { accessToken: 'synthetic-token', expiresIn: 86400 } });
const restaurant = () => ({ guid: restaurantGuid, general: { name: 'Fixture Venue', timeZone: 'America/New_York', closeoutHour: 4, currencyCode: 'USD' } });
const order = (number = 2): ToastOrder => ({
  guid: id(number), businessDate: 20261219, modifiedDate: '2026-12-20T02:00:00.000Z',
  voided: false, deleted: false, checks: [],
});
function client(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>, options: Partial<ToastReportingClientOptions> = {}) {
  return createToastReportingClient({ ...credential, maxRetries: 0, ...options,
    fetchResponse: options.fetchResponse ?? (async (url, init) => String(url).includes('/authentication/') ? auth() : handler(new URL(String(url)), init)),
  });
}
const errorCode = (code: string) => (error: unknown) => error instanceof ToastReportingApiError && error.code === code;

test('Toast auth credentials go only to the approved login endpoint; read headers and returned fields are scoped', async () => {
  const calls: string[] = [];
  const adapter = client(() => { throw new Error('Unused'); }, { fetchResponse: async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    assert.equal(url.origin, baseUrl);
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal);
    assert.equal(url.search.includes(credential.clientSecret), false);
    if (url.pathname.includes('authentication')) {
      assert.equal(init?.method, 'POST');
      assert.equal(new Headers(init?.headers).has('Toast-Restaurant-External-ID'), false);
      assert.deepEqual(JSON.parse(String(init?.body)), { clientId: credential.clientId, clientSecret: credential.clientSecret, userAccessType: 'TOAST_MACHINE_CLIENT' });
      return auth();
    }
    assert.equal(init?.method, 'GET');
    assert.equal(init?.body, undefined);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-token');
    assert.equal(new Headers(init?.headers).get('Toast-Restaurant-External-ID'), restaurantGuid);
    return Response.json({ ...restaurant(), location: { privateField: 'not retained' } });
  } });
  const response = await adapter.fetchRestaurant(restaurantGuid);
  assert.equal(response.general.closeoutHour, 4);
  assert.equal('location' in response, false);
  assert.deepEqual(calls, ['/authentication/v1/authentication/login', `/restaurants/v1/restaurants/${restaurantGuid}`]);
});

test('Toast rejects unapproved origins, URL credentials, paths and invalid dates before sending secrets', async () => {
  for (const baseUrl of ['http://ws-api.toasttab.com', 'https://ws-api.toasttab.com.evil.test', 'https://evil.test',
    'https://user:password@ws-api.toasttab.com', 'https://ws-api.toasttab.com:444', 'https://ws-api.toasttab.com/path',
    'https://ws-api.toasttab.com/?key=value', 'https://ws-api.toasttab.com/#fragment']) {
    assert.throws(() => client(() => Response.json([]), { baseUrl }), errorCode('CONFIGURATION'));
  }
  const adapter = client(() => { throw Error('Network should not run'); });
  await assert.rejects(adapter.fetchOrdersByBusinessDate(restaurantGuid, '2026-02-30'), errorCode('CONFIGURATION'));
  await assert.rejects(adapter.fetchRestaurant('../another-location'), errorCode('CONFIGURATION'));
  assert.equal(normalizeToastBusinessDate(20261219), '2026-12-19');
});

test('Toast caches authentication and refreshes using expiresIn seconds', async () => {
  let clock = 0;
  let authentications = 0;
  const adapter = client(() => Response.json([]), { now: () => clock, fetchResponse: async input => {
    if (String(input).includes('/authentication/')) {
      authentications++;
      return Response.json({ status: 'SUCCESS', token: { accessToken: `token-${authentications}`, expiresIn: 10 } });
    }
    return Response.json([]);
  } });
  await adapter.fetchCategories(restaurantGuid);
  clock = 5_000;
  await adapter.fetchCategories(restaurantGuid);
  assert.equal(authentications, 1);
  clock = 10_000;
  await adapter.fetchCategories(restaurantGuid);
  assert.equal(authentications, 2);
});

test('Toast follows next order links, not merely the presence of a Link header', async () => {
  const pages: string[] = [];
  const adapter = client(url => {
    pages.push(url.searchParams.get('page')!);
    assert.equal(url.searchParams.get('businessDate'), '20261219');
    assert.equal(url.searchParams.get('pageSize'), '100');
    if (pages.length === 1) return Response.json([order(2)], { headers: {
      Link: `<${baseUrl}/orders/v2/ordersBulk?businessDate=20261219&pageSize=100&page=2>; rel="next", <${url}>; rel="self"`,
    } });
    return Response.json([order(3)], { headers: { Link: `<${url}>; rel="self"` } });
  });
  assert.equal((await adapter.fetchOrdersByBusinessDate(restaurantGuid, '2026-12-19')).length, 2);
  assert.deepEqual(pages, ['1', '2']);
});

test('Toast cannot send bearer tokens to another origin or follow changed date/page filters', async () => {
  for (const link of [
    'https://evil.test/orders/v2/ordersBulk?businessDate=20261219&pageSize=100&page=2',
    `${baseUrl}/orders/v2/payments?businessDate=20261219&pageSize=100&page=2`,
    `${baseUrl}/orders/v2/ordersBulk?businessDate=20261218&pageSize=100&page=2`,
    `${baseUrl}/orders/v2/ordersBulk?businessDate=20261219&pageSize=100&page=1`,
    `${baseUrl}/orders/v2/ordersBulk?businessDate=20261219&pageSize=100&page=2&extra=value`,
  ]) {
    let reads = 0;
    const adapter = client(() => { reads++; return Response.json([order()], { headers: { Link: `<${link}>; rel="next"` } }); });
    await assert.rejects(adapter.fetchOrdersByBusinessDate(restaurantGuid, 20261219), error => error instanceof ToastReportingApiError);
    assert.equal(reads, 1);
  }
});

test('Toast refuses truncated days, repeated offsets and oversized record sets', async () => {
  const next = `${baseUrl}/orders/v2/ordersBulk?businessDate=20261219&pageSize=100&page=2`;
  const capped = client(() => Response.json([order()], { headers: { Link: `<${next}>; rel="next"` } }), { maxPages: 1 });
  await assert.rejects(capped.fetchOrdersByBusinessDate(restaurantGuid, 20261219), errorCode('PAGINATION_LIMIT'));
  const duplicated = client(url => Response.json([order()], { headers: url.searchParams.get('page') === '1' ? { Link: `<${next}>; rel="next"` } : {} }));
  await assert.rejects(duplicated.fetchOrdersByBusinessDate(restaurantGuid, 20261219), errorCode('INVALID_RESPONSE'));
  const tooMany = client(() => Response.json([order(2), order(3)]), { maxOrders: 1 });
  await assert.rejects(tooMany.fetchOrdersByBusinessDate(restaurantGuid, 20261219), errorCode('RECORD_LIMIT'));
});

test('Toast configuration uses page tokens and discards a partial configuration after a 409 restart', async () => {
  const tokens: Array<string | null> = [];
  const adapter = client(url => {
    assert.equal(url.pathname, '/config/v2/salesCategories');
    assert.equal(url.searchParams.has('page'), false);
    tokens.push(url.searchParams.get('pageToken'));
    if (tokens.length === 1) return Response.json([{ guid: id(10), name: 'Outdated' }], { headers: { 'Toast-Next-Page-Token': 'old-token' } });
    if (tokens.length === 2) return new Response(null, { status: 409 });
    if (tokens.length === 3) return Response.json([{ guid: id(11), name: 'Current' }], { headers: { 'Toast-Next-Page-Token': 'new-token' } });
    return Response.json([{ guid: id(12), name: 'Final' }]);
  });
  assert.deepEqual((await adapter.fetchCategories(restaurantGuid)).map(value => value.name), ['Current', 'Final']);
  assert.deepEqual(tokens, [null, 'old-token', null, 'new-token']);
  const repeated = client(() => Response.json([], { headers: { 'Toast-Next-Page-Token': 'same' } }));
  await assert.rejects(repeated.fetchCategories(restaurantGuid), errorCode('INVALID_RESPONSE'));
});

test('Toast retries only transient failures, honors Retry-After and never includes error bodies in diagnostics', async () => {
  const delays: number[] = [];
  let reads = 0;
  const adapter = client(() => {
    if (++reads === 1) return new Response('sensitive provider error text', { status: 429, headers: { 'retry-after': '1' } });
    return Response.json([]);
  }, { maxRetries: 2, sleep: async milliseconds => { delays.push(milliseconds); } });
  assert.deepEqual(await adapter.fetchCategories(restaurantGuid), []);
  assert.deepEqual(delays, [1000]);
  const forbidden = client(() => new Response(credential.clientSecret, { status: 403 }), { maxRetries: 2 });
  await assert.rejects(forbidden.fetchCategories(restaurantGuid), error => error instanceof ToastReportingApiError
    && error.status === 403 && !String(error).includes(credential.clientSecret));
  const excessiveDelay = client(() => new Response(null, { status: 429, headers: { 'Retry-After': '999' } }), { maxRetries: 2 });
  await assert.rejects(excessiveDelay.fetchCategories(restaurantGuid), error => error instanceof ToastReportingApiError && error.status === 429);
});

test('Toast refreshes a rejected token once and does not endlessly retry authorization', async () => {
  let authCount = 0;
  let readCount = 0;
  const adapter = client(() => Response.json([]), { fetchResponse: async input => {
    if (String(input).includes('/authentication/')) { authCount++; return auth(); }
    readCount++;
    return new Response(null, { status: 401 });
  } });
  await assert.rejects(adapter.fetchCategories(restaurantGuid), error => error instanceof ToastReportingApiError && error.status === 401);
  assert.equal(authCount, 2);
  assert.equal(readCount, 2);
});

test('Toast timeouts cover both stalled fetch and stalled bodies, with bounded response bytes', async () => {
  const hungFetch = client(async () => new Promise<Response>(() => undefined), { timeoutMs: 10 });
  await assert.rejects(hungFetch.fetchCategories(restaurantGuid), errorCode('TIMEOUT'));
  const hungBody = client(() => new Response(new ReadableStream({ start() {} })), { timeoutMs: 10 });
  await assert.rejects(hungBody.fetchCategories(restaurantGuid), errorCode('TIMEOUT'));
  const oversized = client(() => new Response('x'.repeat(300)), { maxResponseBytes: 200 });
  await assert.rejects(oversized.fetchCategories(restaurantGuid), errorCode('INVALID_RESPONSE'));
});

test('Toast validates restaurant identity and schema instead of treating bad data as an empty day', async () => {
  const wrongRestaurant = client(() => Response.json({ ...restaurant(), guid: id(99) }));
  await assert.rejects(wrongRestaurant.fetchRestaurant(restaurantGuid), errorCode('IDENTITY_MISMATCH'));
  const wrongDate = client(() => Response.json([{ ...order(), businessDate: 20261218 }]));
  await assert.rejects(wrongDate.fetchOrdersByBusinessDate(restaurantGuid, 20261219), errorCode('IDENTITY_MISMATCH'));
  const malformed = client(() => Response.json([{ ...order(), businessDate: 20260230 }]));
  await assert.rejects(malformed.fetchOrdersByBusinessDate(restaurantGuid, 20261219), errorCode('INVALID_RESPONSE'));
});

test('Toast retains financial discount evidence and strips discount approver and loyalty data', async () => {
  const discount = { guid: id(70), discountAmount: 5, nonTaxDiscountAmount: 4.5,
    discountType: 'OPEN_PERCENT', discountPercent: 50, processingState: null,
    approver: { guid: id(71) }, loyaltyDetails: { referenceId: 'private-fixture-reference' },
    appliedDiscountReason: { comment: 'private-fixture-note' } };
  const adapter = client(() => Response.json([{ ...order(), checks: [{
    guid: id(20), amount: 4.5, voided: false, deleted: false,
    appliedServiceCharges: [], payments: [], appliedDiscounts: [discount], selections: [{
      guid: id(100), quantity: 1, preDiscountPrice: 9, price: 4.5, receiptLinePrice: 10,
      optionGroup: { guid: id(80), privateField: 'not retained' },
      appliedDiscounts: [discount], voided: false, deferred: false, modifiers: [],
    }],
  }] }]));
  const [response] = await adapter.fetchOrdersByBusinessDate(restaurantGuid, 20261219);
  const selected = response.checks[0].selections[0];
  assert.equal(selected.receiptLinePrice, 10);
  assert.deepEqual(selected.optionGroup, { guid: id(80) });
  assert.deepEqual(selected.appliedDiscounts, [{ guid: id(70), discountAmount: 5,
    nonTaxDiscountAmount: 4.5, discountType: 'OPEN_PERCENT', discountPercent: 50, processingState: null }]);
  assert.deepEqual(response.checks[0].appliedDiscounts, selected.appliedDiscounts);
});

test('Toast refund discovery follows payment GUIDs to old orders, deduplicates IDs and strips card fields', async () => {
  const refundPayment: ToastPayment = { guid: id(30), orderGuid: id(2), checkGuid: id(20), amount: 11, tipAmount: 2,
    refundStatus: 'FULL', refund: { refundAmount: 11, tipRefundAmount: 0, refundBusinessDate: 20261221, refundTransaction: { guid: id(40) } } };
  const historical: ToastOrder = { ...order(), checks: [{ guid: id(20), amount: 10, voided: false, deleted: false,
    selections: [], appliedServiceCharges: [], payments: [refundPayment] }] };
  const paths: string[] = [];
  const adapter = client(url => {
    paths.push(url.pathname);
    if (url.pathname === '/orders/v2/payments') {
      assert.equal(url.searchParams.get('refundBusinessDate'), '20261221');
      assert.equal(url.searchParams.has('paidBusinessDate'), false);
      return Response.json([id(30), id(30)]);
    }
    if (url.pathname === `/orders/v2/payments/${id(30)}`) return Response.json({ ...refundPayment, last4Digits: '9999' });
    return Response.json(historical);
  });
  const result = await adapter.fetchRefundOrdersByBusinessDate(restaurantGuid, 20261221);
  assert.equal(result.orders[0].businessDate, 20261219);
  assert.equal(result.payments.length, 1);
  assert.equal('last4Digits' in result.payments[0], false);
  assert.equal(paths.length, 3);
});

test('Toast modification windows are bounded, inclusive/exclusive and independent from sales dates', async () => {
  const adapter = client(url => {
    assert.equal(url.searchParams.has('businessDate'), false);
    assert.equal(url.searchParams.get('startDate'), '2026-12-20T01:00:00.000Z');
    assert.equal(url.searchParams.get('endDate'), '2026-12-20T03:00:00.000Z');
    return Response.json([order()]);
  });
  assert.equal((await adapter.fetchOrdersModified(restaurantGuid, '2026-12-20T01:00:00Z', '2026-12-20T03:00:00Z'))[0].businessDate, 20261219);
  await assert.rejects(adapter.fetchOrdersModified(restaurantGuid, '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z'), errorCode('CONFIGURATION'));
  await assert.rejects(adapter.fetchOrdersModified(restaurantGuid, '2026-12-20', '2026-12-21'), errorCode('CONFIGURATION'));
});
