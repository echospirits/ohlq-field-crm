import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgencyOpportunityInventoryCell } from '../app/components/AgencyOpportunityInventoryCell';
import { getAgencyOpportunitySales90 } from '../lib/agencyFocusSales';
import { RECENTLY_RESTOCKED, agencyFocusHref, agencyFocusPageNumber, recentlyRestockedProductWhere } from '../lib/agencyFocusView';
import { AGENCY_INTELLIGENCE_RULES_VERSION } from '../lib/agencyIntelligenceConfig';
import { formatDateOnly } from '../lib/dateTime';
import { getRetailReplenishmentAlerts, retailReplenishmentWhere } from '../lib/retailReplenishmentAlerts';
import { ECHO_VENDOR_ID, getOhlqWindowStartDate } from '../lib/ohlqSalesData';

test('source report dates do not shift backward in Eastern time', () => {
  assert.equal(formatDateOnly(new Date('2026-09-18T00:00:00Z')), '9/18/2026');
  assert.match(readFileSync('app/agency-focus/page.tsx', 'utf8'), /formatDateOnly\(item.asOfDate\)/);
});

test('agency action filter URLs retain account and search context with safe encoding', () => {
  const query = { agencyId: 'agency-1', q: 'Rum & rye', state: 'RESTOCK' };
  const filtered = new URL(agencyFocusHref(query), 'https://example.com');
  assert.equal(filtered.searchParams.get('agencyId'), 'agency-1');
  assert.equal(filtered.searchParams.get('q'), 'Rum & rye');
  assert.equal(filtered.searchParams.get('state'), 'RESTOCK');
  assert.equal(agencyFocusHref({ ...query, state: undefined }), '/agency-focus?agencyId=agency-1&q=Rum+%26+rye');
  assert.equal(agencyFocusHref({ q: ' ' }), '/agency-focus');
});

test('Retail Intelligence keeps All actions separate and groups the three filter families', () => {
  const source = readFileSync('app/agency-focus/page.tsx', 'utf8');
  const filters = source.slice(source.indexOf('const filterGroups'), source.indexOf('const stringList'));
  assert.match(filters, /label: 'Inventory',\s+states: \[RECENTLY_RESTOCKED, AgencyProductOpportunityState\.STOCKOUT, AgencyProductOpportunityState\.RESTOCK\]/);
  assert.match(filters, /label: 'Lack of sales',\s+states: \[AgencyProductOpportunityState\.AT_RISK, AgencyProductOpportunityState\.DEAD_INVENTORY\]/);
  assert.match(filters, /label: 'Store opportunities',\s+states: \[AgencyProductOpportunityState\.PLACEMENT_OPPORTUNITY, AgencyProductOpportunityState\.ACTIVATION_OPPORTUNITY\]/);
  assert.match(source, />All actions<\/Link>\s+\{filterGroups\.map/);
  assert.match(source, /role="group" aria-labelledby=\{labelId\}/);
  assert.match(source, /aria-current=\{state === value \? 'page' : undefined\} href=\{agencyFocusHref\(\{ \.\.\.query, state: value, page: 1 \}\)\}/);
  assert.match(source, /AND: \[\s+agencySalesRiskVersionWhere,\s+\.\.\.\(replenishmentAlerts/);
  assert.match(source, /atRiskInStockDaysWithoutSale, deadInventoryInStockDaysWithoutSale \} = agencyIntelligenceConfig\.inventory/);
  assert.match(source, /emptyMessage = `This view requires \$\{salesRiskThreshold\}\.`/);
});

test('agency focus exposes comparison facts and the decisive reason while preserving action context', () => {
  const source = readFileSync('app/agency-focus/page.tsx', 'utf8');
  assert.match(source, /requireFeatureForUser\(currentUser, 'AGENCY_INTELLIGENCE'\)/);
  assert.match(source, /<table className="comparison-table intelligence-comparison-table retail-intelligence-table"/);
  for (const label of ['Account / product', 'Next action', 'On hand / min', 'Evidence', 'Actions']) {
    assert.ok(source.includes(`>${label}</th>`));
  }
  assert.match(source, /getAgencyOpportunitySales90\(organizationId, visibleOpportunities\),/);
  assert.match(source, /\{AGENCY_OPPORTUNITY_SALES_LABEL\}<\/th>/);
  assert.match(source, /<AgencyOpportunitySalesCell opportunity=\{item\} sales90=\{sales90ById.get\(item.id\)\} \/>/);
  assert.match(source, /<AgencyOpportunityInventoryCell opportunity=\{item\} \/>/);
  for (const value of ['item.fitScore', 'item.peerCarryPercent']) assert.ok(source.includes(value));
  assert.match(source, /aria-label="Recommendation evidence"/);
  assert.match(source, /Why this recommendation\?/);
  assert.match(source, /className="intelligence-key-reason agency-focus-key-reason"/);
  assert.doesNotMatch(source, /View evidence|opportunity-evidence/);
  assert.match(source, /reason: stringList\(item.reasons\).join\(' '\), returnTo,/);
  assert.match(source, /take: AGENCY_FOCUS_PAGE_SIZE \+ 1/);
  assert.match(source, /skip: \(page - 1\) \* AGENCY_FOCUS_PAGE_SIZE/);
  assert.match(source, /\{ id: 'asc' \}/);
  assert.match(source, /Next page/);
  assert.match(source, /Previous page/);
  assert.match(source, /AgencyFocusSearch value=\{search\}/);
  assert.match(readFileSync('app/agency-focus/AgencyFocusSearch.tsx', 'utf8'), /LiveFilterForm/);
  assert.match(source, /No matching retail actions/);
});

test('recent restock monitoring is searchable on its own and never renders recommendation actions', () => {
  const url = new URL(agencyFocusHref({ agencyId: 'agency-1', state: RECENTLY_RESTOCKED, q: '2802B', page: 2 }), 'https://example.com');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    agencyId: 'agency-1', state: 'RECENTLY_RESTOCKED', q: '2802B', page: '2',
  });
  assert.deepEqual(recentlyRestockedProductWhere, {
    rulesVersion: AGENCY_INTELLIGENCE_RULES_VERSION,
    status: 'RESOLVED',
    opportunityState: 'INSUFFICIENT_EVIDENCE',
    recommendedAction: 'MONITOR',
    signalSnapshot: { path: ['stockAvailability', 'status'], equals: 'RECENTLY_RESTOCKED' },
  });
  const retail = readFileSync('app/agency-focus/page.tsx', 'utf8');
  assert.match(retail, /isRestockedView \? recentlyRestockedProductWhere : \{/);
  assert.match(retail, /isRestockedView \? null : <td data-label="Actions">/);
  assert.match(retail, /No matching recently restocked products/);
  const store = readFileSync('app/agencies/AgencyIntelligencePanel.tsx', 'utf8');
  assert.match(store, /where: \{ agencyId, organizationId, \.\.\.recentlyRestockedProductWhere \}/);
  assert.match(store, /monitoringRestock \? <td \/> : <td data-label="Actions">/);
});

test('opportunity inventory displays coverage restrictions alongside on-hand stock', () => {
  const render = (coverageGroup: string | null, minimum: number | null) =>
    renderToStaticMarkup(createElement(AgencyOpportunityInventoryCell, {
      opportunity: { onHand: 6, minimum, coverageGroup },
    }));
  assert.match(render('Restricted', 0), /<strong>6<\/strong><small>Restricted<\/small>/);
  assert.match(render(' RESTRICTED ', null), /<small>Restricted<\/small>/);
  assert.match(render('MIN', 0), /<small>Min 0<\/small>/);
  assert.match(render('MIN', 3), /<small>Min 3<\/small>/);
  assert.match(render(null, null), /<small>Min Unavailable<\/small>/);
});

test('Retail Intelligence totals use the visible Echo agency and SKU windows, preserving signed quantities and missing history', async () => {
  const asOfDate = new Date('2026-11-20T00:00:00Z');
  const olderDate = new Date('2026-11-19T00:00:00Z');
  const recommendations = [
    { id: 'sold', agency: { agencyId: ' 01234 ' }, itemCode: 'A', asOfDate: new Date('2026-11-21T00:00:00Z') },
    { id: 'zero', agency: { agencyId: '06543' }, itemCode: 'A', asOfDate },
    { id: 'partial', agency: { agencyId: '05678' }, itemCode: 'A', asOfDate: olderDate },
    { id: 'unknown', agency: { agencyId: '07890' }, itemCode: 'A', asOfDate: olderDate },
    { id: 'outside-scope', agency: { agencyId: '01234' }, itemCode: 'B', asOfDate },
    { id: 'unknown-vendor', agency: { agencyId: '01234' }, itemCode: 'C', asOfDate },
  ];
  const db = {
    organization: { findUnique: async ({ where }: Prisma.OrganizationFindUniqueArgs) => {
      assert.deepEqual(where, { id: 'echo-test' });
      return { products: [{ externalItemCode: 'A' }, { externalItemCode: 'C' }], vendorIdentifiers: [] };
    } },
    ohlqReportImportStatus: { groupBy: async ({ where, having }: Prisma.OhlqReportImportStatusGroupByArgs) => {
      assert.equal(where?.status, 'COMPLETED');
      assert.deepEqual(where?.dataSource, { in: ['ANNUAL_SALES_SUMMARY', 'ANNUAL_SALES_SUMMARY_BY_WHOLESALE'] });
      assert.deepEqual(having, { dataSource: { _count: { equals: 2 } } });
      return [{ reportDate: asOfDate }, { reportDate: olderDate }];
    } },
    ohlqAnnualSalesRow: { groupBy: async ({ where, _sum }: Prisma.OhlqAnnualSalesRowGroupByArgs) => {
      assert.equal(where?.vendor, ECHO_VENDOR_ID);
      assert.deepEqual(_sum, { retailBottlesSold: true, wholesaleBottlesSold: true });
      assert.deepEqual(where?.OR, [
        { agencyId: '01234', brand: 'A', reportDate: { gte: new Date('2026-08-23T00:00:00Z'), lte: asOfDate } },
        { agencyId: '06543', brand: 'A', reportDate: { gte: new Date('2026-08-23T00:00:00Z'), lte: asOfDate } },
        { agencyId: '05678', brand: 'A', reportDate: { gte: new Date('2026-08-22T00:00:00Z'), lte: olderDate } },
        { agencyId: '07890', brand: 'A', reportDate: { gte: new Date('2026-08-22T00:00:00Z'), lte: olderDate } },
        { agencyId: '01234', brand: 'C', reportDate: { gte: new Date('2026-08-23T00:00:00Z'), lte: asOfDate } },
      ]);
      return [
        { agencyId: '01234', brand: 'A', _sum: { retailBottlesSold: 7, wholesaleBottlesSold: -2 } },
        { agencyId: '05678', brand: 'A', _sum: { retailBottlesSold: -3, wholesaleBottlesSold: 1 } },
      ];
    } },
    echoBottleSalesDayCoverage: { findMany: async () => Array.from({ length: 90 }, (_, index) => ({
      reportDate: getOhlqWindowStartDate(asOfDate, index + 1),
    })) },
    ohlqAgencyInventoryCurrent: { findMany: async ({ where }: Prisma.OhlqAgencyInventoryCurrentFindManyArgs) => {
      assert.equal(where?.organizationId, 'echo-test');
      assert.equal(where?.vendorId, ECHO_VENDOR_ID);
      return [{ agencyNumber: '06543', itemCode: 'A' }];
    } },
    $transaction: (reads: Promise<unknown>[], options: { isolationLevel: string }) => {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return Promise.all(reads);
    },
  } as unknown as PrismaClient;

  const totals = await getAgencyOpportunitySales90('echo-test', recommendations, db);
  assert.deepEqual(totals.get('sold'), { bottles: 5, complete: true, through: asOfDate });
  assert.deepEqual(totals.get('zero'), { bottles: 0, complete: true, through: asOfDate });
  assert.deepEqual(totals.get('partial'), { bottles: -2, complete: false, through: olderDate });
  assert.deepEqual(totals.get('unknown'), { bottles: null, complete: false, through: olderDate });
  assert.equal(totals.has('outside-scope'), false);
  assert.deepEqual(totals.get('unknown-vendor'), { bottles: null, complete: false, through: asOfDate });
});

test('pagination preserves filters, validates input, and search resets to the first page', () => {
  const next = new URL(agencyFocusHref({ agencyId: 'a1', q: '3135B', state: 'STOCKOUT', page: 2 }), 'https://example.com');
  assert.equal(next.searchParams.get('page'), '2');
  assert.equal(next.searchParams.get('q'), '3135B');
  assert.equal(next.searchParams.get('agencyId'), 'a1');
  assert.equal(next.searchParams.get('state'), 'STOCKOUT');
  for (const value of [undefined, '', 'no', '-1', '0', '1.5', 'Infinity']) assert.equal(agencyFocusPageNumber(value), 1);
  assert.equal(agencyFocusHref({ page: 1 }), '/agency-focus');
  assert.equal(agencyFocusPageNumber('2'), 2);
  assert.match(readFileSync('app/agency-focus/AgencyFocusSearch.tsx', 'utf8'), /name="page" type="hidden" value="1"/);
});

test('shared Intelligence navigation group appears on desktop and mobile without replacing primary tabs', () => {
  const source = readFileSync('app/components/AppNavigation.tsx', 'utf8');
  assert.equal((source.match(/<IntelligenceMenu /g) ?? []).length, 2, 'desktop and mobile share the authorized Intelligence destinations');
  assert.doesNotMatch(source, /<SidebarDisclosure label="Intelligence"/, 'frequent desktop intelligence links are visible without expansion');
  assert.match(source, /getIntelligenceNavigationItems\(enabledFeatures, isAdmin, isPlatformAdmin\)/);
  assert.match(source, /label: 'Intelligence', items/);
  assert.match(source, /event.currentTarget.open = false/);
  assert.match(source, /prefix: '\/agency-focus'.*label: 'Retail Intelligence'/);
});

test('retail replenishment alerts match the supplying warehouse and preserve explicit assignments', async () => {
  const db = {
    $queryRaw: async (query: Prisma.Sql) => {
      assert.ok(query.values.includes('org-a'));
      assert.ok(query.values.includes('agency-a'));
      assert.ok(query.values.includes('2026-11-02'));
      assert.ok(query.values.includes('2026-11-01'));
      assert.ok(query.values.includes(9));
      assert.ok(query.values.includes(10));
      assert.ok(query.values.some((value) => value instanceof Date && value.toISOString() === '2026-11-02T05:00:00.000Z'));
      return [
        { id: 'explicit', agencyNumber: '20001', assignedWarehouse: ' gpt ', stockedWarehouses: ['GPT'] },
        { id: 'wrong-warehouse', agencyNumber: '10001', assignedWarehouse: 'GRN', stockedWarehouses: ['GPT'] },
        { id: 'prefix', agencyNumber: '40001', assignedWarehouse: null, stockedWarehouses: ['GRN'] },
        { id: 'unknown', agencyNumber: '90001', assignedWarehouse: null, stockedWarehouses: ['GPT', 'GRN'] },
      ];
    },
  } as unknown as PrismaClient;

  const alerts = await getRetailReplenishmentAlerts('org-a', { agencyId: 'agency-a', db, now: new Date('2026-11-02T15:00:00Z') });
  assert.deepEqual([...alerts], [['explicit', 'GPT'], ['prefix', 'GRN']]);
  assert.deepEqual(retailReplenishmentWhere(alerts.keys()), {
    OR: [{ opportunityState: { notIn: ['RESTOCK', 'STOCKOUT'] } }, { id: { in: ['explicit', 'prefix'] } }],
  });
  assert.deepEqual(retailReplenishmentWhere([]).OR?.[1], { id: { in: [] } });
  assert.match(readFileSync('app/agency-focus/page.tsx', 'utf8'), /STOCKOUT: 'Out of stock'/);
});
