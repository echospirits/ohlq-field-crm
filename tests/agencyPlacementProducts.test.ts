import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgencyPlacementProducts, AgencyRetailMarketIntelligence, type AgencyPlacementProduct } from '../app/agencies/AgencyStoreIntelligence';

const date = (day: string) => new Date(`${day}T00:00:00Z`);
const inventoryAsOf = date('2026-12-08');
const statewide = { bottles: 50, stockedDays: 1000, bottlesPer30StockedDays: 1.5, stores: 30, from: date('2026-09-09'), through: date('2026-12-07') };

const vodka: AgencyPlacementProduct = {
  itemCode: '3135B', itemName: 'Echo Spirits Vodka', statewide,
  trial: { kind: 'HISTORICAL', lastObservedStockDate: null, lastSaleDate: date('2025-01-15'), sellThrough: null },
  ohio: {
    status: 'AVAILABLE', from: '2026-11-08', through: '2026-12-07', observedDays: 30, windowDays: 30,
    comparisons: [{ itemCode: '2452B', itemName: 'Buckeye Vodka', retailBottles: 2, equivalentBottles: 2, price750: 19.99, sourceUrl: 'https://www.ohlq.com/liquor/vodka/unflavored/buckeye-vodka' }],
  },
};

const render = (rows: AgencyPlacementProduct[], options: { inventoryAsOf?: Date | null; hasMore?: boolean; supported?: boolean } = {}) =>
  renderToStaticMarkup(createElement(AgencyPlacementProducts, { agencyId: 'minottis', rows, inventoryAsOf, hasMore: false, ...options }));

test('store products show historical vodka evidence with inventory limitations and sourced Ohio comparisons', () => {
  const html = render([vodka]);
  assert.match(html, /Echo Spirits Vodka[\s\S]*Past placement at this store/);
  assert.match(html, /Observed in-stock sell-through unavailable[\s\S]*Last retail sale Jan 15, 2025[\s\S]*Statewide SKU rate/);
  assert.doesNotMatch(html, /95\/100|fit score|0 bottles per 30/i);
  assert.match(html, /30 of 30 report days/);
  assert.match(html, /href="https:\/\/www.ohlq.com\/liquor\/vodka\/unflavored\/buckeye-vodka">Buckeye Vodka/);
  assert.match(html, /\$19\.99 per 750 mL/);
  assert.match(html, /href="\/agency-focus\?agencyId=minottis&amp;state=PLACEMENT_OPPORTUNITY">Open Placement/);
});

test('store products distinguish measured zero from a statewide estimate or unknown history', () => {
  const actual = { ...statewide, bottles: 0, stockedDays: 12, bottlesPer30StockedDays: 0, stores: 1 };
  const repeat = render([{ ...vodka, trial: { ...vodka.trial!, sellThrough: actual } }]);
  assert.match(repeat, /0 net retail bottles over 12 in-stock days/);
  assert.ok(repeat.indexOf('0 net retail bottles') < repeat.indexOf('Statewide SKU rate'));

  const first = render([{ ...vodka, trial: { kind: 'NEW', lastObservedStockDate: null, lastSaleDate: null, sellThrough: null } }]);
  assert.match(first, /Statewide SKU rate[\s\S]*50 net retail bottles over 1,000 in-stock days across 30 Ohio stores/);
  assert.match(first, /No prior placement in available records/);

  const uncertain = render([{ itemCode: 'unknown', itemName: 'Evidence pending' }]);
  assert.match(uncertain, /Placement history uncertain/);
  assert.doesNotMatch(uncertain, /0 bottles|No prior placement/);
});

test('store products retain a scoped continuation and distinguish empty, unavailable, and unsupported accounts', () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({ itemCode: `SKU-${index + 1}`, itemName: `Product ${index + 1}` }));
  const html = render(rows, { hasMore: true });
  const more = html.indexOf('<summary>More products (1)</summary>');
  assert.ok(more > 0);
  assert.ok(html.indexOf('Product 5') < more);
  assert.ok(html.indexOf('Product 6') > more);
  assert.match(html, /Find more products for this store in Placement/);

  assert.match(render([]), /No eligible products to investigate for this store/);
  assert.match(render([], { inventoryAsOf: null }), /Placement evidence is unavailable until a retail inventory snapshot is available/);
  const outsideOhio = render([], { inventoryAsOf: null, supported: false });
  assert.match(outsideOhio, /Placement evidence is available for Ohio retail stores/);
  assert.doesNotMatch(outsideOhio, /Open Placement/);
});

test('the account market section retains its anchor and category content alongside the Placement slot', () => {
  const placement = createElement(AgencyPlacementProducts, { agencyId: 'minottis', rows: [vodka], inventoryAsOf, hasMore: false });
  const html = renderToStaticMarkup(createElement(AgencyRetailMarketIntelligence, { market: null, placement }));
  assert.match(html, /id="retail-market"[\s\S]*What sells here[\s\S]*Products to investigate/);
});
