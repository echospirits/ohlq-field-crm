export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { AgencyProductOpportunityState, OpportunityStatus } from '@prisma/client';
import Link from 'next/link';
import { Suspense } from 'react';
import { buildPageMetadata } from '../../lib/appBrand';
import { requireUser } from '../../lib/auth';
import { prisma } from '../../lib/prisma';
import { getUserDisplayName } from '../../lib/auth';
import { ContextualActions } from '../components/ContextualActions';
import { DataFreshnessBadge } from '../components/DataFreshnessBadge';
import { requireFeatureForUser } from '../../lib/organizations';
import { AgencyFocusSearch } from './AgencyFocusSearch';
import { formatDateOnly } from '../../lib/dateTime';
import {
  AGENCY_FOCUS_PAGE_SIZE,
  RECENTLY_RESTOCKED,
  agencyFocusHref,
  agencyFocusPageNumber,
  agencySalesRiskVersionWhere,
  recentlyRestockedProductWhere,
} from '../../lib/agencyFocusView';
import { agencyIntelligenceConfig } from '../../lib/agencyIntelligenceConfig';
import { getAgencyOpportunitySales90 } from '../../lib/agencyFocusSales';
import { getRetailReplenishmentAlerts, isRetailReplenishmentState, RETAIL_REPLENISHMENT_DAYS, retailReplenishmentWhere } from '../../lib/retailReplenishmentAlerts';
import { AgencyOpportunityInventoryCell } from '../components/AgencyOpportunityInventoryCell';
import { AGENCY_OPPORTUNITY_SALES_LABEL, AgencyOpportunitySalesCell } from '../components/AgencyOpportunitySalesCell';
import { TargetAccountMarker } from '../components/TargetAccountMarker';
import { AgencyOpportunitySecondaryActions } from './AgencyOpportunitySecondaryActions';
import { RetailPlacementSection } from './RetailPlacementSection';
import '../intelligence-browsing.css';

export const metadata = buildPageMetadata('Retail Intelligence');

const titleCase = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

type AgencyFocusState = AgencyProductOpportunityState | typeof RECENTLY_RESTOCKED;

const stateLabels: Record<AgencyFocusState, string> = {
  ACTIVATION_OPPORTUNITY: 'Tasting',
  AT_RISK: 'At risk',
  DEAD_INVENTORY: 'Dead inventory',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
  LOW_PRIORITY: 'Low priority',
  MAINTAIN: 'Maintain',
  PLACEMENT_OPPORTUNITY: 'Placement',
  RECENTLY_RESTOCKED: 'Recently restocked',
  RESTOCK: 'Restock',
  STOCKOUT: 'Out of stock',
  WINNING: 'Winning',
};

const actionableStates: AgencyProductOpportunityState[] = [
  AgencyProductOpportunityState.STOCKOUT,
  AgencyProductOpportunityState.RESTOCK,
  AgencyProductOpportunityState.PLACEMENT_OPPORTUNITY,
  AgencyProductOpportunityState.ACTIVATION_OPPORTUNITY,
  AgencyProductOpportunityState.AT_RISK,
  AgencyProductOpportunityState.DEAD_INVENTORY,
];

const filterGroups = [
  {
    id: 'inventory',
    label: 'Inventory',
    states: [RECENTLY_RESTOCKED, AgencyProductOpportunityState.STOCKOUT, AgencyProductOpportunityState.RESTOCK],
  },
  {
    id: 'sales',
    label: 'Lack of sales',
    states: [AgencyProductOpportunityState.AT_RISK, AgencyProductOpportunityState.DEAD_INVENTORY],
  },
  {
    id: 'opportunities',
    label: 'Store opportunities',
    states: [AgencyProductOpportunityState.PLACEMENT_OPPORTUNITY, AgencyProductOpportunityState.ACTIVATION_OPPORTUNITY],
  },
] as const;

const stringList = (value: unknown) => Array.isArray(value) ? value.map(String) : [];

type AgencyFocusQuery = { agencyId?: string; state?: string; q?: string; page?: string };

function AgencyFocusFilters({ query, state }: { query: AgencyFocusQuery; state?: AgencyFocusState }) {
  return <nav aria-label="Retail opportunity filters" className="retail-opportunity-filters">
    <Link aria-current={!state ? 'page' : undefined} href={agencyFocusHref({ ...query, state: undefined, page: 1 })}>All actions</Link>
    {filterGroups.map(({ id, label, states }) => {
      const labelId = `retail-filter-${id}`;
      return <div className="retail-filter-group" data-filter-group={id} role="group" aria-labelledby={labelId} key={id}>
        <span className="retail-filter-label" id={labelId}>{label}</span>
        <div className="retail-filter-links">
          {states.map((value) => <Link aria-current={state === value ? 'page' : undefined} href={agencyFocusHref({ ...query, state: value, page: 1 })} key={value}>{stateLabels[value]}</Link>)}
        </div>
      </div>;
    })}
  </nav>;
}

export default async function AgencyFocusPage({
  searchParams,
}: {
  searchParams?: Promise<AgencyFocusQuery>;
}) {
  const currentUser = await requireUser();
  const { organizationId } = await requireFeatureForUser(currentUser, 'AGENCY_INTELLIGENCE');
  const query = (await searchParams) ?? {};
  const search = query.q?.trim() ?? '';
  const page = agencyFocusPageNumber(query.page);
  const state = Object.values(AgencyProductOpportunityState).includes(query.state as AgencyProductOpportunityState)
    ? query.state as AgencyProductOpportunityState
    : undefined;
  const isRestockedView = query.state === RECENTLY_RESTOCKED;
  const selectedState = isRestockedView ? RECENTLY_RESTOCKED : state;
  if (state === AgencyProductOpportunityState.PLACEMENT_OPPORTUNITY) {
    return <div className="agency-focus-page">
      <header className="page-heading page-header agency-focus-header"><h1>Retail Intelligence</h1></header>
      <AgencyFocusFilters query={query} state={state} />
      <div className="agency-focus-toolbar">
        <AgencyFocusSearch value={search} />
        {query.agencyId ? <span className="agency-focus-scope">Single retail view <Link href={agencyFocusHref({ state, q: search })}>Show all retail accounts</Link></span> : null}
        {search ? <Link href={agencyFocusHref({ agencyId: query.agencyId, state })}>Clear search</Link> : null}
      </div>
      <Suspense key={agencyFocusHref(query)} fallback={<p role="status" aria-busy="true">Loading placement evidence…</p>}>
        <RetailPlacementSection organizationId={organizationId} currentUserId={currentUser.id} query={query} search={search} page={page} />
      </Suspense>
    </div>;
  }
  const isReplenishmentView = isRetailReplenishmentState(state);
  const replenishmentAlerts = !isRestockedView && (!state || isReplenishmentView)
    ? await getRetailReplenishmentAlerts(organizationId, { agencyId: query.agencyId })
    : undefined;
  const [opportunities, users] = await Promise.all([prisma.agencyProductIntelligence.findMany({
    where: {
      organizationId,
      ...(isRestockedView ? recentlyRestockedProductWhere : {
        status: { in: [OpportunityStatus.OPEN, OpportunityStatus.ACTIONED] },
        opportunityState: state ?? { in: actionableStates },
        AND: [
          agencySalesRiskVersionWhere,
          ...(replenishmentAlerts ? [retailReplenishmentWhere(replenishmentAlerts.keys())] : []),
        ],
      }),
      ...(query.agencyId ? { agencyId: query.agencyId } : {}),
      ...(search ? { OR: [
        { itemName: { contains: search, mode: 'insensitive' as const } },
        { itemCode: { contains: search, mode: 'insensitive' as const } },
        { agency: { name: { contains: search, mode: 'insensitive' as const } } },
        { agency: { city: { contains: search, mode: 'insensitive' as const } } },
        { agency: { agencyId: { contains: search, mode: 'insensitive' as const } } },
      ] } : {}),
    },
    include: {
      agency: { select: { id: true, agencyId: true, city: true, name: true } },
      worklistItems: {
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
        orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        take: 1,
        select: { id: true },
      },
    },
    orderBy: isRestockedView
      ? [{ itemName: 'asc' }, { id: 'asc' }]
      : [{ priorityScore: 'desc' }, { lastDetectedAt: 'desc' }, { id: 'asc' }],
    skip: (page - 1) * AGENCY_FOCUS_PAGE_SIZE,
    take: AGENCY_FOCUS_PAGE_SIZE + 1,
  }), isRestockedView ? [] : prisma.user.findMany({ where: { organizationId, isActive: true, role: { notIn: ['TASTER', 'PLATFORM_ADMIN'] } }, orderBy: [{ name: 'asc' }, { email: 'asc' }] })]);
  const actionUsers = users.map((user) => ({ id: user.id, name: getUserDisplayName(user) }));
  const visibleOpportunities = opportunities.slice(0, AGENCY_FOCUS_PAGE_SIZE);
  const [targetedAgencies, sales90ById] = await Promise.all([
    prisma.organizationAccountOverlay.findMany({ where: { organizationId, accountType: 'AGENCY', externalAccountId: { in: [...new Set(visibleOpportunities.map((item) => item.agency.id))] }, isTargeting: true }, select: { externalAccountId: true } }),
    getAgencyOpportunitySales90(organizationId, visibleOpportunities),
  ]);
  const targetedAgencyIds = new Set(targetedAgencies.map((item) => item.externalAccountId));
  const hasMore = opportunities.length > AGENCY_FOCUS_PAGE_SIZE;
  const hasFilters = Boolean(state || search || query.agencyId);
  const { atRiskInStockDaysWithoutSale, deadInventoryInStockDaysWithoutSale } = agencyIntelligenceConfig.inventory;
  const salesRiskDays = state === AgencyProductOpportunityState.AT_RISK
    ? `${atRiskInStockDaysWithoutSale}–${deadInventoryInStockDaysWithoutSale - 1}`
    : state === AgencyProductOpportunityState.DEAD_INVENTORY ? `${deadInventoryInStockDaysWithoutSale}+` : null;
  const salesRiskThreshold = salesRiskDays ? `${salesRiskDays} verified in-stock days without a sale` : null;
  let emptyMessage = 'No active recommendations are available yet. Check data freshness or browse your retail accounts.';
  if (salesRiskThreshold) {
    emptyMessage = `This view requires ${salesRiskThreshold}.`;
  } else if (isReplenishmentView && !search && !query.agencyId) {
    emptyMessage = `Alerts require ${RETAIL_REPLENISHMENT_DAYS} consecutive daily reports and a case in the supplying warehouse.`;
  } else if (hasFilters) {
    emptyMessage = 'Try another action type, clear your search, or show all retail accounts.';
  }
  const resultKind = isRestockedView ? 'product' : 'action';
  const resultCount = `${visibleOpportunities.length} ${resultKind}${visibleOpportunities.length === 1 ? '' : 's'}`;
  const returnTo = agencyFocusHref({ agencyId: query.agencyId, state: selectedState, q: search, page });
  const latestSourceDate = visibleOpportunities.reduce<Date | null>(
    (latest, item) => !latest || item.asOfDate > latest ? item.asOfDate : latest,
    null,
  );
  const pagination = page > 1 || hasMore ? <nav aria-label="Retail intelligence pages" className="intelligence-pagination">
    <span>Page {page} · {resultCount}</span>
    <div>
      {page > 1 ? <Link href={agencyFocusHref({ ...query, page: page - 1 })}>Previous page</Link> : null}
      {hasMore ? <Link href={agencyFocusHref({ ...query, page: page + 1 })}>Next page</Link> : null}
    </div>
  </nav> : null;

  return <div className="agency-focus-page">
    <header className="page-heading page-header agency-focus-header">
      <div><h1>Retail Intelligence</h1></div>
      <DataFreshnessBadge sourceDate={latestSourceDate} />
    </header>
    <AgencyFocusFilters query={query} state={selectedState} />
    <div className="agency-focus-toolbar">
      <AgencyFocusSearch value={search} />
      <p className="agency-focus-count">{page > 1 || hasMore ? `Page ${page} · ${resultCount}${hasMore ? ' · More on next page' : ''}` : `${resultCount} found`}{isRestockedView ? null : ' · Highest priority first'}{salesRiskThreshold && visibleOpportunities.length > 0 ? ` · ${salesRiskThreshold}` : null}</p>
      {query.agencyId ? <span className="agency-focus-scope">Single retail view <Link href={agencyFocusHref({ state: selectedState, q: search })}>Show all retail accounts</Link></span> : null}
      {selectedState || search ? <Link href={agencyFocusHref({ agencyId: query.agencyId })}>Clear filters</Link> : null}
    </div>
    {pagination}
    {visibleOpportunities.length ? <div className="table-scroll" role="region" aria-label={isRestockedView ? 'Recently restocked products' : 'Retail recommendations'} tabIndex={0}>
      <table className="comparison-table intelligence-comparison-table retail-intelligence-table">
        <thead><tr><th scope="col">Account / product</th><th scope="col">Next action</th><th scope="col" className="numeric">On hand / min</th><th scope="col" className="numeric">{AGENCY_OPPORTUNITY_SALES_LABEL}</th><th scope="col">Evidence</th>{isRestockedView ? null : <th scope="col">Actions</th>}</tr></thead>
        <tbody>{visibleOpportunities.map((item) => <tr key={item.id}>
          <th scope="row" data-label="Account / product">
            <Link className="intelligence-record-name" href={`/agencies/${item.agency.id}`}>{item.agency.name}</Link>
            {targetedAgencyIds.has(item.agency.id) ? <TargetAccountMarker /> : null}
            <small>{item.agency.city} · Retail {item.agency.agencyId}</small>
            <strong className="intelligence-product-name">{item.itemName}</strong><small>Item {item.itemCode} · Through {formatDateOnly(item.asOfDate)}</small>
          </th>
          <td data-label="Next action"><strong>{titleCase(item.recommendedAction)}</strong>{isRestockedView ? null : <><small>{stateLabels[item.opportunityState]}</small><span className={`priority priority-${item.priorityBand.toLowerCase()}`}>{titleCase(item.priorityBand)}</span></>}</td>
          <AgencyOpportunityInventoryCell opportunity={item} />
          <AgencyOpportunitySalesCell opportunity={item} sales90={sales90ById.get(item.id)} />
          <td data-label="Evidence">
            {replenishmentAlerts?.has(item.id) ? <p className="intelligence-key-reason agency-focus-key-reason">{RETAIL_REPLENISHMENT_DAYS}+ days {item.opportunityState === 'STOCKOUT' ? 'out of stock' : 'below minimum'} · {replenishmentAlerts.get(item.id)} has case inventory</p> : null}
            {!replenishmentAlerts?.has(item.id) && stringList(item.reasons)[0] ? <p className="intelligence-key-reason agency-focus-key-reason">{stringList(item.reasons)[0]}</p> : null}
            <small>Fit {item.fitScore} · {titleCase(item.fitBand)} · Peer carry {item.peerCarryPercent === null ? 'Unavailable' : `${Math.round(item.peerCarryPercent)}%`}</small>
            {stringList(item.reasons).length > 1 ? <details className="compact-details"><summary>Why this recommendation?</summary><ul aria-label="Recommendation evidence">{stringList(item.reasons).slice(1).map((reason) => <li key={reason}>{reason}</li>)}</ul></details> : null}
          </td>
          {isRestockedView ? null : <td data-label="Actions"><div className="intelligence-row-actions">
            <ContextualActions
              context={{ accountName: item.agency.name, agencyId: item.agency.id, agencyProductIntelligenceId: item.id, productItemCode: item.itemCode, productName: item.itemName, reason: stringList(item.reasons).join(' '), returnTo, sourceLabel: `${stateLabels[item.opportunityState]} - ${item.itemName}`, sourceType: item.opportunityState }}
              currentUserId={currentUser.id} existingFollowUpId={item.worklistItems[0]?.id} users={actionUsers}
            />
            <AgencyOpportunitySecondaryActions agencyId={item.agency.id} isTargeting={targetedAgencyIds.has(item.agency.id)} returnTo={returnTo} opportunityId={item.id} />
          </div></td>}
        </tr>)}</tbody>
      </table>
    </div> : isRestockedView ? <div className="empty-state"><h2>No matching recently restocked products</h2><Link href={agencyFocusHref({ agencyId: query.agencyId, q: search })}>Show all actions</Link></div>
      : <div className="empty-state"><h2>No matching retail actions</h2><p>{emptyMessage}</p><Link href={hasFilters ? '/agency-focus' : '/agencies'}>{hasFilters ? 'Show all actions' : 'Browse retail accounts'}</Link></div>}
    {pagination}
  </div>;
}
