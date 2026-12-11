import '../analytics.css';
import './instagram.css';
import Link from 'next/link';
import { Suspense } from 'react';
import { buildPageMetadata } from '../../../lib/appBrand';
import { requireEchoAdminSession } from '../../../lib/auth';
import { formatEasternDate, formatEasternDateTime } from '../../../lib/dateTime';
import {
  instagramReportingPeriods,
  readInstagramAccountSummary,
  readInstagramActivity,
  type InstagramReportingPeriod,
} from '../../../lib/instagramAccountSummary';
import {
  createInstagramInsightsClient,
  InstagramInsightsError,
  instagramPostKey,
  instagramPostSupportsInsights,
  type InstagramInsightsPost,
} from '../../../lib/instagramInsights';
import { EmptyState, PageHeader, SectionHeading } from '../../components/PageChrome';
import { InstagramSummary } from './InstagramSummary';
import { SocialPlatformNav } from '../SocialPlatformNav';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata = buildPageMetadata('Social Media Analytics');

const pilotAccounts = [
  { handle: 'echospirits', label: 'Echo Spirits' },
  { handle: 'thebaratechospirits', label: 'The Bar' },
  { handle: 'echospiritsonthevine', label: 'On the Vine' },
] as const;
const pagePath = '/analytics/instagram';

function insightsHref(handle: string, range: InstagramReportingPeriod, post?: string | null) {
  const query = new URLSearchParams({ account: handle, range: String(range) });
  if (post) query.set('post', post);
  return `${pagePath}?${query}`;
}
const numbers = new Intl.NumberFormat('en-US');
const metricLabels = {
  views: 'Views',
  reach: 'Accounts reached',
  likes: 'Likes',
  comments: 'Comments',
  shares: 'Shares',
  saves: 'Saves',
  profileVisits: 'Profile visits',
  follows: 'Follows',
} as const;

function postTitle(post: InstagramInsightsPost) {
  const firstLine = post.caption?.trim().split(/\r?\n/, 1)[0]?.trim();
  if (firstLine) return firstLine.length > 100 ? `${firstLine.slice(0, 97)}…` : firstLine;
  if (post.media_type === 'CAROUSEL_ALBUM') return 'Carousel';
  return post.media_product_type === 'REELS' ? 'Reel' : 'Feed post';
}

function connectionMessage(error: unknown) {
  if (error instanceof InstagramInsightsError && error.code === 190) {
    return 'The Instagram connection has expired or been revoked. Replace the read-only Meta credential to reconnect.';
  }
  return 'Social Media Analytics could not be retrieved. Try refreshing in a moment.';
}

export default async function InstagramInsightsPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string | string[]; post?: string | string[]; range?: string | string[] }>;
}) {
  await requireEchoAdminSession();

  const accessToken = process.env.INSTAGRAM_INSIGHTS_ACCESS_TOKEN?.trim();
  const query = await searchParams;
  const account = pilotAccounts.find(candidate => candidate.handle === query.account) ?? pilotAccounts[0];
  const postKey = typeof query.post === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(query.post) ? query.post : null;
  const range = instagramReportingPeriods.find(period => String(period) === query.range) ?? 30;
  const refreshHref = insightsHref(account.handle, range, postKey);

  async function loadPosts() {
    if (!accessToken) return { state: 'unconfigured' } as const;

    try {
      const client = createInstagramInsightsClient({
        accessToken,
        version: process.env.INSTAGRAM_INSIGHTS_API_VERSION ?? 'v27.0',
      });
      const accounts = await client.readAssignedAccounts();
      const assigned = accounts.find(candidate => candidate.username.toLowerCase() === account.handle);
      if (!assigned) return { state: 'unassigned' } as const;

      const observedAt = new Date();
      const summary = readInstagramAccountSummary(client, assigned.id, observedAt);
      const activity = readInstagramActivity(client, assigned.id, range, observedAt);
      const feed = await client.readPosts(assigned.id).catch(() => null);
      const posts = (feed?.posts ?? []).filter(post => instagramPostSupportsInsights(post) && instagramPostKey(post.permalink))
        .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp));
      const selected = postKey ? posts.find(post => instagramPostKey(post.permalink) === postKey) : posts[0];
      if (!selected) return { state: 'ready', summary, activity, posts, selected: null, postsUnavailable: !feed } as const;

      try {
        const metrics = await client.readPostMetrics(selected);
        return { state: 'ready', summary, activity, posts, selected, metrics, observedAt: new Date() } as const;
      } catch (error) {
        return { state: 'ready', summary, activity, posts, selected, metricError: connectionMessage(error) } as const;
      }
    } catch (error) {
      return { state: 'error', message: connectionMessage(error) } as const;
    }
  }

  const data = await loadPosts();
  return <div className="analytics-workspace instagram-insights">
    <Link className="analytics-back" href="/analytics">← Analytics</Link>
    <PageHeader
      title="Social Media Analytics"
      meta={<span>@{account.handle}</span>}
      actions={data.state !== 'unconfigured' ? <a className="button secondary" href={refreshHref}>Refresh metrics</a> : undefined}
    />
    <SocialPlatformNav active="instagram" />
    <nav className="instagram-account-picker" aria-label="Instagram accounts">
      {pilotAccounts.map(candidate => <Link
        key={candidate.handle}
        href={insightsHref(candidate.handle, range)}
        aria-current={candidate.handle === account.handle ? 'page' : undefined}
        prefetch={false}
      >
        {candidate.label}
      </Link>)}
    </nav>
    {data.state === 'unconfigured' ? <section className="card">
      <EmptyState title="Instagram is ready to connect" description="Add the read-only Meta credential to this Neat environment to load live posts." />
    </section> : null}
    {data.state === 'unassigned' ? <section className="card">
      <EmptyState title="Instagram account pending" description={`Finish connecting @${account.handle} in Echo Social Insights to load its posts.`} />
    </section> : null}
    {data.state === 'error' ? <p className="notice" role="alert">{data.message}</p> : null}
    {data.state === 'ready' ? <>
      <Suspense fallback={<section className="card workspace-section"><p role="status">Loading account totals…</p></section>}>
        <InstagramSummary
          load={data.summary}
          activity={data.activity}
          range={range}
          rangeLinks={instagramReportingPeriods.map(period => ({
            period, href: insightsHref(account.handle, period, postKey),
          }))}
        />
      </Suspense>
      {data.selected ? <section className="card workspace-section">
        <SectionHeading
          title={postTitle(data.selected)}
          description={formatEasternDate(data.selected.timestamp)}
          actions={<a href={data.selected.permalink} target="_blank" rel="noreferrer">Open on Instagram ↗</a>}
        />
        {data.metrics ? <>
          <dl className="analytics-kpis" aria-label="Lifetime Instagram post metrics">
            {Object.entries(metricLabels).map(([key, label]) => {
              const value = data.metrics[key as keyof typeof metricLabels];
              return <div className="analytics-kpi" key={key}>
                <dt className="muted">{label}</dt>
                <dd><strong>{value === null ? 'Unavailable' : numbers.format(value)}</strong></dd>
              </div>;
            })}
          </dl>
          <p className="muted">Lifetime totals · Retrieved {formatEasternDateTime(data.observedAt)}</p>
        </> : <p className="notice" role="alert">{data.metricError}</p>}
        <p className="muted">View the follower and non-follower split in Instagram’s post Insights.</p>
      </section> : <section className="card">
        <EmptyState
          title={data.postsUnavailable ? 'Recent posts unavailable' : postKey ? 'Post outside the recent list' : 'No recent posts'}
          description={data.postsUnavailable ? 'Refresh metrics to try loading the posts again.' : postKey ? 'Select a post below to see its metrics.' : 'Recent feed posts and Reels will appear here when Instagram returns them.'}
        />
      </section>}
      {data.posts.length ? <section className="card workspace-section">
        <SectionHeading title="Recent posts" count={data.posts.length} />
        <ul className="instagram-post-list" aria-label="Recent Instagram posts">
          {data.posts.map(post => <li key={post.id}>
            <Link
              href={insightsHref(account.handle, range, instagramPostKey(post.permalink))}
              aria-current={post.id === data.selected?.id ? 'page' : undefined}
              prefetch={false}
            >
              <span>{postTitle(post)}</span>
              <time className="muted" dateTime={new Date(post.timestamp).toISOString()}>{formatEasternDate(post.timestamp)}</time>
            </Link>
          </li>)}
        </ul>
      </section> : null}
    </> : null}
  </div>;
}
