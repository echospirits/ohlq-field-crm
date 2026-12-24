import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnalyticsNavigation } from '../app/analytics/AnalyticsNavigation';
import { AnalyticsTrendChart } from '../app/analytics/AnalyticsTrendChart';
import { getInsightsNavigationItems } from '../lib/analytics/reports';

test('the analytics report navigation exposes Social Media Analytics on every view when permitted', () => {
  for (const view of ['sales', 'accounts', 'activity']) {
    const query = new URLSearchParams({ view, market: 'OH', preset: '7' });
    const render = (social: boolean) => renderToStaticMarkup(createElement(AnalyticsNavigation, {
      query,
      pathname: '/analytics',
      items: getInsightsNavigationItems(['ANALYTICS'], { role: social ? 'ADMIN' : 'USER', organizationId: 'org_echo_spirits' }),
    }));
    const authorized = render(true);
    assert.match(authorized, /href="\/analytics\/instagram"/);
    assert.match(authorized, />Social Media Analytics</);
    assert.match(authorized, />Insights</);
    assert.doesNotMatch(authorized, />Analytics</);
    assert.match(authorized, /preset=7[^"]*market=OH/);
    assert.equal((authorized.match(/aria-current="page"/g) ?? []).length, 1);
    assert.doesNotMatch(render(false), /\/analytics\/instagram/);
  }
});

test('Insights hides its group when no reports are available', () => {
  assert.equal(renderToStaticMarkup(createElement(AnalyticsNavigation, { items: [], pathname: '/' })), '');
});

test('trend chart keeps sales corrections and unavailable periods distinct in its points and readout', () => {
  const periods = ['2026-12-01', '2026-12-02', '2026-12-03'].map(date => ({ start: date, end: date }));
  const html = renderToStaticMarkup(createElement(AnalyticsTrendChart, {
    title: 'Sales trend', description: 'Observed bottles', periods,
    series: [{ label: 'Bottles', values: [-4, null, 0] }],
  }));
  assert.match(html, /Dec 1, 2026\. Bottles: -4/);
  assert.match(html, /Dec 2, 2026\. Bottles: Unavailable/);
  assert.match(html, /Dec 3, 2026\. Bottles: 0/);
  assert.match(html, /class="dashboard-chart-zero"/);
  assert.equal((html.match(/class="dashboard-chart-line"/g) ?? []).length, 2);
});
