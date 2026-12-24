'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import { NavigationIcon } from './NavigationIcon';
import { usePathname, useSearchParams } from 'next/navigation';
import { AnalyticsNavigation } from '../analytics/AnalyticsNavigation';
import { isCurrentInsight, type InsightItem } from '../../lib/analytics/reports';
import {
  getAdministrationNavigationGroups,
  getIntelligenceNavigationItems,
  getMobileNavigationItems,
  getMoreNavigationItems,
  getNavigationItems,
  type NavigationItem,
} from './navigationConfig';

type NavGroup = {
  items: NavigationItem[];
  label: string;
};

const mobileItems = getMobileNavigationItems();

const isActivePath = (pathname: string, item: NavigationItem, useSectionMatch = false) => {
  if (item.href === '/') return pathname === '/';
  if (item.href === '/visits') return pathname === item.href;
  if (useSectionMatch && item.matchPrefixes) {
    return item.matchPrefixes.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
};

function NavLink({
  item,
  pathname,
  useSectionMatch = false,
}: {
  item: NavigationItem;
  pathname: string;
  useSectionMatch?: boolean;
}) {
  const isActive = isActivePath(pathname, item, useSectionMatch);

  return (
    <Link
      aria-current={isActive ? 'page' : undefined}
      className={isActive ? 'app-nav-link is-active' : 'app-nav-link'}
      href={item.href}
    >
      <NavigationIcon name={item.key} /><span>{useSectionMatch ? item.mobileLabel ?? item.label : item.label}</span>
    </Link>
  );
}

function NavGroupLinks({ group, pathname }: { group: NavGroup; pathname: string }) {
  return (
    <section className="app-nav-group">
      <p className="app-nav-label">{group.label}</p>
      {group.items.map((item) => (
        <NavLink item={item} key={item.href} pathname={pathname} />
      ))}
    </section>
  );
}

function SidebarDisclosure({ label, items, pathname }: { label: string; items: NavigationItem[]; pathname: string }) {
  if (!items.length) return null;
  const active = items.some((item) => isActivePath(pathname, item));
  return <details className="sidebar-disclosure" open={active || undefined}>
    <summary>{label}<NavigationIcon name="down" /></summary>
    <div>{items.map((item) => <NavLink item={item} key={item.key} pathname={pathname} />)}</div>
  </details>;
}

function AdministrationMenu({ enabledFeatures, hasOrganizationAdminAccess, isPlatformAdmin, pathname }: { enabledFeatures: string[]; hasOrganizationAdminAccess: boolean; isPlatformAdmin: boolean; pathname: string }) {
  const groups = getAdministrationNavigationGroups(enabledFeatures, isPlatformAdmin, hasOrganizationAdminAccess);
  const items = groups.flatMap((group) => group.items);
  const isActive = items.some((item) => isActivePath(pathname, item));
  return <details className={`app-sidebar-administration sidebar-disclosure${isActive ? ' is-active' : ''}`} open={isActive || undefined}>
    <summary><span>Administration</span><NavigationIcon name="down" /></summary>
    <div className="app-sidebar-administration-links">
      {groups.map((group) => <div className="sidebar-administration-group" key={group.label}><h3>{group.label}</h3>{group.items.map((item) => <NavLink item={item} key={item.href} pathname={pathname} />)}</div>)}
    </div>
  </details>;
}

function IntelligenceMenu({ enabledFeatures, isAdmin, isPlatformAdmin, pathname }: { enabledFeatures: string[]; isAdmin: boolean; isPlatformAdmin: boolean; pathname: string }) {
  const items = getIntelligenceNavigationItems(enabledFeatures, isAdmin, isPlatformAdmin);
  if (!items.length) return null;
  return <NavGroupLinks group={{ label: 'Intelligence', items }} pathname={pathname} />;
}

function ProductionMenu({ enabledFeatures, isPlatformAdmin, isTaster = false, pathname }: { enabledFeatures: string[]; isPlatformAdmin: boolean; isTaster?: boolean; pathname: string }) {
  const items = getNavigationItems('production', enabledFeatures, isPlatformAdmin)
    .filter(item => !isTaster || item.key === 'production-supplies');
  if (!items.length) return null;
  return <NavGroupLinks group={{ label: 'Production', items }} pathname={pathname} />;
}

type NavigationProps = {
  enabledFeatures: string[];
  isAdmin: boolean;
  isPlatformAdmin: boolean;
  isTaster: boolean;
  insights: InsightItem[];
};

type InsightsProps = { items: InsightItem[]; pathname: string };

function FilteredInsights(props: InsightsProps) {
  const query = useSearchParams();
  return <AnalyticsNavigation {...props} query={query} />;
}

function InsightsMenu(props: InsightsProps) {
  const links = <AnalyticsNavigation {...props} />;
  if (props.pathname !== '/analytics') return links;
  return <Suspense fallback={links}><FilteredInsights {...props} /></Suspense>;
}

export function AppSidebarNavigation({ enabledFeatures, isAdmin, isPlatformAdmin, isTaster, insights }: NavigationProps) {
  const pathname = usePathname();
  const workItems = getNavigationItems('work', enabledFeatures, isPlatformAdmin);
  const accountItems = getNavigationItems('accounts', enabledFeatures);

  if (isTaster) {
    return (
      <nav aria-label="Primary navigation" className="app-sidebar-nav">
        <ProductionMenu enabledFeatures={enabledFeatures} isPlatformAdmin={isPlatformAdmin} isTaster pathname={pathname} />
        <Link aria-current={pathname === '/visits/new' ? 'page' : undefined} className="app-nav-link app-nav-primary" href="/visits/new">
          Log Visit
        </Link>
        <NavLink item={{ href: '/admin/data-status', key: 'data-health', label: 'Data Status', section: 'utility' }} pathname={pathname} />
      </nav>
    );
  }

  return (
    <nav aria-label="Primary navigation" className="app-sidebar-nav">
      <Link
        aria-current={pathname === '/visits/new' ? 'page' : undefined}
        className="app-nav-link app-nav-primary"
        href="/visits/new"
      >
        <NavigationIcon name="plus" />
        Log Visit
      </Link>

      <NavGroupLinks group={{ label: 'My Work', items: workItems }} pathname={pathname} />
      <NavGroupLinks group={{ label: 'Accounts', items: accountItems }} pathname={pathname} />
      <ProductionMenu enabledFeatures={enabledFeatures} isPlatformAdmin={isPlatformAdmin} pathname={pathname} />
      <IntelligenceMenu enabledFeatures={enabledFeatures} isAdmin={isAdmin} isPlatformAdmin={isPlatformAdmin} pathname={pathname} />
      <InsightsMenu items={insights} pathname={pathname} />
      {!isAdmin && !isPlatformAdmin ? <NavLink item={{ href: '/admin/data-status', key: 'data-health', label: 'Data Status', section: 'utility' }} pathname={pathname} /> : null}

      {isAdmin || isPlatformAdmin ? <AdministrationMenu enabledFeatures={enabledFeatures} hasOrganizationAdminAccess={isAdmin} isPlatformAdmin={isPlatformAdmin} pathname={pathname} /> : null}
    </nav>
  );
}

type BreadcrumbItem = { href: string; label: string };

const getBreadcrumbs = (pathname: string): BreadcrumbItem[] => {
  if (pathname === '/') return [];

  const home = { href: '/', label: 'Home' };
  const routeMap: Array<{ prefix: string; crumbs: BreadcrumbItem[] }> = [
    { prefix: '/production-supplies', crumbs: [{ href: '/production-supplies', label: 'Production Supplies' }] },
    { prefix: '/production-calculators', crumbs: [{ href: '/production-calculators', label: 'Spirits calculators' }] },
    { prefix: '/visits/new', crumbs: [{ href: '/visits/new', label: 'Log Visit' }] },
    { prefix: '/visits/confirmed', crumbs: [{ href: '/visits', label: 'Visits' }, { href: pathname, label: 'Confirmed' }] },
    { prefix: '/visits', crumbs: [{ href: '/visits', label: 'Visit History' }] },
    { prefix: '/alerts', crumbs: [{ href: '/alerts', label: 'Worklist' }] },
    { prefix: '/opportunities', crumbs: [{ href: '/opportunities', label: 'Restaurant Opportunities' }] },
    { prefix: '/agency-focus', crumbs: [{ href: '/agency-focus', label: 'Retail Intelligence' }] },
    { prefix: '/my-week', crumbs: [{ href: '/alerts', label: 'My Work' }, { href: '/?view=week', label: 'My Schedule' }] },
    { prefix: '/agencies/', crumbs: [{ href: '/search', label: 'Accounts' }, { href: '/agencies', label: 'Retail' }, { href: pathname, label: 'Retail' }] },
    { prefix: '/agencies', crumbs: [{ href: '/search', label: 'Accounts' }, { href: '/agencies', label: 'Retail' }] },
    { prefix: '/wholesale-orders', crumbs: [{ href: '/search', label: 'Accounts' }, { href: '/wholesale-orders', label: 'Wholesale Orders' }] },
    { prefix: '/wholesale/', crumbs: [{ href: '/search', label: 'Accounts' }, { href: '/wholesale', label: 'Restaurants' }, { href: pathname, label: 'Account' }] },
    { prefix: '/wholesale', crumbs: [{ href: '/search', label: 'Accounts' }, { href: '/wholesale', label: 'Restaurants' }] },
    { prefix: '/tags', crumbs: [{ href: '/search', label: 'Accounts' }, { href: '/tags', label: 'Tags' }] },
    { prefix: '/search', crumbs: [{ href: '/search', label: 'Accounts' }] },
    { prefix: '/accounts', crumbs: [{ href: '/search', label: 'Accounts' }] },
    { prefix: '/users', crumbs: [{ href: '/users', label: 'Administration' }, { href: '/users', label: 'Users' }] },
    { prefix: '/admin/account-research', crumbs: [{ href: pathname, label: 'Account Research' }] },
    { prefix: '/admin/organization', crumbs: [{ href: '/users', label: 'Administration' }, { href: pathname, label: 'Echo Settings' }] },
    { prefix: '/admin/data-status', crumbs: [{ href: '/users', label: 'Administration' }, { href: pathname, label: 'Data Health' }] },
    { prefix: '/admin/weekly-digest', crumbs: [{ href: '/users', label: 'Administration' }, { href: pathname, label: 'Weekly Digest' }] },
    { prefix: '/admin/opportunity-performance', crumbs: [{ href: pathname, label: 'Opportunity Performance' }] },
    { prefix: '/settings/calendar', crumbs: [{ href: '/profile', label: 'Profile' }, { href: '/settings/calendar', label: 'Calendar' }] },
    { prefix: '/profile', crumbs: [{ href: '/profile', label: 'Profile' }] },
  ];
  const match = routeMap.find((route) => pathname === route.prefix || pathname.startsWith(route.prefix));

  return [home, ...(match?.crumbs ?? [])];
};

function InsightBreadcrumbs({ pathname, items }: InsightsProps) {
  const query = useSearchParams();
  const current = items.find(item => isCurrentInsight(item, pathname, query));
  return (
    <nav aria-label="Breadcrumb" className="app-breadcrumbs">
      <span><Link href="/">Home</Link></span>
      <span><span aria-hidden="true">/</span>Insights</span>
      {current ? <span><span aria-hidden="true">/</span><strong aria-current="page">{current.label}</strong></span> : null}
    </nav>
  );
}

export function AppBreadcrumbs({ isTaster, insights }: { isTaster: boolean; insights: InsightItem[] }) {
  const pathname = usePathname();
  if (!isTaster && (pathname === '/analytics' || pathname.startsWith('/analytics/'))) {
    return <Suspense fallback={null}><InsightBreadcrumbs items={insights} pathname={pathname} /></Suspense>;
  }
  const breadcrumbs = isTaster ? [] : getBreadcrumbs(pathname);

  if (breadcrumbs.length === 0) return null;

  return (
    <nav aria-label="Breadcrumb" className="app-breadcrumbs">
      {breadcrumbs.map((item, index) => {
        const isLast = index === breadcrumbs.length - 1;
        return (
          <span key={`${item.href}-${index}`}>
            {index > 0 ? <span aria-hidden="true">/</span> : null}
            {isLast ? <strong aria-current="page">{item.label}</strong> : <Link href={item.href}>{item.label}</Link>}
          </span>
        );
      })}
    </nav>
  );
}

export function MobileTabbar({ enabledFeatures, isAdmin, isPlatformAdmin, isTaster, insights }: NavigationProps) {
  const pathname = usePathname();
  const moreItems = getMoreNavigationItems(isAdmin, enabledFeatures, isPlatformAdmin);

  if (isTaster) return <nav className="mobile-tabbar mobile-tabbar-taster" aria-label="Quick field actions" style={{ gridTemplateColumns: `repeat(${2 + (enabledFeatures.includes('PRODUCTION_SUPPLIES') ? 1 : 0)}, minmax(0, 1fr))` }}>
    {enabledFeatures.includes('PRODUCTION_SUPPLIES') ? <NavLink item={{ href: '/production-supplies', key: 'production-supplies', label: 'Supplies', section: 'production' }} pathname={pathname} /> : null}
    <NavLink item={{ href: '/visits/new', key: 'visits', label: 'Log Visit', section: 'work' }} pathname={pathname} />
    <NavLink item={{ href: '/profile', key: 'profile', label: 'Profile', section: 'utility' }} pathname={pathname} />
  </nav>;

  return (
    <nav className="mobile-tabbar" aria-label="Quick field actions">
      {mobileItems.map((item) => (
        <NavLink item={item} key={item.href} pathname={pathname} useSectionMatch />
      ))}
      <details className="mobile-more" key={pathname} onClick={(event) => { if ((event.target as HTMLElement).closest("a")) event.currentTarget.open = false; }} onKeyDown={(event) => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); } }}>
        <summary><NavigationIcon name="more" /><span>More</span></summary>
        <div className="mobile-more-menu">
          <Link className="app-nav-link mobile-more-visit" href="/visits/new" aria-current={pathname === '/visits/new' ? 'page' : undefined}><NavigationIcon name="plus" /><span>Log visit</span></Link>
          <ProductionMenu enabledFeatures={enabledFeatures} isPlatformAdmin={isPlatformAdmin} pathname={pathname} />
          <IntelligenceMenu enabledFeatures={enabledFeatures} isAdmin={isAdmin} isPlatformAdmin={isPlatformAdmin} pathname={pathname} />
          <InsightsMenu items={insights} pathname={pathname} />
          {moreItems.filter(item => item.section !== 'production').map((item) => (
            <NavLink item={item} key={item.key} pathname={pathname} />
          ))}
        </div>
      </details>
    </nav>
  );
}
