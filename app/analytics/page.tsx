import Link from 'next/link';
import { requireUser } from '../../lib/auth';
import { hasEchoAccess } from '../../lib/echoAccess';
import { isAdminRole } from '../../lib/userAccess';
import { hasFeature, requireFeatureForUser } from '../../lib/organizations';
import { formatDateInputValue } from '../../lib/dateTime';
import { parseFilters } from '../../lib/analytics/model';
import { getAnalytics } from '../../lib/analytics/service';
import { PageHeader } from '../components/PageChrome';
import { AnalyticsNavigation } from './AnalyticsNavigation';
import { AnalyticsView } from './AnalyticsView';
import { RelationshipReport } from './RelationshipReport';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Analytics' };

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const { organizationId, organization } = await requireFeatureForUser(user, 'ANALYTICS');
  const query = await searchParams;
  const social = hasEchoAccess(user) && isAdminRole(user.role);
  const forecasting = await hasFeature(organizationId, 'PRODUCTION_FORECASTING');
  let filters;
  try {
    filters = parseFilters(query, formatDateInputValue(new Date(), organization.timezone));
  } catch {
    return <div className="analytics-workspace">
      <PageHeader title="Analytics" />
      <AnalyticsNavigation social={social} forecasting={forecasting} />
      <section className="card">
        <p role="alert">Choose valid dates in order, no later than today, spanning at most 366 days.</p>
        <form action="/analytics" method="get" className="analytics-filter-grid">
          <input type="hidden" name="preset" value="custom" />
          {['market', 'channel', 'product', 'comparison', 'view', 'group', 'q', 'sort'].map(key =>
            typeof query[key] === 'string' ? <input key={key} type="hidden" name={key} value={query[key]} /> : null,
          )}
          <label>Start date<input required type="date" name="start" defaultValue={typeof query.start === 'string' ? query.start : ''} /></label>
          <label>End date<input required type="date" name="end" defaultValue={typeof query.end === 'string' ? query.end : ''} /></label>
          <button type="submit">Update date range</button>
        </form>
        <Link href="/analytics">Reset Analytics filters</Link>
      </section>
    </div>;
  }
  const result = await getAnalytics(organizationId, filters);
  return <div className="analytics-workspace">
    <PageHeader title="Analytics" />
    <AnalyticsNavigation filters={filters} social={social} forecasting={forecasting} />
    <AnalyticsView result={result} filters={filters} />
    <RelationshipReport organizationId={organizationId} start={filters.start} end={filters.end} />
  </div>;
}
