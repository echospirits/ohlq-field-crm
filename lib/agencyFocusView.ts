import type { Prisma } from '@prisma/client';
import { AGENCY_INTELLIGENCE_RULES_VERSION } from './agencyIntelligenceConfig';

// Old saved recommendations used different criteria. Other actions remain visible during a refresh.
export const agencySalesRiskVersionWhere = {
  OR: [
    { opportunityState: { notIn: ['AT_RISK', 'DEAD_INVENTORY'] } },
    { rulesVersion: AGENCY_INTELLIGENCE_RULES_VERSION },
  ],
} satisfies Prisma.AgencyProductIntelligenceWhereInput;

export const RECENTLY_RESTOCKED = 'RECENTLY_RESTOCKED';

export const recentlyRestockedProductWhere = {
  rulesVersion: AGENCY_INTELLIGENCE_RULES_VERSION,
  status: 'RESOLVED',
  opportunityState: 'INSUFFICIENT_EVIDENCE',
  recommendedAction: 'MONITOR',
  signalSnapshot: { path: ['stockAvailability', 'status'], equals: RECENTLY_RESTOCKED },
} satisfies Prisma.AgencyProductIntelligenceWhereInput;

/** Keep the selected account and search when changing action filters or logging a visit. */
export function agencyFocusHref(query: { agencyId?: string; state?: string; q?: string; page?: string | number }) {
  const params = new URLSearchParams();
  for (const key of ['agencyId', 'state', 'q'] as const) {
    const value = query[key]?.trim();
    if (value) params.set(key, value);
  }
  const page = agencyFocusPageNumber(query.page);
  if (page > 1) params.set('page', String(page));
  return `/agency-focus${params.size ? `?${params}` : ''}`;
}

export const AGENCY_FOCUS_PAGE_SIZE = 25;

export function agencyFocusPageNumber(value?: string | number) {
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, 1_000_000) : 1;
}
