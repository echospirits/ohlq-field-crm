import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readInstagramAccountSummary, readInstagramActivity } from '../lib/instagramAccountSummary';
import { createInstagramInsightsClient, instagramPostKey } from '../lib/instagramInsights';

const carousel = {
  id: '12345678901234567890',
  permalink: 'https://www.instagram.com/p/EchoExample/',
  timestamp: '2026-12-09T21:00:00+0000',
  media_type: 'CAROUSEL_ALBUM',
  media_product_type: 'FEED',
};

test('matches a canonical Instagram post link without picking up tracking parameters', () => {
  assert.equal(instagramPostKey(carousel.permalink + '?igsh=example'), 'EchoExample');
  assert.equal(instagramPostKey('https://instagram.com.evil.example/p/EchoExample/'), null);
});

test('preserves missing metrics and accepts a real zero on a feed carousel', async () => {
  const client = createInstagramInsightsClient({
    accessToken: 'placeholder-token',
    version: 'v27.0',
    fetchResponse: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://graph.facebook.com');
      assert.equal(url.pathname, `/v27.0/${carousel.id}/insights`);
      assert.equal(url.searchParams.has('access_token'), false);
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer placeholder-token');
      const names = url.searchParams.get('metric');
      if (names === 'follows') return Response.json({ data: [] });
      if (names === 'profile_visits') return Response.json({ error: { code: 100 } }, { status: 400 });
      return Response.json({ data: [
        { name: 'reach', values: [{ value: 126 }] },
        { name: 'views', values: [{ value: 312 }] },
        { name: 'shares', total_value: { value: 0 } },
        { name: 'saved', values: [{ value: 4 }] },
      ] });
    },
  });
  assert.deepEqual(await client.readPostMetrics(carousel), {
    reach: 126, views: 312, likes: null, comments: null, shares: 0, saves: 4, profileVisits: null, follows: null,
  });
});

test('reports an authorization failure without echoing the provider payload or token', async () => {
  const client = createInstagramInsightsClient({
    accessToken: 'secret-token',
    version: 'v27.0',
    fetchResponse: async () => Response.json({ error: { code: 190, message: 'secret-token' } }, { status: 401 }),
  });
  await assert.rejects(client.readAccount('1234'), {
    message: 'Instagram API request failed (HTTP 401, Meta code 190).',
  });
});

test('rebuilds pagination against the authorized account and API host', async () => {
  const client = createInstagramInsightsClient({
    accessToken: 'placeholder-token',
    version: 'v27.0',
    fetchResponse: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://graph.facebook.com');
      assert.equal(url.pathname, '/v27.0/1234/media');
      assert.equal(init?.redirect, 'error');
      if (url.searchParams.get('after') === 'next-cursor') return Response.json({ data: [carousel] });
      return Response.json({
        data: [],
        paging: { next: 'https://example.com/?access_token=secret-token', cursors: { after: 'next-cursor' } },
      });
    },
  });
  const firstPage = await client.readPosts('1234');
  assert.equal(firstPage.after, 'next-cursor');
  assert.deepEqual(await client.readPosts('1234', firstPage.after), { posts: [carousel], after: undefined });
});

test('looks up Instagram assets explicitly on the Unified Login system user', async () => {
  const client = createInstagramInsightsClient({
    accessToken: 'placeholder-token',
    version: 'v27.0',
    fetchResponse: async input => {
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://graph.facebook.com');
      assert.equal(url.pathname, '/v27.0/me/assigned_instagram_accounts');
      assert.equal(url.searchParams.get('fields'), 'id,username');
      return Response.json({ data: [{ id: '1234', username: 'example' }] });
    },
  });
  assert.deepEqual(await client.readAssignedAccounts(), [{ id: '1234', username: 'example' }]);
});

test('sums additive windows and follower changes without summing unique audiences', async () => {
  const requests: URL[] = [];
  const client = createInstagramInsightsClient({
    accessToken: 'placeholder-token',
    version: 'v27.0',
    fetchResponse: async input => {
      const url = new URL(String(input));
      requests.push(url);
      if (url.pathname.endsWith('/1234')) return Response.json({
        id: '1234', username: 'example', followers_count: 800,
      });
      const metric = url.searchParams.get('metric');
      if (metric === 'follows_and_unfollows') {
        assert.equal(url.searchParams.get('breakdown'), 'follow_type');
        return Response.json({ data: [{
          name: metric,
          total_value: { breakdowns: [{
            dimension_keys: ['follow_type'],
            results: [
              { dimension_values: ['FOLLOWER'], value: 12 },
              { dimension_values: ['NON_FOLLOWER'], value: 4 },
            ],
          }] },
        }] });
      }
      return Response.json({ data: metric?.split(',').map(name => ({
        name, total_value: { value: name === 'reach' ? 100 : 250 },
      })) });
    },
  });
  const report = await readInstagramAccountSummary(client, '1234', new Date('2026-12-11T02:00:00Z'));
  assert.equal(report.currentFollowers, 800);
  assert.deepEqual(report.periods.map(period => [
    period.days, period.start, period.end, period.metrics.views, period.metrics.reach, period.netFollowers,
  ]), [
    [7, '2026-12-03', '2026-12-09', 250, 100, 8],
    [30, '2026-11-10', '2026-12-09', 250, 100, 8],
    [90, '2026-09-11', '2026-12-09', 1000, null, 32],
  ]);

  const windows = requests.filter(url => url.searchParams.get('metric')?.startsWith('views')).map(url => ({
    since: Number(url.searchParams.get('since')),
    until: Number(url.searchParams.get('until')),
  }));
  // The middle month crosses the fall clock change and needs two requests.
  assert.equal(windows.length, 5);
  assert.ok(windows.every(window => window.until - window.since < 30 * 86400));
  const quarter = windows.slice(1).sort((left, right) => left.since - right.since);
  assert.ok(quarter.slice(1).every((window, index) => window.since === quarter[index].until + 1));
});

test('does not mistake missing follower data for zero or show a partial long-range total', async () => {
  const client = createInstagramInsightsClient({
    accessToken: 'placeholder-token',
    version: 'v27.0',
    fetchResponse: async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/1234')) return Response.json({ id: '1234', username: 'example' });
      const metric = url.searchParams.get('metric');
      if (metric === 'follows_and_unfollows') {
        const since = Number(url.searchParams.get('since'));
        if (since < Date.parse('2026-11-01T00:00:00Z') / 1000) return Response.json({ data: [] });
        return Response.json({ data: [{
          name: metric,
          total_value: { value: 0 },
        }] });
      }
      return Response.json({ data: [{ name: 'views', total_value: { value: 12 } }] });
    },
  });
  const report = await readInstagramAccountSummary(client, '1234', new Date('2026-12-11T02:00:00Z'));
  assert.equal(report.currentFollowers, null);
  assert.equal(report.periods[0].netFollowers, 0);
  assert.equal(report.periods[2].netFollowers, null);
  assert.equal(report.periods[2].metrics.views, 48);
});

test('plots complete non-overlapping activity intervals and preserves unavailable values', async () => {
  const windows: Array<{ since: number; until: number }> = [];
  const client = createInstagramInsightsClient({
    accessToken: 'placeholder-token',
    version: 'v27.0',
    fetchResponse: async input => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get('metric'), 'views,total_interactions');
      windows.push({
        since: Number(url.searchParams.get('since')),
        until: Number(url.searchParams.get('until')),
      });
      if (windows.length === 2) return Response.json({ error: { code: 1 } }, { status: 500 });
      return Response.json({ data: [
        { name: 'views', total_value: { value: 100 } },
        { name: 'total_interactions', total_value: { value: 0 } },
      ] });
    },
  });
  const values = await readInstagramActivity(client, '1234', 90, new Date('2026-12-11T02:00:00Z'));
  assert.equal(values.length, 7);
  assert.equal(values.reduce((days, interval) => days + interval.days, 0), 90);
  assert.deepEqual(values[0], { start: '2026-09-11', end: '2026-09-16', days: 6, views: 100, interactions: 0 });
  assert.equal(values[1].views, null);
  assert.equal(values.at(-1)?.end, '2026-12-09');
  assert.ok(windows.slice(1).every((window, index) => window.since === windows[index].until + 1));
});
