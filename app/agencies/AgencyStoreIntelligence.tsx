import type { AgencyMarketProfile } from '@prisma/client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { agencyFocusHref } from '../../lib/agencyFocusView';
import { formatDateOnly } from '../../lib/dateTime';
import { contextSourceIsStale, readCategoryMix, type StoreContext } from '../../lib/agencyStoreContext';
import type { RetailPlacementOhioEvidence } from '../../lib/retailPlacementOhio';
import type { RetailPlacementRate, RetailPlacementTrial } from '../../lib/retailPlacementSales';
import { DataFreshnessBadge } from '../components/DataFreshnessBadge';
import { RetailPlacementOhioComparisons, RetailPlacementSellThrough } from '../components/RetailPlacementEvidence';
import { AgencyStoreContextForm } from './AgencyStoreContextForm';

const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 0 });
const money = (value: number | null) => value === null ? 'Unknown' : value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const percent = (value: number) => `${Math.round(value * 100)}%`;
const label = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
const confidence = (value: string) => value === 'INSUFFICIENT_DATA' ? 'Insufficient data' : `${label(value)} confidence`;

export type AgencyPlacementProduct = {
  itemCode: string;
  itemName: string;
  trial?: RetailPlacementTrial;
  statewide?: RetailPlacementRate;
  ohio?: RetailPlacementOhioEvidence;
};

const initialPlacementProducts = 5;

function PlacementProductList({ rows }: { rows: readonly AgencyPlacementProduct[] }) {
  return <ul className="store-placement-list" role="list">{rows.map((row) => <li key={row.itemCode}>
    <div className="store-placement-product">
      <strong>{row.itemName}</strong><small>Item {row.itemCode}</small>
    </div>
    <div className="store-placement-facts">
      <div className="retail-placement-sell-through"><RetailPlacementSellThrough trial={row.trial} statewide={row.statewide} /></div>
      <div className="retail-placement-ohio"><RetailPlacementOhioComparisons evidence={row.ohio} /></div>
    </div>
  </li>)}</ul>;
}

export function AgencyPlacementProducts({ agencyId, rows, inventoryAsOf, hasMore, supported = true }: {
  agencyId: string;
  rows: readonly AgencyPlacementProduct[];
  inventoryAsOf?: Date | string | null;
  hasMore: boolean;
  supported?: boolean;
}) {
  return <section className="store-placement-products" aria-label="Products to investigate">
    <div className="section-heading store-placement-heading">
      <h3>Products to investigate</h3>
      {supported ? <Link href={agencyFocusHref({ agencyId, state: 'PLACEMENT_OPPORTUNITY' })}>Open Placement</Link> : null}
    </div>
    {inventoryAsOf && supported ? <DataFreshnessBadge sourceDate={inventoryAsOf} datePrefix="Inventory through" /> : null}
    {supported && rows.length ? <>
      <PlacementProductList rows={rows.slice(0, initialPlacementProducts)} />
      {rows.length > initialPlacementProducts ? <details className="store-fit-more">
        <summary>More products ({rows.length - initialPlacementProducts})</summary>
        <PlacementProductList rows={rows.slice(initialPlacementProducts)} />
      </details> : null}
      {hasMore ? <p className="muted">Find more products for this store in Placement.</p> : null}
    </> : <p className="muted">{!supported ? 'Placement evidence is available for Ohio retail stores.' : inventoryAsOf
      ? 'No eligible products to investigate for this store.'
      : 'Placement evidence is unavailable until a retail inventory snapshot is available.'}</p>}
  </section>;
}

function Evidence({ source }: { source: StoreContext['store']['source'] }) {
  if (!source.name) return <small className="muted">Not yet confirmed.</small>;
  return <small className="store-evidence">Source: {source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.name}</a> : source.name} · Observed {formatDateOnly(source.observedOn)}{contextSourceIsStale(source.observedOn) ? ' · Review due (over 6 months old)' : ''}</small>;
}

export function AgencyStoreSummary({ context, market, d8Permit, county }: { context: StoreContext | null; market: AgencyMarketProfile | null; d8Permit: boolean; county: string | null }) {
  const category = readCategoryMix(market?.categoryMix).filter(([name]) => name !== 'UNKNOWN')[0]?.[0];
  return <section className="store-quick-context account-workspace-section" aria-label="Store at a glance">
    <dl>
      <div><dt>Store</dt><dd>{context?.store.format !== 'Unknown' && context?.store.format || 'Format unconfirmed'}</dd></div>
      <div><dt>Ownership</dt><dd>{context?.store.chainName || (context?.store.ownership !== 'Unknown' && context?.store.ownership) || 'Unconfirmed'}</dd></div>
      <div><dt>Area</dt><dd>{context?.area.neighborhood || (county ? /county$/i.test(county.trim()) ? county : `${county} County` : 'Unconfirmed')}</dd></div>
      <div><dt>Retail strength</dt><dd>{category ? label(category) : 'Not yet available'}</dd></div>
      <div><dt>Tasting permit</dt><dd>{d8Permit ? 'D8 on record' : 'No D8 on record'}</dd></div>
    </dl>
    <a href="#store-intelligence">{context ? 'Store details & evidence' : 'Add store context'}</a>
    {market ? <small className="muted">Retail through {formatDateOnly(market.asOfDate)} · {market.observedDayCount}/30 days observed</small> : null}
  </section>;
}

export function AgencyStoreIntelligence({ agencyId, context }: { agencyId: string; context: StoreContext | null }) {
  return <section id="store-intelligence" className="retail-intelligence-section" aria-labelledby="store-context-heading">
      <div className="store-intelligence-body">
        <h3 id="store-context-heading">Store & neighborhood</h3>
        {!context ? <p className="muted">Store and area context have not been recorded yet.</p> : <div className="store-context-sections">
          <section><h3>Store & buying decisions</h3><dl className="store-facts">
            <div><dt>Ownership</dt><dd>{context.store.ownership}{context.store.chainName ? ` · ${context.store.chainName}` : ''}</dd></div>
            <div><dt>Format</dt><dd>{context.store.format}</dd></div><div><dt>Buying decisions</dt><dd>{context.store.buying}</dd></div>
          </dl>{context.store.notes ? <p className="preserve-lines">{context.store.notes}</p> : null}<Evidence source={context.store.source} /></section>
          <section><h3>Neighborhood & nearby businesses</h3><dl className="store-facts"><div><dt>Setting</dt><dd>{context.area.setting}</dd></div><div><dt>Neighborhood</dt><dd>{context.area.neighborhood || 'Unconfirmed'}</dd></div><div><dt>Nearby mix</dt><dd>{context.area.nearby.join(' · ') || 'Not researched'}</dd></div></dl>{context.area.notes ? <p className="preserve-lines">{context.area.notes}</p> : null}<Evidence source={context.area.source} /></section>
          <section><h3>Area demographics</h3>{context.demographics.medianHouseholdIncome !== null || context.demographics.adultPopulation !== null ? <>
            <p>{context.demographics.geography} · {context.demographics.year}</p><dl className="store-facts"><div><dt>Median household income</dt><dd>{money(context.demographics.medianHouseholdIncome)}</dd></div><div><dt>Adults (18+)</dt><dd>{context.demographics.adultPopulation === null ? 'Unknown' : number(context.demographics.adultPopulation)}</dd></div></dl><small className="muted">Area statistics; not a measurement of this store’s customers.</small>
          </> : <p className="muted">No sourced area statistics yet.</p>}<Evidence source={context.demographics.source} /></section>
        </div>}
        <AgencyStoreContextForm agencyId={agencyId} context={context} />
      </div>
    </section>;
}

export function AgencyRetailMarketIntelligence({ market, placement }: { market: AgencyMarketProfile | null; placement: ReactNode }) {
  const categories = readCategoryMix(market?.categoryMix);
  const stale = market ? Date.now() - market.asOfDate.getTime() > 7 * 86_400_000 : false;
  return <section id="retail-market" className="retail-intelligence-section retail-market-grid" aria-label="Retail market and placement evidence">
      <div className="store-intelligence-body retail-market-evidence">
        {market ? <>
          <div className="section-heading"><h3>What sells here</h3><small>Through {formatDateOnly(market.asOfDate)}{stale ? ' · Data is over 7 days old' : ''}</small></div>
          <p className="muted">{market.observedDayCount} of 30 days observed · {confidence(market.confidence)}. Category, price, and Ohio-brand signals exclude your portfolio. Volumes are 750ml equivalents.</p>
          <dl className="store-market-metrics"><div><dt>Other-brand retail volume</dt><dd>{market.observedDayCount ? number(market.nonTenantRetailEqBottles) : 'Unavailable'}</dd></div><div><dt>Typical price / 750ml</dt><dd>{money(market.medianPrice750)}</dd></div><div><dt>Known Ohio-brand share</dt><dd>{market.nonTenantRetailEqBottles > 0 ? percent(market.localShare) : 'Unavailable'}</dd></div><div><dt>Price coverage</dt><dd>{market.nonTenantRetailEqBottles > 0 ? percent(market.priceCoverage) : 'Unavailable'}</dd></div></dl>
          {categories.length ? <ul className="store-category-list" aria-label="Category retail mix">{categories.map(([name, volume]) => <li key={name}><span>{label(name)}</span><meter aria-label={`${label(name)} share`} min={0} max={market.nonTenantRetailEqBottles || 1} value={volume} /><span>{number(volume)} · {percent(volume / (market.nonTenantRetailEqBottles || 1))}</span></li>)}</ul> : <p className="muted">No category evidence in the observed window.</p>}
        </> : <><h3>What sells here</h3><p className="muted">Retail market data is not available yet. It is prepared after a completed sales import.</p></>}
      </div>
      <div className="store-intelligence-body retail-product-fit">{placement}</div>
    </section>;
}
