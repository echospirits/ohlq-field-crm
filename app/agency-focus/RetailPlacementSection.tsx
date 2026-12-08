import Link from 'next/link';
import { getUserDisplayName } from '../../lib/auth';
import { AGENCY_FOCUS_PAGE_SIZE, agencyFocusHref } from '../../lib/agencyFocusView';
import { prisma } from '../../lib/prisma';
import { loadRetailPlacementCandidates } from '../../lib/retailPlacementCandidates';
import { loadRetailPlacementOhio, retailPlacementOhioKey } from '../../lib/retailPlacementOhio';
import { loadRetailPlacementSales, retailPlacementPairKey } from '../../lib/retailPlacementSales';
import { ContextualActions } from '../components/ContextualActions';
import { DataFreshnessBadge } from '../components/DataFreshnessBadge';
import { AgencyOpportunitySecondaryActions } from './AgencyOpportunitySecondaryActions';
import { RetailPlacementView } from './RetailPlacementView';

export async function RetailPlacementSection({ organizationId, currentUserId, query, search, page }: {
  organizationId: string;
  currentUserId: string;
  query: { agencyId?: string; state?: string; q?: string };
  search: string;
  page: number;
}) {
  const { inventoryAsOf, candidates } = await loadRetailPlacementCandidates({ organizationId, agencyId: query.agencyId, search, page });
  const selected = candidates.slice(0, AGENCY_FOCUS_PAGE_SIZE);
  const hasMore = candidates.length > AGENCY_FOCUS_PAGE_SIZE;
  const narrowed = Boolean(query.agencyId || search || page > 1);
  const clearHref = agencyFocusHref({ state: query.state });
  const pagination = page > 1 || hasMore ? <nav aria-label="Placement pages" className="intelligence-pagination">
    <span>Page {page} · {selected.length} placements</span>
    <div>
      {page > 1 ? <Link href={agencyFocusHref({ ...query, page: page - 1 })}>Previous page</Link> : null}
      {hasMore ? <Link href={agencyFocusHref({ ...query, page: page + 1 })}>Next page</Link> : null}
    </div>
  </nav> : null;

  if (!inventoryAsOf || !selected.length) return <>
    <DataFreshnessBadge sourceDate={inventoryAsOf} datePrefix="Inventory through" />
    {pagination}
    <RetailPlacementView rows={[]} narrowed={narrowed} clearHref={clearHref} inventoryAsOf={inventoryAsOf} />
  </>;

  const evidenceInput = { organizationId, asOfDate: inventoryAsOf, pairs: selected };
  const agencyIds = [...new Set(selected.map((row) => row.agencyId))];
  const legacyIds = selected.flatMap((row) => row.legacyPlacementId ? [row.legacyPlacementId] : []);
  const [sales, ohio, users, activeTasks] = await Promise.all([
    loadRetailPlacementSales(evidenceInput),
    loadRetailPlacementOhio(evidenceInput),
    prisma.user.findMany({
      where: { organizationId, isActive: true, role: { notIn: ['TASTER', 'PLATFORM_ADMIN'] } },
      orderBy: [{ name: 'asc' }, { email: 'asc' }],
    }),
    prisma.worklistItem.findMany({
      where: {
        organizationId, status: { in: ['OPEN', 'IN_PROGRESS'] },
        OR: [
          { agencyProductIntelligenceId: { in: legacyIds } },
          { agencyId: { in: agencyIds }, source: 'MANUAL', detail: { contains: 'Product: ' } },
        ],
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, agencyId: true, agencyProductIntelligenceId: true, detail: true },
    }),
  ]);

  const actionUsers = users.map((user) => ({ id: user.id, name: getUserDisplayName(user) }));
  const returnTo = agencyFocusHref({ ...query, page });
  const rows = selected.map((item) => {
    const key = retailPlacementPairKey(item.agencyId, item.itemCode);
    const productLine = `Product: ${item.itemCode} - `;
    const task = activeTasks.find((entry) => (item.legacyPlacementId && entry.agencyProductIntelligenceId === item.legacyPlacementId)
      || (entry.agencyId === item.agencyId && entry.detail?.split('\n').some((line) => line.startsWith(productLine))));
    return {
      agency: { id: item.agencyId, agencyId: item.agencyNumber, name: item.agencyName, city: item.city },
      itemCode: item.itemCode,
      itemName: item.itemName,
      targeted: item.targeted,
      trial: sales.byPair.get(key),
      statewide: sales.byItem.get(item.itemCode),
      ohio: ohio.get(retailPlacementOhioKey(item.agencyId, item.itemCode)),
      actions: <>
        <ContextualActions
          context={{
            accountName: item.agencyName, agencyId: item.agencyId, agencyProductIntelligenceId: item.legacyPlacementId,
            productItemCode: item.itemCode, productName: item.itemName, returnTo,
            sourceLabel: `Placement for ${item.itemName}`, sourceType: 'PLACEMENT_OPPORTUNITY',
          }}
          currentUserId={currentUserId} users={actionUsers} existingFollowUpId={task?.id}
        />
        <AgencyOpportunitySecondaryActions agencyId={item.agencyId} isTargeting={item.targeted} returnTo={returnTo} opportunityId={item.legacyPlacementId} />
      </>,
    };
  });

  return <>
    <div className="agency-focus-toolbar">
      <DataFreshnessBadge sourceDate={inventoryAsOf} datePrefix="Inventory through" />
      {!pagination ? <p className="agency-focus-count">{rows.length} {rows.length === 1 ? 'placement' : 'placements'}</p> : null}
    </div>
    {pagination}
    <RetailPlacementView rows={rows} narrowed={narrowed} clearHref={clearHref} inventoryAsOf={inventoryAsOf} />
    {pagination}
  </>;
}
