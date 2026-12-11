import { z } from 'zod';

const pageId = z.string().regex(/^\d+$/);
const postId = z.string().regex(/^\d+(?:_\d+)?$/);
const count = z.number().int().nonnegative().safe();
const pageCredential = z.object({
  id: pageId,
  label: z.string().trim().min(1).max(100),
  accessToken: z.string().trim().min(1).regex(/^\S+$/),
});
const pageCredentials = z.array(pageCredential).min(1).max(3)
  .refine(pages => new Set(pages.map(page => page.id)).size === pages.length);

const pageSchema = z.object({ id: pageId, name: z.string(), followers_count: count.nullish() });
const postSchema = z.object({
  id: postId,
  created_time: z.string().refine(value => Number.isFinite(Date.parse(value))),
  message: z.string().nullish(),
  permalink_url: z.string().nullish(),
});
const insightSchema = z.object({
  data: z.array(z.object({
    name: z.string(),
    values: z.array(z.object({ value: z.unknown(), end_time: z.string().optional() })).optional(),
  })),
});
const summaryCount = z.object({ summary: z.object({ total_count: count.nullish() }).nullish() }).nullish();
const feedbackSchema = z.object({
  id: postId,
  reactions: summaryCount,
  comments: summaryCount,
  shares: z.object({ count: count.nullish() }).nullish(),
});

export type FacebookPageCredential = z.infer<typeof pageCredential>;
export type FacebookPost = z.infer<typeof postSchema>;

export function readFacebookPageConfiguration(value: string | undefined) {
  if (!value?.trim()) return { state: 'unconfigured' } as const;
  try {
    const result = pageCredentials.safeParse(JSON.parse(value));
    if (result.success) return { state: 'configured', pages: result.data } as const;
  } catch {
    // The configuration is secret and must never appear in diagnostics.
  }
  return { state: 'invalid' } as const;
}

export class FacebookInsightsError extends Error {
  constructor(readonly status: number, readonly code?: number) {
    super(`Facebook Insights request failed (HTTP ${status}${code === undefined ? '' : `, Meta code ${code}`}).`);
  }
}

export function facebookPostLink(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && ['www.facebook.com', 'facebook.com', 'm.facebook.com'].includes(url.host)
      && !url.username && !url.password) return url.href;
  } catch {
    return null;
  }
  return null;
}

const apiError = z.object({ error: z.object({ code: z.number().int().optional() }) });
const reactionCounts = z.record(z.string(), count);
type ViewWindow = { since: number; until: number };
export const facebookDailyMetrics = ['page_media_view', 'page_actions_post_reactions_total'] as const;
export type FacebookDailyMetric = typeof facebookDailyMetrics[number];

export function createFacebookInsightsClient({ page, version = 'v27.0', fetchResponse = fetch }: {
  page: FacebookPageCredential;
  version?: string;
  fetchResponse?: typeof fetch;
}) {
  if (!pageCredentials.safeParse([page]).success || !/^v[1-9]\d*\.0$/.test(version)) {
    throw new Error('Facebook Insights requires a valid Page credential and a Graph API version.');
  }

  async function get<T>(path: string, params: Record<string, string>, schema: z.ZodType<T>) {
    const url = new URL(`/${version}/${path}`, 'https://graph.facebook.com');
    url.search = new URLSearchParams(params).toString();
    let response: Response;
    try {
      response = await fetchResponse(url, {
        headers: { Authorization: `Bearer ${page.accessToken}` },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error('Facebook Insights could not be reached.');
    }
    const body: unknown = await response.json().catch(() => null);
    const failure = apiError.safeParse(body);
    if (!response.ok || failure.success) {
      throw new FacebookInsightsError(response.status, failure.success ? failure.data.error.code : undefined);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new Error('Facebook returned an unexpected Insights response.');
    return parsed.data;
  }

  async function readPage() {
    const result = await get('me', { fields: 'id,name,followers_count' }, pageSchema);
    if (result.id !== page.id) throw new Error('The Facebook Page token does not match the configured Page.');
    return result;
  }

  async function readDailyMetric(metric: FacebookDailyMetric, window: ViewWindow) {
    const { data } = await get(`${page.id}/insights`, {
      metric,
      period: 'day',
      since: String(window.since),
      until: String(window.until),
    }, insightSchema);
    return (data.find(item => item.name === metric)?.values ?? []).map(point => {
      const simple = count.safeParse(point.value);
      const reactions = metric === 'page_actions_post_reactions_total' ? reactionCounts.safeParse(point.value) : null;
      return {
        endTime: point.end_time,
        value: simple.success ? simple.data : reactions?.success
          ? Object.values(reactions.data).reduce((sum, value) => sum + value, 0) : null,
      };
    });
  }

  async function readPosts() {
    const result = await get(`${page.id}/published_posts`, {
      fields: 'id,message,created_time,permalink_url',
      limit: '25',
    }, z.object({ data: z.array(postSchema) }));
    return result.data.sort((left, right) => Date.parse(right.created_time) - Date.parse(left.created_time));
  }

  async function readPostMetrics(id: string) {
    const post = postId.parse(id);
    const [insights, feedback] = await Promise.allSettled([
      get(`${post}/insights`, { metric: 'post_media_view,post_total_media_view_unique', period: 'lifetime' }, insightSchema),
      get(post, { fields: 'id,reactions.limit(0).summary(true),comments.limit(0).summary(true),shares' }, feedbackSchema),
    ]);
    const insight = (metric: string) => {
      const value = insights.status === 'fulfilled' ? insights.value.data.find(item => item.name === metric)?.values?.[0]?.value : null;
      const result = count.safeParse(value);
      return result.success ? result.data : null;
    };
    const counts = feedback.status === 'fulfilled' && feedback.value.id === post ? feedback.value : null;
    return {
      'Content views': insight('post_media_view'),
      'Unique viewers': insight('post_total_media_view_unique'),
      Reactions: counts?.reactions?.summary?.total_count ?? null,
      Comments: counts?.comments?.summary?.total_count ?? null,
      Shares: counts?.shares?.count ?? null,
    };
  }

  return { readPage, readDailyMetric, readPosts, readPostMetrics };
}
