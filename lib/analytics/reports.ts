import { hasEchoAccess } from '../echoAccess';

const salesReports = [
  { key: 'sales', label: 'Sales Overview' },
  { key: 'accounts', label: 'Account Performance' },
  { key: 'activity', label: 'Activity & Effectiveness' },
] as const;

export function salesReport(view: unknown) {
  return salesReports.find((item) => item.key === view) ?? salesReports[0];
}

export type InsightItem = { key: string; label: string; href: string; view?: string };

// Resolve navigation on the server. Each destination also enforces its own
// access policy. Forecasting is licensed independently from general Analytics.
export function getInsightsNavigationItems(
  features: readonly string[],
  user: { role: string; organizationId: string | null } | null,
): InsightItem[] {
  if (!user || user.role === 'TASTER') return [];
  const items: InsightItem[] = [];
  if (features.includes('ANALYTICS')) {
    for (const { key, label } of salesReports) {
      items.push({ key: 'insight-' + key, label, view: key, href: '/analytics?view=' + key });
    }
    if (hasEchoAccess(user) && user.role === 'ADMIN') {
      items.push({ key: 'experiences', label: 'Experiences', href: '/analytics/experiences' });
    }
    if (hasEchoAccess(user) && (user.role === 'ADMIN' || user.role === 'PLATFORM_ADMIN')) {
      items.push({ key: 'social', label: 'Social Media Analytics', href: '/analytics/instagram' });
    }
  }
  if (features.includes('PRODUCTION_FORECASTING') && hasEchoAccess(user)) {
    items.push({
      key: 'production-forecasting',
      label: 'Production Forecasting',
      href: '/analytics/production',
    });
  }
  return items;
}

type Query = Pick<URLSearchParams, 'get'>;
export function isCurrentInsight(item: InsightItem, path: string, query?: Query) {
  if (item.view) return path === '/analytics' && salesReport(query?.get('view')).key === item.view;
  if (item.key === 'social' && path === '/analytics/facebook') return true;
  return path === item.href || path.startsWith(item.href + '/');
}

const filterKeys = [
  'preset',
  'start',
  'end',
  'market',
  'channel',
  'product',
  'comparison',
  'group',
  'q',
  'sort',
];
export function insightHref(item: InsightItem, path: string, query?: Query) {
  if (!item.view || path !== '/analytics' || !query) return item.href;
  const params = new URLSearchParams({ view: item.view });
  for (const name of filterKeys) {
    const value = query.get(name);
    if (value) params.set(name, value);
  }
  // Omitting page resets the new view to its first page.
  return '/analytics?' + params;
}
