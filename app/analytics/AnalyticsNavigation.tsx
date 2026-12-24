import Link from 'next/link';
import { insightHref, isCurrentInsight, type InsightItem } from '../../lib/analytics/reports';
import { NavigationIcon } from '../components/NavigationIcon';

export function AnalyticsNavigation({
  items,
  pathname,
  query,
}: {
  items: InsightItem[];
  pathname: string;
  query?: Pick<URLSearchParams, 'get'>;
}) {
  if (!items.length) return null;
  return (
    <section className="app-nav-group" aria-label="Insights">
      <p className="app-nav-label">Insights</p>
      {items.map((item) => {
        const active = isCurrentInsight(item, pathname, query);
        return (
          <Link
            key={item.key}
            className={active ? 'app-nav-link is-active' : 'app-nav-link'}
            aria-current={active ? 'page' : undefined}
            href={insightHref(item, pathname, query)}
            prefetch={false}
          >
            <NavigationIcon name={item.key} />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </section>
  );
}
