import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('agency intelligence uses one gated account tab and retains its supporting section order', () => {
  const page = readFileSync('app/agencies/[id]/page.tsx', 'utf8');
  assert.match(page, /hasAgencyIntelligence \|\| hasWholesaleOpportunities/);
  const panel = page.indexOf("id: 'intelligence', label: 'Intelligence'");
  assert.ok(panel > page.indexOf("id: 'overview'"));
  assert.ok(page.indexOf('<AgencyIntelligencePanel', panel) < page.indexOf('<AgencyRetailMarketIntelligence', panel));
  assert.ok(page.indexOf('<AgencyRetailMarketIntelligence', panel) < page.indexOf('<AgencyStoreIntelligence', panel));
  assert.doesNotMatch(page, /summary="Retail Intelligence"/);

  const placement = page.match(/<StorePlacementSection\b[^>]*\/>/);
  assert.ok(placement);
  assert.match(placement[0], /\bagencyId=\{agency\.id\}/);
  assert.match(placement[0], /\borganizationId=\{organizationId\}/);
  assert.match(placement[0], /\bsupported=\{organizationId === ECHO_ORGANIZATION_ID && agency\.state === 'OH'\}/);
  const placementIndex = placement.index ?? -1;
  assert.ok(page.lastIndexOf('{hasAgencyIntelligence ? <>', placementIndex) > panel);
  assert.match(page.slice(page.lastIndexOf('<Suspense', placementIndex), placementIndex), /Loading placement evidence/);
  assert.ok(placementIndex < page.indexOf('<AgencyStoreIntelligence', panel));
  assert.doesNotMatch(page, /getAgencyMarketFitsForDisplay/);
});

test('store and statewide Placement share evidence with the store scope preserved', () => {
  const store = readFileSync('app/agencies/AgencyStoreIntelligence.tsx', 'utf8');
  const storeLoader = readFileSync('app/agencies/StorePlacementSection.tsx', 'utf8');
  const placement = readFileSync('app/agency-focus/RetailPlacementView.tsx', 'utf8');
  const supportedGate = storeLoader.indexOf('if (!supported)');
  assert.ok(supportedGate >= 0 && supportedGate < storeLoader.indexOf('await loadRetailPlacementCandidates'));
  const candidates = storeLoader.match(/await loadRetailPlacementCandidates\(\{[^}]+\}/)?.[0];
  assert.ok(candidates);
  assert.match(candidates, /\bagencyId\b/);
  assert.match(candidates, /\borganizationId\b/);
  assert.match(store, /agencyFocusHref\(\{ agencyId, state: 'PLACEMENT_OPPORTUNITY' \}\)/);
  for (const view of [store, placement]) {
    assert.match(view, /<RetailPlacementSellThrough\b/);
    assert.match(view, /<RetailPlacementOhioComparisons\b/);
  }
});

test('intelligence children retain anchors without duplicate top-level disclosures or IDs', () => {
  const store = readFileSync('app/agencies/AgencyStoreIntelligence.tsx', 'utf8');
  const actions = readFileSync('app/agencies/AgencyIntelligencePanel.tsx', 'utf8');
  assert.match(store, /<section id="store-intelligence"/);
  assert.match(store, /<section id="retail-market"/);
  assert.doesNotMatch(store, /AnchoredDetails/);
  const market = store.slice(store.indexOf('export function AgencyRetailMarketIntelligence'));
  assert.match(market, /What sells here[\s\S]*\{placement\}/);
  assert.match(store, /Products to investigate/);
  assert.doesNotMatch(store, /AgencyProductMarketFit|fitScore|\/100|Peer buyers/);
  assert.doesNotMatch(actions, /id="intelligence"/);
  assert.match(actions, /getAgencyOpportunitySales90\(organizationId, visibleProducts\.map/);
  assert.match(actions, /<AgencyOpportunityInventoryCell opportunity=\{product\} \/>/);
  assert.match(actions, /<AgencyOpportunitySalesCell opportunity=\{product\} sales90=\{sales90ById.get\(product.id\)\} \/>/);
  const details = readFileSync('app/components/AnchoredDetails.tsx', 'utf8');
  assert.match(details, /ref\.current\?\.contains\(target\)/);
  assert.match(details, /containsAnchor\(link\.hash\)/);
});
