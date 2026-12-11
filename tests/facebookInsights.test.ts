import assert from 'node:assert/strict';
import test from 'node:test';
import { createFacebookInsightsClient, facebookPostLink, readFacebookPageConfiguration } from '../lib/facebookInsights';
import { readFacebookPageReport } from '../lib/facebookReporting';

const page = { id: '127', label: 'Echo Spirits', accessToken: 'fixture-page-credential' };

test('Facebook Page credentials stay in the authorization header and the token identity must match the approved Page', async () => {
  const calls: URL[] = [];
  const client = createFacebookInsightsClient({ page, fetchResponse: async (input, init) => {
    const url = new URL(String(input));
    calls.push(url);
    assert.equal(url.origin, 'https://graph.facebook.com');
    assert.equal(url.searchParams.has('access_token'), false);
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${page.accessToken}`);
    assert.equal(init?.redirect, 'error');
    return Response.json({ id: '999', name: 'Different Page' });
  } });
  await assert.rejects(client.readPage, /does not match/);
  assert.equal(calls[0].pathname, '/v27.0/me');
  assert.equal(readFacebookPageConfiguration(JSON.stringify([page, page])).state, 'invalid');
  assert.equal(readFacebookPageConfiguration(JSON.stringify([page])).state, 'configured');
  assert.equal(facebookPostLink('https://facebook.com.evil.test/127'), null);
  assert.equal(facebookPostLink('https://www.facebook.com/127/posts/456'), 'https://www.facebook.com/127/posts/456');
});

test('recent Facebook post reads use published content and preserve unavailable counts alongside true zeros', async () => {
  const client = createFacebookInsightsClient({ page, fetchResponse: async input => {
    const url = new URL(String(input));
    switch (url.pathname) {
      case '/v27.0/127/published_posts':
        return Response.json({ data: [{ id: '127_42', created_time: '2026-12-10T17:01:20+0000', message: 'A post' }] });
      case '/v27.0/127_42/insights':
        return Response.json({ data: [{ name: 'post_media_view', values: [{ value: 18 }] }] });
      case '/v27.0/127_42':
        return Response.json({ id: '127_42', reactions: { summary: { total_count: 0 } } });
      default:
        throw Error('Unexpected test path');
    }
  } });
  const [post] = await client.readPosts();
  assert.deepEqual(await client.readPostMetrics(post.id), {
    'Content views': 18, 'Unique viewers': null, Reactions: 0, Comments: null, Shares: null,
  });
});

test('Facebook reporting separates missing days from zero and never counts overlapping chunks twice', async () => {
  const windows: number[] = [];
  const result = await readFacebookPageReport({
    readDailyMetric: async (metric, window) => {
      if (metric !== 'page_media_view') return [];
      windows.push(window.since);
      return [
        { endTime: '2026-12-09T08:00:00+0000', value: 8 },
        { endTime: '2026-12-10T08:00:00+0000', value: 0 },
        { endTime: '2026-12-11T08:00:00+0000', value: null },
      ];
    },
  }, 90, new Date('2026-12-11T18:00:00Z'));

  assert.equal(new Set(windows).size, 3);
  assert.equal(result.end, '2026-12-10');
  assert.deepEqual(result.views, { total: 8, daysReported: 2 });
  assert.deepEqual(result.reactions, { total: null, daysReported: 0 });
  assert.equal(result.points.at(-1)?.value, null);
});
