import { formatDateOnly } from '../../lib/dateTime';
import type { RetailPlacementOhioEvidence } from '../../lib/retailPlacementOhio';
import type { RetailPlacementRate, RetailPlacementTrial } from '../../lib/retailPlacementSales';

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

export function RetailPlacementSellThrough({ trial, statewide }: { trial?: RetailPlacementTrial; statewide?: RetailPlacementRate }) {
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

export function RetailPlacementOhioComparisons({ evidence }: { evidence?: RetailPlacementOhioEvidence }) {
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
