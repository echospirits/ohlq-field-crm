import { z } from 'zod';
import { createToastReportingClient, type ToastReportingClient } from '../toastReporting/api';
import { getToastReportingConfig, type ToastReportingVenueConfig } from '../toastReporting/config';
import { type ToastOrder } from '../toastReporting/types';
import { categoryMap, attribute } from './attribution';
import { type Assignment, readSchedule, mappingSchema, resolveGuideServers, type Mapping } from './guides';
import { echoEventbriteOrg, type Read } from './eventbrite';
import type { Evidence } from './model';

const sheet = '1hetFcFsrOhvOn1e5ZeqJdVoIlCiBjqeBBi1YtZQnAyQ';
async function json(url: URL, options: RequestInit) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(15000),
        cache: 'no-store',
        redirect: 'error',
      });
      if (r.ok) {
        const body = await r.text();
        if (body.length > 16 * 1024 * 1024) throw new Error('Response exceeds limit');
        return JSON.parse(body) as unknown;
      }
      await r.body?.cancel();
      if (r.status < 500 && r.status !== 429 && r.status !== 408) break;
    } catch {
      /* Never echo provider bodies, URLs, or credentials. */
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
  }
  throw new Error('Experience provider unavailable');
}
export function eventReader(token: string): Read {
  return (path, params) => {
    const url = new URL('https://www.eventbriteapi.com/v3/organizations/' + echoEventbriteOrg + '/' + path);
    url.search = new URLSearchParams(params).toString();
    return json(url, { headers: { Authorization: 'Bearer ' + token } });
  };
}
export async function fetchGuides(from: string, to: string, env = process.env) {
  const {
    EXPERIENCES_SHEETS_CLIENT_ID: client_id,
    EXPERIENCES_SHEETS_CLIENT_SECRET: client_secret,
    EXPERIENCES_SHEETS_REFRESH_TOKEN: refresh_token,
  } = env;
  if (!client_id || !client_secret || !refresh_token) throw new Error('Sheets read access missing');
  const token = z.object({ access_token: z.string().min(1) }).parse(
    await json(new URL('https://oauth2.googleapis.com/token'), {
      method: 'POST',
      body: new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: 'refresh_token' }),
    }),
  );
  const url = new URL(
    'https://sheets.googleapis.com/v4/spreadsheets/' +
      sheet +
      '/values/' +
      encodeURIComponent("'Tour Signups'!A1:F9999"),
  );
  url.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
  url.searchParams.set('dateTimeRenderOption', 'SERIAL_NUMBER');
  const result = z
    .object({ values: z.array(z.unknown()).min(2).max(9999) })
    .parse(await json(url, { headers: { Authorization: 'Bearer ' + token.access_token } }));
  return readSchedule(result.values, from, to);
}

// The two day readers share this queue, including retries and page requests.
// Keep below Toast's five ordersBulk requests per second for this location.
export function paceOrderReads(send: typeof fetch, pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))): typeof fetch {
  let next = Promise.resolve();
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.pathname === '/orders/v2/ordersBulk') {
      const slot = next;
      next = slot.then(() => pause(300));
      await slot;
      init?.signal?.throwIfAborted();
    }
    return send(input, init);
  };
}

export function toastOptions(env = process.env) {
  const config = getToastReportingConfig(env);
  const venue = config.venues.find((v) => v.venueKey === 'GRANDVIEW');
  if (!venue) throw new Error('Grandview is not configured');
  const mapping: Mapping = mappingSchema.parse(JSON.parse(env.EXPERIENCES_GUIDE_MAP ?? 'null'));
  const client = createToastReportingClient({
    baseUrl: config.apiHost,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    fetchResponse: paceOrderReads(fetch),
    maxRetries: 2,
    operationTimeoutMs: 45000,
  });
  return { venue, mapping, client };
}
export async function readAttributedSales(
  client: Pick<ToastReportingClient,
    'fetchRestaurant' | 'fetchEmployeeReferences' | 'fetchCategories' | 'fetchOrdersByBusinessDate'>,
  config: ToastReportingVenueConfig,
  mapping: Mapping,
  assignments: Assignment[],
  evidence: Map<string, Evidence>,
  deadline: number,
) {
  if (config.venueKey !== 'GRANDVIEW') throw new Error('Verify Grandview venue');
  const restaurant = config.restaurantGuid;
  const venue = await client.fetchRestaurant(restaurant);
  if (
    venue.guid !== restaurant ||
    venue.general.archived ||
    venue.general.timeZone !== 'America/New_York' ||
    venue.general.currencyCode !== 'USD' ||
    venue.general.name.trim().toLowerCase() !== config.expectedRestaurantName.trim().toLowerCase()
  )
    throw new Error('Verify Grandview venue');
  if (!assignments.length || Date.now() >= deadline) return 0;
  const linked = resolveGuideServers(mapping, await client.fetchEmployeeReferences(restaurant));
  const days = new Map<string, Assignment[]>();
  for (const a of assignments) {
    // Leave the entire session pending if a primary or confirmed backup is
    // missing. A partial match cannot establish the session's sales.
    const servers = new Set<string>();
    if (!a.servers.size || [...a.servers].some(id => !linked.has(id))) continue;
    for (const id of a.servers) {
      for (const ref of linked.get(id)!) servers.add(ref);
    }
    const day = a.session.start.slice(0, 10);
    const group = days.get(day) ?? [];
    group.push({ ...a, servers });
    days.set(day, group);
  }
  if (!days.size || Date.now() >= deadline) return 0;
  const categories = categoryMap(await client.fetchCategories(restaurant));
  if (!categories.size) throw new Error('No classified categories');
  // Re-read original business days to capture corrected orders and later item refunds.
  // Finish complete days before marking them covered. Do not persist order objects.
  const todo = [...days.keys()]
    .filter((day) => day >= config.historyStart)
    .sort()
    .reverse();
  let success = 0;
  const worker = async () => {
    while (todo.length && Date.now() < deadline) {
      const day = todo.shift()!;
      let orders: ToastOrder[];
      try {
        orders = await client.fetchOrdersByBusinessDate(restaurant, day);
      } catch {
        continue;
      }
      for (const a of days.get(day)!) {
        const result = attribute(a, orders, categories);
        evidence.set(a.session.id, result);
        if (result.status === 'verified') success++;
      }
    }
  };
  await Promise.all([worker(), worker()]);
  return success;
}
