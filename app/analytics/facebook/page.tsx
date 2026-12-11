import Link from 'next/link';
import { buildPageMetadata } from '../../../lib/appBrand';
import { requireEchoAdminSession } from '../../../lib/auth';
import { formatDateOnly, formatEasternDateTime } from '../../../lib/dateTime';
import {
  createFacebookInsightsClient, facebookPostLink, FacebookInsightsError,
  readFacebookPageConfiguration, type FacebookPost,
} from '../../../lib/facebookInsights';
import { facebookReportingPeriods, readFacebookPageReport, type FacebookReportingPeriod } from '../../../lib/facebookReporting';
import { EmptyState, PageHeader, SectionHeading } from '../../components/PageChrome';
import { DashboardMetrics, dashboardNumber } from '../AnalyticsDashboard';
import { AnalyticsTrendChart } from '../AnalyticsTrendChart';
import { SocialPlatformNav } from '../SocialPlatformNav';
import '../analytics.css';
import '../instagram/instagram.css';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata = buildPageMetadata('Facebook Analytics');

const base = '/analytics/facebook';
const href = (page: string, range: FacebookReportingPeriod, post?: string) =>
  `${base}?${new URLSearchParams({ page, range: String(range), ...(post ? { post } : {}) })}`;
const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const;

function title(post: FacebookPost) {
  const first = post.message?.trim().split(/\r?\n/, 1)[0]?.trim();
  if (!first) return 'Facebook post';
  return first.length > 100 ? `${first.slice(0, 97)}…` : first;
}

function connectionMessage(error: unknown) {
  if (error instanceof FacebookInsightsError && error.code === 190) {
    return 'This Facebook Page connection expired or was revoked. Ask an administrator to reconnect it.';
  }
  if (error instanceof FacebookInsightsError && [10, 200].includes(error.code ?? 0)) {
    return 'Meta denied access to this Facebook Page. Check its read-only connection.';
  }
  return 'Facebook Page data could not be retrieved. Try refreshing in a moment.';
}

export default async function FacebookAnalytics({ searchParams }: {
  searchParams: Promise<{ page?: string | string[]; range?: string | string[]; post?: string | string[] }>;
}) {
  await requireEchoAdminSession();

  const config = readFacebookPageConfiguration(process.env.FACEBOOK_INSIGHTS_PAGES);
  const query = await searchParams;
  const range = facebookReportingPeriods.find(days => String(days) === query.range) ?? 30;
  const pages = config.state === 'configured' ? config.pages : [];
  const page = pages.find(item => item.id === query.page) ?? pages[0];
  const client = page ? createFacebookInsightsClient({ page }) : null;
  const identity = client ? await client.readPage().then(data => ({ state: 'ready', data }) as const)
    .catch(error => ({ state: 'error', message: connectionMessage(error) }) as const) : null;
  const [report, posts] = client && identity?.state === 'ready' ? await Promise.all([
    readFacebookPageReport(client, range),
    client.readPosts().catch(() => null),
  ]) : [null, null];

  const selected = (typeof query.post === 'string' ? posts?.find(post => post.id === query.post) : null) ?? posts?.[0];
  const metrics = client && selected ? await client.readPostMetrics(selected.id) : null;
  const permalink = facebookPostLink(selected?.permalink_url);

  return <div className="analytics-workspace instagram-insights">
    <Link className="analytics-back" href="/analytics">← Analytics</Link>
    <PageHeader title="Social Media Analytics"
      meta={page?.label}
      actions={page ? <a className="button secondary" href={href(page.id, range, selected?.id)}>Refresh metrics</a> : undefined} />
    <SocialPlatformNav active="facebook" />
    {config.state !== 'configured' ? <section className="card">
      <EmptyState title={config.state === 'invalid' ? 'Check the Facebook connection' : 'Connect a Facebook Page'}
        description="An administrator can add read-only Facebook Page credentials to this Neat environment." />
    </section> : null}
    {page ? <nav className="instagram-account-picker" aria-label="Facebook Pages">
      {pages.map(item => <Link href={href(item.id, range)} key={item.id}
        aria-current={item.id === page.id ? 'page' : undefined} prefetch={false}>{item.label}</Link>)}
    </nav> : null}
    {identity?.state === 'error' ? <p className="notice" role="alert">{identity.message}</p> : null}
    {page && report && identity?.state === 'ready' ? <>
      <div className="instagram-summary-header">
        <div><h2>Page summary</h2><p className="muted">{formatDateOnly(report.start, dateStyle)} – {formatDateOnly(report.end, dateStyle)}</p></div>
        <nav className="instagram-segments" aria-label="Facebook reporting period">
          {facebookReportingPeriods.map(days => <Link href={href(page.id, days, selected?.id)} key={days}
            aria-current={days === range ? 'page' : undefined} prefetch={false}>{days} days</Link>)}
        </nav>
      </div>
      <DashboardMetrics label="Facebook Page metrics" metrics={[
        { label: 'Content views', value: dashboardNumber(report.views.total), note: `${report.views.daysReported} of ${range} days reported` },
        { label: 'Post reactions', value: dashboardNumber(report.reactions.total), note: `${report.reactions.daysReported} of ${range} days reported` },
        { label: 'Page followers', value: dashboardNumber(identity.data.followers_count ?? null), note: 'Latest available total' },
      ]} />
      <AnalyticsTrendChart title="Facebook content views"
        description="Includes paid and organic views. Gaps indicate missing days from Meta."
        periods={report.points} series={[{ label: 'Views', values: report.points.map(point => point.value) }]} />
      {selected && metrics ? <section className="card workspace-section">
        <SectionHeading title={title(selected)} description={formatEasternDateTime(selected.created_time)}
          actions={permalink ? <a href={permalink} target="_blank" rel="noreferrer">Open on Facebook ↗</a> : undefined} />
        <DashboardMetrics label="Facebook post metrics" metrics={Object.entries(metrics).map(([label, value]) => ({
          label, value: dashboardNumber(value),
        }))} />
        {Object.values(metrics).some(value => value !== null) ? <p className="muted">Lifetime totals · Retrieved {formatEasternDateTime(new Date())}</p> : null}
      </section> : null}
      <section className="card workspace-section">
        <SectionHeading title="Recent posts" count={posts?.length} />
        {posts?.length ? <ul className="instagram-post-list" aria-label="Recent Facebook posts">
          {posts.map(post => <li key={post.id}><Link href={href(page.id, range, post.id)}
            aria-current={post.id === selected?.id ? 'page' : undefined} prefetch={false}>
            <span>{title(post)}</span><time dateTime={post.created_time}>{formatEasternDateTime(post.created_time)}</time>
          </Link></li>)}
        </ul> : <p className="muted">{posts === null ? 'Recent posts could not be retrieved.' : 'Facebook returned no recent published posts.'}</p>}
      </section>
    </> : null}
  </div>;
}
