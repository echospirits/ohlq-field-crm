import Link from 'next/link';
import { Suspense } from 'react';
import { formatDateOnly } from '../../../lib/dateTime';
import type {
  InstagramAccountSummary,
  InstagramActivityPoint,
  InstagramReportingPeriod,
} from '../../../lib/instagramAccountSummary';
import { InstagramActivityChart } from './InstagramActivityChart';

const totalsFormat = new Intl.NumberFormat('en-US');
const changeFormat = new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero' });
const dateDisplay = { month: 'short', day: 'numeric' } as const;
const dateRange = (start: string, end: string) =>
  `${formatDateOnly(start, dateDisplay)} – ${formatDateOnly(end, dateDisplay)}`;
const display = (value: number | null, formatter = totalsFormat) =>
  value === null ? <span aria-label="Unavailable" title="Unavailable">—</span> : formatter.format(value);

type Period = InstagramAccountSummary['periods'][number];
const rows: Array<{ label: string; value: (period: Period) => number | null; change?: boolean }> = [
  { label: 'Views', value: period => period.metrics.views },
  { label: 'Accounts reached', value: period => period.metrics.reach },
  { label: 'Accounts engaged', value: period => period.metrics.accounts_engaged },
  { label: 'Interactions', value: period => period.metrics.total_interactions },
  { label: 'Likes', value: period => period.metrics.likes },
  { label: 'Comments', value: period => period.metrics.comments },
  { label: 'Shares', value: period => period.metrics.shares },
  { label: 'Saves', value: period => period.metrics.saves },
  { label: 'New follows', value: period => period.follows },
  { label: 'Unfollows', value: period => period.unfollows },
  { label: 'Net follower change', value: period => period.netFollowers, change: true },
];

function FollowerActivity({ period }: { period: Period }) {
  const followerActions = period.follows === null || period.unfollows === null ? null : period.follows + period.unfollows;
  const followsShare = followerActions && period.follows !== null ? period.follows / followerActions * 100 : null;
  return <section className="card instagram-followers-panel" aria-labelledby="instagram-follower-title">
    <header className="instagram-panel-header">
      <div><h3 id="instagram-follower-title">Follower activity</h3><p className="muted">{dateRange(period.start, period.end)}</p></div>
    </header>
    <div className="instagram-follower-visual">
      <div
        className="instagram-follower-ring"
        style={followsShare === null ? undefined : {
          background: `conic-gradient(var(--instagram-follow-color) ${followsShare}%, var(--instagram-unfollow-color) 0)`,
        }}
        aria-hidden="true"
      />
      <div className="instagram-follower-center">
        <strong>{display(period.netFollowers, changeFormat)}</strong>
        <span className="muted">Net change</span>
      </div>
    </div>
    <dl className="instagram-follower-legend">
      <div><dt><span className="instagram-color-key" data-tone="follow" aria-hidden="true" />New follows</dt><dd>{display(period.follows)}</dd></div>
      <div><dt><span className="instagram-color-key" data-tone="unfollow" aria-hidden="true" />Unfollows</dt><dd>{display(period.unfollows)}</dd></div>
    </dl>
  </section>;
}

async function AccountActivity({ activity }: { activity: Promise<InstagramActivityPoint[]> }) {
  return <InstagramActivityChart points={await activity} />;
}

export async function InstagramSummary({
  load,
  activity,
  range,
  rangeLinks,
}: {
  load: Promise<InstagramAccountSummary>;
  activity: Promise<InstagramActivityPoint[]>;
  range: InstagramReportingPeriod;
  rangeLinks: Array<{ period: InstagramReportingPeriod; href: string }>;
}) {
  const data = await load;
  const periods = data.periods;
  const active = periods.find(period => period.days === range) ?? periods[1];
  const headlineMetrics = [
    { label: 'Views', value: active.metrics.views, tone: 'views', detail: active.metrics.reach === null ? null : `${totalsFormat.format(active.metrics.reach)} accounts reached` },
    { label: 'Interactions', value: active.metrics.total_interactions, tone: 'interactions', detail: active.metrics.accounts_engaged === null ? null : `${totalsFormat.format(active.metrics.accounts_engaged)} accounts engaged` },
    { label: 'Net follower change', value: active.netFollowers, tone: 'change', change: true },
    { label: 'Current followers', value: data.currentFollowers, tone: 'followers', detail: 'Latest available total' },
  ];

  return <section className="workspace-section instagram-summary" aria-labelledby="instagram-summary-title">
    <header className="instagram-summary-header">
      <div><h2 id="instagram-summary-title">Account summary</h2><p className="muted">{dateRange(active.start, active.end)}</p></div>
      <nav className="instagram-segments" aria-label="Instagram reporting period">
        {rangeLinks.map(link => <Link
          key={link.period}
          href={link.href}
          aria-current={link.period === range ? 'page' : undefined}
          prefetch={false}
          scroll={false}
        >
          {link.period} days
        </Link>)}
      </nav>
    </header>
    <dl className="instagram-headline-metrics" aria-label="Headline Instagram metrics">
      {headlineMetrics.map(metric => <div className="instagram-headline-metric" data-tone={metric.tone} key={metric.label}>
        <dt>{metric.label}</dt>
        <dd>{display(metric.value, metric.change ? changeFormat : totalsFormat)}</dd>
        {metric.detail ? <dd className="instagram-metric-detail">{metric.detail}</dd> : null}
      </div>)}
    </dl>
    <div className="instagram-summary-panels">
      <Suspense fallback={<section className="card instagram-activity-panel"><h3>Account activity</h3><p className="muted instagram-chart-empty" role="status">Loading activity…</p></section>}>
        <AccountActivity activity={activity} />
      </Suspense>
      <FollowerActivity period={active} />
    </div>
    <details className="card instagram-period-comparison">
      <summary>Compare 7, 30, and 90 days</summary>
      <div className="table-scroll" role="region" aria-label="Instagram account summary by date range" tabIndex={0}>
        <table className="instagram-summary-table">
          <thead>
            <tr>
              <th scope="col">Metric</th>
              {periods.map(period => <th key={period.days} scope="col" data-current={period.days === range ? true : undefined}>
                {period.days} days
                <small>{dateRange(period.start, period.end)}</small>
              </th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => <tr key={row.label}>
              <th scope="row">{row.label}</th>
              {periods.map(period => <td key={period.days} data-current={period.days === range ? true : undefined}>
                {display(row.value(period), row.change ? changeFormat : totalsFormat)}
              </td>)}
            </tr>)}
          </tbody>
        </table>
      </div>
      <p className="muted">Periods end yesterday in Instagram’s reporting time zone. Recent data may take up to 48 hours to settle.</p>
      {periods.some(period => !period.hasUniqueWindow) ? <p className="muted">Unique reach and engagement are available only for periods Meta can return in a single request.</p> : null}
    </details>
  </section>;
}
