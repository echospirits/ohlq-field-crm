import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RetailPlacementView, type RetailPlacementRow } from '../app/agency-focus/RetailPlacementView';

const date = (day: string) => new Date(`${day}T00:00:00Z`);

const statewide = {
  bottles: 50, stockedDays: 1_000, bottlesPer30StockedDays: 1.5, stores: 30,
  from: date('2026-09-09'), through: date('2026-12-07'),
};

const row: RetailPlacementRow = {
  agency: { id: 'retail-1', agencyId: '40994', name: 'Minotti’s Rocky River Wine Shop', city: 'Rocky River' },
  itemCode: '2802B', itemName: 'Engineer Series Barrel-Proof Bourbon',
  trial: {
    kind: 'HISTORICAL', lastObservedStockDate: date('2026-11-23'), lastSaleDate: date('2025-12-04'),
    sellThrough: { bottles: 0, stockedDays: 70, bottlesPer30StockedDays: 0, stores: 1, from: date('2026-09-09'), through: date('2026-11-23') },
  },
  statewide,
  ohio: {
    status: 'AVAILABLE', from: '2026-11-08', through: '2026-12-07', observedDays: 29, windowDays: 30,
    comparisons: [{ itemCode: '6539B', itemName: 'Middle West Cask Strength Bourbon', retailBottles: 2, equivalentBottles: 2, price750: 54.99, sourceUrl: 'https://www.ohlq.com/liquor/ohio-produced' }],
  },
  actions: createElement('a', { href: '/visits/new?returnTo=%2Fagency-focus' }, 'Log Visit'),
};

const placementHref = '/agency-focus?state=PLACEMENT_OPPORTUNITY';
const render = (rows: RetailPlacementRow[], narrowed = false, inventoryAsOf?: Date) =>
  renderToStaticMarkup(createElement(RetailPlacementView, { rows, narrowed, inventoryAsOf, clearHref: placementHref }));

test('Placement leads with measured store sell-through and shows verified Ohio evidence with its source', () => {
  const html = render([row]);
  assert.match(html, /href="\/agencies\/retail-1#retail-market"/);
  assert.match(html, /Past placement at this store[\s\S]*<strong>0<\/strong> bottles per 30 in-stock days/);
  assert.match(html, /0 net retail bottles over 70 in-stock days/);
  assert.match(html, /Last observed in stock Nov 23, 2026/);
  assert.ok(html.indexOf('0 net retail bottles') < html.indexOf('Statewide SKU rate'));
  assert.match(html, /<summary>1 verified Ohio comparison<\/summary>/);
  assert.match(html, /29 of 30 report days/);
  assert.match(html, /href="https:\/\/www\.ohlq\.com\/liquor\/ohio-produced">Middle West Cask Strength Bourbon/);
  assert.match(html, /2 sold \(750 mL equivalents\) · \$54\.99 per 750 mL/);
  assert.match(html, /href="\/visits\/new\?returnTo=%2Fagency-focus">Log Visit/);
});

test('New placements lead with the statewide SKU rate and its scope', () => {
  const html = render([{ ...row, trial: { kind: 'NEW', lastObservedStockDate: null, lastSaleDate: null, sellThrough: null } }]);
  assert.match(html, /Statewide SKU rate[\s\S]*<strong>1\.5<\/strong> bottles per 30 in-stock days/);
  assert.match(html, /50 net retail bottles over 1,000 in-stock days across 30 Ohio stores/);
  assert.match(html, /No prior placement in available records/);
});

test('Placement distinguishes uncertain history and unavailable evidence', () => {
  const html = render([{ ...row, trial: undefined, statewide: undefined, ohio: undefined }]);
  assert.match(html, /Placement history uncertain/);
  assert.match(html, /Observed in-stock sell-through unavailable/);
  assert.match(html, /Comparable Ohio sales unavailable/);
  assert.doesNotMatch(html, /0 bottles|New placement/);

  const available = row.ohio!;
  const verifiedComparisons = render([{ ...row, ohio: { ...available, status: 'NO_VERIFIED_SALES', comparisons: [] } }]);
  assert.match(verifiedComparisons, /No sales found for the verified Ohio comparisons/);
  assert.match(verifiedComparisons, /29 of 30 report days/);
});

test('Placement empty views give a next step for the relevant scope', () => {
  assert.match(render([], true, date('2026-12-08')), /No matching placements[\s\S]*href="\/agency-focus\?state=PLACEMENT_OPPORTUNITY">Clear placement filters/);
  assert.match(render([], false, date('2026-12-08')), /No placement candidates[\s\S]*Browse retail accounts/);
  assert.match(render([]), /Placement evidence unavailable/);
  assert.match(render([], true), /Placement evidence unavailable/);
});
