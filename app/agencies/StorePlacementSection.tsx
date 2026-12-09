import { AGENCY_FOCUS_PAGE_SIZE } from '../../lib/agencyFocusView';
import { loadRetailPlacementCandidates } from '../../lib/retailPlacementCandidates';
import { loadRetailPlacementEvidence } from '../../lib/retailPlacementEvidence';
import { AgencyPlacementProducts } from './AgencyStoreIntelligence';

export async function StorePlacementSection({ organizationId, agencyId, supported }: {
  organizationId: string;
  agencyId: string;
  supported: boolean;
}) {
  if (!supported) return <AgencyPlacementProducts agencyId={agencyId} rows={[]} inventoryAsOf={null} hasMore={false} supported={false} />;

  const { inventoryAsOf, candidates } = await loadRetailPlacementCandidates({ organizationId, agencyId, search: '', page: 1 });
  const rows = inventoryAsOf && candidates.length
    ? await loadRetailPlacementEvidence({ organizationId, asOfDate: inventoryAsOf, pairs: candidates.slice(0, AGENCY_FOCUS_PAGE_SIZE) })
    : [];
  return <AgencyPlacementProducts agencyId={agencyId} rows={rows} inventoryAsOf={inventoryAsOf} hasMore={candidates.length > AGENCY_FOCUS_PAGE_SIZE} />;
}
