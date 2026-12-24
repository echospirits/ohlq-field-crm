import type { Metadata } from 'next';
import type { CSSProperties } from 'react';
import { getCurrentUser, getUserDisplayName } from '../lib/auth';
import { APP_COMPANY, APP_DESCRIPTION, APP_NAME } from '../lib/appBrand';
import { isAdminRole, isTasterRole } from '../lib/userAccess';
import { getOrganizationContext, getOrganizationFeatures } from '../lib/organizations';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { getInsightsNavigationItems } from '../lib/analytics/reports';
import Link from 'next/link';
import { AppBreadcrumbs, AppSidebarNavigation, MobileTabbar } from './components/AppNavigation';
import { GlobalSearchForm } from './components/GlobalSearchForm';
import { ActionNotice } from './components/ActionNotice';
import './styles.css';
import './crm/crm.css';
import './redesign.css';
import './theme.css';
import './field-workspace.css';
import './workspace-foundation.css';
import './field-data.css';
import './daily-work.css';
import { AppearanceSync } from './components/AppearanceSync';
import { UsageTracker } from './components/UsageTracker';
import { getAppEnvironment, getEnvironmentLabel } from '../lib/appEnvironment';
import { hasSupplyAccess, readSupplySettings } from '../lib/productionSupplies/config';

export const metadata: Metadata = {
  applicationName: APP_NAME,
  title: {
    default: APP_NAME,
    template: `%s | ${APP_NAME}`,
  },
  description: APP_DESCRIPTION,
  appleWebApp: {
    capable: true,
    title: APP_NAME,
  },
  openGraph: {
    title: APP_NAME,
    description: APP_DESCRIPTION,
    siteName: APP_NAME,
    type: 'website',
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const appEnvironment = getAppEnvironment();
  const user = await getCurrentUser();
  const isTaster = user ? isTasterRole(user.role) : false;
  const organizationContext = user ? await getOrganizationContext(user) : null;
  const enabledFeatures = organizationContext ? [...await getOrganizationFeatures(organizationContext.organizationId)].filter(key => key !== 'PRODUCTION_SUPPLIES' || Boolean(user && hasSupplyAccess(user, readSupplySettings(organizationContext.organization.crmPreferences)))) : [];
  const isPlatformAdmin = false;
  const insights = getInsightsNavigationItems(enabledFeatures, user);
  const isAdmin = Boolean(user && isAdminRole(user.role) && (!isPlatformAdmin || organizationContext));
  const tenantAppName = organizationContext?.organization.appName || APP_NAME;
  const tenantCompany = organizationContext?.organization.displayName || APP_COMPANY;
  // Echo's approved product palette is owned by the shared theme. Preserve
  // configured brand overrides for any future non-Echo organization context.
  const tenantTheme = organizationContext && organizationContext.organization.id !== ECHO_ORGANIZATION_ID
    ? ({
        '--accent': organizationContext.organization.brandPrimaryColor,
        '--accent-hover': `color-mix(in oklab, ${organizationContext.organization.brandPrimaryColor} 82%, black)`,
        '--accent-2': organizationContext.organization.brandAccentColor,
      } as CSSProperties)
    : undefined;

  return (
    <html lang="en" data-theme={user?.darkMode ? 'dark' : 'light'}>
      <body className={appEnvironment !== 'production' ? 'has-environment-banner' : undefined} style={tenantTheme}>
        {user ? <AppearanceSync darkMode={user.darkMode} /> : null}
        {user ? <UsageTracker userId={user.id} /> : null}
        {appEnvironment !== 'production' ? (
          <div className="environment-banner" role="status">
            {APP_NAME} — {getEnvironmentLabel().toUpperCase()} ENVIRONMENT
          </div>
        ) : null}
        <a className="skip-link" href="#main-content">Skip to content</a>
        {user ? (
          <>
            <aside>
              <div className="app-brand" aria-label={`${tenantAppName} for ${tenantCompany}`}>
                <strong>{tenantAppName}</strong>
                <span>{tenantCompany}</span>
              </div>
              <AppSidebarNavigation insights={insights} enabledFeatures={enabledFeatures} isAdmin={isAdmin} isPlatformAdmin={isPlatformAdmin} isTaster={isTaster} />
              <div className="user-card">
                <span className="sr-only">Signed in as</span>
                <strong>{getUserDisplayName(user)}</strong>
                <span className="pill">{isAdmin ? 'Admin' : isTaster ? 'Taster' : 'User'}</span>
                <nav className="user-card-links" aria-label="Account">
                  <Link className="user-card-profile" href="/profile">Profile &amp; preferences</Link>
                </nav>
                <form action="/api/auth/logout" method="post">
                  <button className="secondary" type="submit">
                    Sign out
                  </button>
                </form>
              </div>
            </aside>
            <main id="main-content">
              {!isTaster ? <header className="app-desktop-topbar"><GlobalSearchForm compact /><Link href="/profile">{getUserDisplayName(user)}</Link></header> : null}
              <AppBreadcrumbs insights={insights} isTaster={isTaster} />
              <ActionNotice />
              {children}
            </main>
            <MobileTabbar insights={insights} enabledFeatures={enabledFeatures} isAdmin={isAdmin} isPlatformAdmin={isPlatformAdmin} isTaster={isTaster} />
          </>
        ) : (
          <main className="public-main" id="main-content">{children}</main>
        )}
      </body>
    </html>
  );
}
