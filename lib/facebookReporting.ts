import { formatDateInputValue, zonedDateTimeToUtc } from './dateTime';
import type { FacebookDailyMetric, createFacebookInsightsClient } from './facebookInsights';

export const facebookReportingPeriods = [7, 30, 90] as const;
export type FacebookReportingPeriod = typeof facebookReportingPeriods[number];
const timeZone = 'America/Los_Angeles';
const dayMs = 86_400_000;
const calendarDay = (value: string, shift: number) => new Date(Date.parse(`${value}T00:00:00Z`) + shift * dayMs).toISOString().slice(0, 10);

export async function readFacebookPageReport(
  client: Pick<ReturnType<typeof createFacebookInsightsClient>, 'readDailyMetric'>,
  period: FacebookReportingPeriod,
  now = new Date(),
) {
  const today = formatDateInputValue(now, timeZone);
  const days = Array.from({ length: period }, (_, index) => calendarDay(today, index - period));
  const chunks = Array.from({ length: Math.ceil(days.length / 30) }, (_, index) => days.slice(index * 30, (index + 1) * 30));
  const midnight = (date: string) => zonedDateTimeToUtc(date, 0, timeZone).getTime() / 1000;

  async function read(metric: FacebookDailyMetric) {
    const byDay = new Map<string, number>();
    await Promise.all(chunks.map(async chunk => {
      const first = chunk[0];
      const last = chunk[chunk.length - 1];
      // Page Insights values are labeled by the next midnight. Query both boundary days.
      const series = await client.readDailyMetric(metric, {
        since: midnight(first),
        until: midnight(calendarDay(last, 2)),
      }).catch(() => []);
      for (const point of series) {
        if (!point.endTime || point.value === null || !Number.isFinite(Date.parse(point.endTime))) continue;
        const date = calendarDay(formatDateInputValue(new Date(point.endTime), timeZone), -1);
        if (date >= first && date <= last) byDay.set(date, point.value);
      }
    }));
    const total = [...byDay.values()].reduce((sum, value) => sum + value, 0);
    return { byDay, daysReported: byDay.size, total: byDay.size ? total : null };
  }

  const [views, reactions] = await Promise.all([
    read('page_media_view'),
    read('page_actions_post_reactions_total'),
  ]);

  const chartInterval = period === 7 ? 1 : period === 30 ? 3 : 7;
  const points = Array.from({ length: Math.ceil(period / chartInterval) }, (_, index) => {
    const bucket = days.slice(index * chartInterval, (index + 1) * chartInterval);
    const values = bucket.map(date => views.byDay.get(date));
    return {
      start: bucket[0],
      end: bucket[bucket.length - 1],
      value: values.every(value => value !== undefined) ? values.reduce((sum, value) => sum + value, 0) : null,
    };
  });

  return {
    start: days[0],
    end: days[days.length - 1],
    views: { total: views.total, daysReported: views.daysReported },
    reactions: { total: reactions.total, daysReported: reactions.daysReported },
    points,
  };
}
