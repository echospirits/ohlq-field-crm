import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatDateOnly } from '../../lib/dateTime';
import type { RetailPlacementOhioEvidence } from '../../lib/retailPlacementOhio';
import type { RetailPlacementRate, RetailPlacementTrial } from '../../lib/retailPlacementSales';
import { TargetAccountMarker } from '../components/TargetAccountMarker';

export type RetailPlacementRow = {
  agency: { id: string; name: string; agencyId: string; city: string | null };
  itemCode: string;
  itemName: string;
  trial: RetailPlacementTrial | undefined;
  statewide: RetailPlacementRate | undefined;
  ohio: RetailPlacementOhioEvidence | undefined;
  targeted?: boolean;
  actions: ReactNode;
};

const count = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const smallRate = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 2 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const formatRate = (value: number) => (value !== 0 && Math.abs(value) < 0.01 ? smallRate : count).format(value);
const quantity = (value: number, noun: string) => `${count.format(value)} ${noun}${value === 1 ? '' : 's'}`;
const placementDate = (value: Date | string) => formatDateOnly(value, { month: 'short', day: 'numeric', year: 'numeric' });

function RateEvidence({ rate, statewide = false }: { rate: RetailPlacementRate; statewide?: boolean }) {
  return <>
    <div className="retail-placement-rate"><strong>{formatRate(rate.bottlesPer30StockedDays)}</strong> bottles per 30 in-stock days</div>
    <small>{quantity(rate.bottles, 'net retail bottle')} over {quantity(rate.stockedDays, 'in-stock day')}{statewide ? ` across ${quantity(rate.stores, 'Ohio store')}` : ''}</small>
    <small>{placementDate(rate.from)} to {placementDate(rate.through)}</small>
  </>;
}

function SellThrough({ trial, statewide }: Pick<RetailPlacementRow, 'trial' | 'statewide'>) {
  if (trial?.kind === 'NEW') {
    return <>
      <strong className="retail-placement-evidence-label">Statewide SKU rate</strong>
      {statewide ? <RateEvidence rate={statewide} statewide /> : <p className="retail-placement-status">Statewide sell-through unavailable.</p>}
      <small>No prior placement in available records</small>
    </>;
  }

  return <>
    <strong className="retail-placement-evidence-label">{trial?.kind === 'HISTORICAL' ? 'Past placement at this store' : 'Placement history uncertain'}</strong>
    {trial?.sellThrough ? <RateEvidence rate={trial.sellThrough} /> : <p className="retail-placement-status">Observed in-stock sell-through unavailable.</p>}
    {trial?.lastObservedStockDate ? <small>Last observed in stock {placementDate(trial.lastObservedStockDate)}</small> : null}
    {trial?.lastSaleDate ? <small>Last retail sale {placementDate(trial.lastSaleDate)}</small> : null}
    {statewide ? <small className="retail-placement-reference">Statewide SKU rate <strong>{formatRate(statewide.bottlesPer30StockedDays)}</strong> bottles per 30 in-stock days</small> : null}
  </>;
}

function OhioComparisons({ evidence }: { evidence: RetailPlacementOhioEvidence | undefined }) {
  if (!evidence || evidence.status === 'NO_COVERAGE') return <p className="retail-placement-status">Comparable Ohio sales unavailable.</p>;
  if (evidence.status === 'UNSUPPORTED_STYLE') return <p className="retail-placement-status">Verified Ohio comparisons are unavailable for this style.</p>;
  if (evidence.status === 'PRICE_UNAVAILABLE') return <p className="retail-placement-status">Ohio comparisons require a catalog price and bottle size.</p>;

  const period = evidence.from && evidence.through ? `${placementDate(evidence.from)} to ${placementDate(evidence.through)}` : null;
  const coverage = `${evidence.observedDays} of ${evidence.windowDays} report days`;
  if (evidence.status === 'NO_VERIFIED_SALES') {
    return <><p className="retail-placement-status">No sales found for the verified Ohio comparisons.</p><small>{coverage}{period ? ` · ${period}` : ''}</small></>;
  }

  return <details className="compact-details retail-placement-comparisons">
    <summary>{quantity(evidence.comparisons.length, 'verified Ohio comparison')}</summary>
    <small>{coverage}{period ? ` · ${period}` : ''}</small>
    <ul>{evidence.comparisons.map((product) => <li key={product.itemCode}>
      <a href={product.sourceUrl}>{product.itemName}</a>
      <small>{count.format(product.equivalentBottles)} sold (750 mL equivalents) · {money.format(product.price750)} per 750 mL</small>
    </li>)}</ul>
  </details>;
}

export function RetailPlacementView({ rows, narrowed, clearHref, inventoryAsOf }: {
  rows: RetailPlacementRow[];
  narrowed: boolean;
  clearHref: string;
  inventoryAsOf?: Date | string | null;
}) {
  if (!rows.length) {
    const canClear = Boolean(inventoryAsOf && narrowed);
    return <div className="empty-state retail-placement-empty">
      <div><h2>{!inventoryAsOf ? 'Placement evidence unavailable' : canClear ? 'No matching placements' : 'No placement candidates'}</h2>
        <p>{!inventoryAsOf ? 'Placement candidates require an available retail inventory snapshot.' : canClear
          ? 'Try another retail account, city, product, or item code.'
          : 'There are no eligible store and product combinations in the available data.'}</p></div>
      <Link className="btn secondary compact-btn empty-state-action" href={canClear ? clearHref : '/agencies'}>{canClear ? 'Clear placement filters' : 'Browse retail accounts'}</Link>
    </div>;
  }

  return <div className="table-scroll" role="region" aria-label="Retail placement comparison" tabIndex={0}>
    <table className="comparison-table intelligence-comparison-table retail-placement-table">
      <colgroup><col className="retail-placement-account-column" /><col className="retail-placement-rate-column" /><col className="retail-placement-ohio-column" /><col /></colgroup>
      <thead><tr><th scope="col">Account / product</th><th scope="col">Retail sell-through</th><th scope="col">Ohio craft comparisons</th><th scope="col">Actions</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={`${row.agency.id}:${row.itemCode}`}>
        <th scope="row" data-label="Account / product">
          <Link className="intelligence-record-name" href={`/agencies/${row.agency.id}#retail-market`}>{row.agency.name}</Link>
          {row.targeted ? <TargetAccountMarker /> : null}
          <small>{[row.agency.city, `Retail ${row.agency.agencyId}`].filter(Boolean).join(' · ')}</small>
          <strong className="intelligence-product-name">{row.itemName}</strong>
          <small>Item {row.itemCode}</small>
        </th>
        <td className="retail-placement-sell-through" data-label="Retail sell-through"><SellThrough trial={row.trial} statewide={row.statewide} /></td>
        <td className="retail-placement-ohio" data-label="Ohio craft comparisons"><OhioComparisons evidence={row.ohio} /></td>
        <td data-label="Actions"><div className="intelligence-row-actions">{row.actions}</div></td>
      </tr>)}</tbody>
    </table>
  </div>;
}
