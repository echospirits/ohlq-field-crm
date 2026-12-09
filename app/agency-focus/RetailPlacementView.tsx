import Link from 'next/link';
import type { ReactNode } from 'react';
import type { RetailPlacementOhioEvidence } from '../../lib/retailPlacementOhio';
import type { RetailPlacementRate, RetailPlacementTrial } from '../../lib/retailPlacementSales';
import { RetailPlacementOhioComparisons, RetailPlacementSellThrough } from '../components/RetailPlacementEvidence';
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
        <td className="retail-placement-sell-through" data-label="Retail sell-through"><RetailPlacementSellThrough trial={row.trial} statewide={row.statewide} /></td>
        <td className="retail-placement-ohio" data-label="Ohio craft comparisons"><RetailPlacementOhioComparisons evidence={row.ohio} /></td>
        <td data-label="Actions"><div className="intelligence-row-actions">{row.actions}</div></td>
      </tr>)}</tbody>
    </table>
  </div>;
}
