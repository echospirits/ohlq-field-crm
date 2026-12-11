import { formatDateInputValue, zonedDateTimeToUtc } from './dateTime';
import {
  createInstagramInsightsClient,
  instagramAdditiveMetrics,
  instagramUniqueMetrics,
  type InstagramAccountMetric,
} from './instagramInsights';

const reportingTimeZone = 'America/Los_Angeles';
const daySeconds = 86_400;
const maxWindowSeconds = 30 * daySeconds;
type SummaryMetric = InstagramAccountMetric | 'follows' | 'unfollows';
type WindowMetrics = Partial<Record<SummaryMetric, number | null>>;
type InsightsClient = Pick<
  ReturnType<typeof createInstagramInsightsClient>,
  'readAccount' | 'readAccountMetrics' | 'readFollowerChanges'
>;

function windowsForReport(now: Date) {
  const today = formatDateInputValue(now, reportingTimeZone);
  const todayAsUtc = Date.parse(`${today}T00:00:00Z`);
  const day = (daysAgo: number) => new Date(todayAsUtc - daysAgo * daySeconds * 1_000).toISOString().slice(0, 10);
  const midnight = (daysAgo: number) => zonedDateTimeToUtc(day(daysAgo), 0, reportingTimeZone).getTime() / 1_000;
  const window = (older: number, newer: number) => ({ since: midnight(older), until: midnight(newer) - 1 });
  const bounded = (older: number, newer: number) => {
    const range = window(older, newer);
    return range.until - range.since < maxWindowSeconds
      ? [range]
      : [window(older, newer + 1), window(newer + 1, newer)];
  };

  const week = bounded(7, 0);
  const month = bounded(30, 0);
  const earlier = [...bounded(60, 30), ...bounded(90, 60)];
  const end = day(1);
  return { day, end, week, month, earlier, window };
}

export async function readInstagramAccountSummary(client: InsightsClient, accountId: string, now = new Date()) {
  const { day, end, week, month, earlier } = windowsForReport(now);

  async function observe(range: { since: number; until: number }, includeUnique: boolean): Promise<WindowMetrics> {
    const [performance, followers] = await Promise.allSettled([
      client.readAccountMetrics(accountId, range, includeUnique),
      client.readFollowerChanges(accountId, range),
    ]);
    return {
      ...(performance.status === 'fulfilled' ? performance.value : {}),
      ...(followers.status === 'fulfilled' ? followers.value : {}),
    };
  }

  const [account, weekData, monthData, earlierData] = await Promise.all([
    client.readAccount(accountId).catch(() => null),
    Promise.all(week.map(range => observe(range, week.length === 1))),
    Promise.all(month.map(range => observe(range, month.length === 1))),
    Promise.all(earlier.map(range => observe(range, false))),
  ]);

  function summarize(days: number, windows: WindowMetrics[]) {
    const total = (metric: SummaryMetric) => {
      const values = windows.map(value => value[metric] ?? null);
      if (values.some(value => value === null)) return null;
      return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    };
    const follows = total('follows');
    const unfollows = total('unfollows');
    return {
      days,
      start: day(days),
      end,
      follows,
      unfollows,
      netFollowers: follows === null || unfollows === null ? null : follows - unfollows,
      metrics: {
        ...Object.fromEntries(instagramAdditiveMetrics.map(metric => [metric, total(metric)])),
        ...Object.fromEntries(instagramUniqueMetrics.map(metric => [
          metric,
          windows.length === 1 ? windows[0][metric] ?? null : null,
        ])),
      } as Record<InstagramAccountMetric, number | null>,
      hasUniqueWindow: windows.length === 1,
    };
  }

  return {
    currentFollowers: account?.id === accountId ? account.followers_count ?? null : null,
    periods: [summarize(7, weekData), summarize(30, monthData), summarize(90, [...monthData, ...earlierData])],
  };
}

export type InstagramAccountSummary = Awaited<ReturnType<typeof readInstagramAccountSummary>>;


export const instagramReportingPeriods = [7, 30, 90] as const;
export type InstagramReportingPeriod = typeof instagramReportingPeriods[number];
export type InstagramActivityPoint = {
  start: string;
  end: string;
  days: number;
  views: number | null;
  interactions: number | null;
};

export async function readInstagramActivity(
  client: Pick<ReturnType<typeof createInstagramInsightsClient>, 'readAccountActivity'>,
  accountId: string,
  period: InstagramReportingPeriod,
  now = new Date(),
): Promise<InstagramActivityPoint[]> {
  const { day, window } = windowsForReport(now);
  const interval = period === 7 ? 1 : period === 30 ? 7 : 14;
  const count = Math.ceil(period / interval);

  return Promise.all(Array.from({ length: count }, async (_, index) => {
    const newer = (count - index - 1) * interval;
    const older = Math.min(period, newer + interval);
    const activity = await client.readAccountActivity(accountId, window(older, newer)).catch(() => ({
      views: null, interactions: null,
    }));
    return { start: day(older), end: day(newer + 1), days: older - newer, ...activity };
  }));
}
