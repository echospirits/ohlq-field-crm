import { z } from 'zod';
import { getAppEnvironment, parseBooleanEnvironmentValue, validateRuntimeEnvironment } from '../appEnvironment';

export const TOAST_REPORTING_ORGANIZATION_ID = 'org_echo_spirits';
export const TOAST_REPORTING_TIMEZONE = 'America/New_York';

export function isIsoBusinessDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const venueSchema = z.object({
  venueKey: z.enum(['GRANDVIEW', 'ON_THE_VINE']),
  restaurantGuid: z.string().uuid(),
  name: z.string().trim().min(1).max(100),
  expectedRestaurantName: z.string().trim().min(1).max(160),
  historyStart: z.string().refine(isIsoBusinessDate),
}).strict();
export type ToastReportingVenueConfig = z.infer<typeof venueSchema>;
export type ToastReportingConfig = {
  apiHost: string;
  clientId: string;
  clientSecret: string;
  venues: ToastReportingVenueConfig[];
};

/** Disabled unless explicitly activated, even on production. Never runs in TST. */
export function toastReportingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return getAppEnvironment(env) === 'production'
    && parseBooleanEnvironmentValue(env.TOAST_REPORTING_ENABLED, 'TOAST_REPORTING_ENABLED') === true;
}

export function parseToastReportingVenues(value: string | undefined): ToastReportingVenueConfig[] {
  try {
    const venues = z.array(venueSchema).length(2).parse(JSON.parse(value || 'null'));
    if (new Set(venues.map(venue => venue.restaurantGuid)).size !== 2
      || new Set(venues.map(venue => venue.venueKey)).size !== 2) throw new Error('Duplicate venue.');
    return venues;
  } catch { throw new Error('Toast reporting requires the two explicitly configured, distinct Echo venues.'); }
}

/** Call before provider requests or persistence. Errors never contain credential values. */
export function getToastReportingConfig(env: NodeJS.ProcessEnv = process.env): ToastReportingConfig {
  const runtime = validateRuntimeEnvironment(env);
  if (runtime.appEnvironment !== 'production' || !toastReportingEnabled(env)
    || env.DATABASE_TARGET_ID !== 'ohlq-field-crm') throw new Error('Toast reporting is disabled for this environment.');
  const host = env.TOAST_REPORTING_API_HOST?.trim();
  if (host !== 'https://ws-api.toasttab.com') throw new Error('Toast reporting API hostname is not the verified production hostname.');
  const clientId = env.TOAST_REPORTING_CLIENT_ID?.trim();
  const clientSecret = env.TOAST_REPORTING_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || clientSecret.length < 20
    || /your_client_secret|placeholder|\*{3,}/i.test(clientSecret)) throw new Error('Toast reporting credentials are not configured.');
  return { apiHost: host, clientId, clientSecret, venues: parseToastReportingVenues(env.TOAST_REPORTING_VENUES_JSON) };
}

/** Existing Board category definitions, applied only when first registering an observed category ID. */
export function initialToastReportingGroup(categoryName: string): 'BAR' | 'SPIRIT_SHOP' | 'UNMAPPED' {
  const name = categoryName.trim().replace(/\s+/g, ' ').toLowerCase();
  if (['spirit shop bottles', 'spirit shop merch', 'spirit shop two cats', 'wine to-go'].includes(name)) return 'SPIRIT_SHOP';
  if (['bar snacks', 'flights', 'menu cocktails', 'n/a beverages', 'no sales category assigned',
    'other cocktails', 'spirits', 'wine & beer', 'beer, seltzer, cider, rtds', 'cocktails',
    'non-alcoholic', 'spirit pours', 'wine'].includes(name)) return 'BAR';
  return 'UNMAPPED';
}
