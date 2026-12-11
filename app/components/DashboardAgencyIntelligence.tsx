import { AgencyProductOpportunityState, OpportunityStatus } from '@prisma/client';
import Link from 'next/link';
import { agencySalesRiskVersionWhere } from '../../lib/agencyFocusView';
import { agencyIntelligenceConfig } from '../../lib/agencyIntelligenceConfig';
import { prisma } from '../../lib/prisma';
import { getRetailReplenishmentAlerts, RETAIL_REPLENISHMENT_DAYS } from '../../lib/retailReplenishmentAlerts';

const tiles = [
  ['Out of stock', AgencyProductOpportunityState.STOCKOUT, `${RETAIL_REPLENISHMENT_DAYS}+ days out of stock with warehouse cases available`],
  ['Tasting opportunities', AgencyProductOpportunityState.ACTIVATION_OPPORTUNITY, 'D8 stores with inventory and activation potential'],
  ['Dead inventory', AgencyProductOpportunityState.DEAD_INVENTORY, `${agencyIntelligenceConfig.inventory.deadInventoryInStockDaysWithoutSale}+ verified in-stock days without a sale`],
] as const;

export async function DashboardAgencyIntelligence({ organizationId }: { organizationId: string }) {
  const [counts, agenciesNeedingAttention] = await Promise.all([
    Promise.all(tiles.map(async ([, state]) => {
      if (state === AgencyProductOpportunityState.STOCKOUT) {
        const alerts = await getRetailReplenishmentAlerts(organizationId);
        return prisma.agencyProductIntelligence.count({ where: { organizationId, opportunityState: state, id: { in: [...alerts.keys()] } } });
      }
      return prisma.agencyProductIntelligence.count({ where: { organizationId, status: OpportunityStatus.OPEN, opportunityState: state, ...agencySalesRiskVersionWhere } });
    })),
    prisma.agencyIntelligenceSummary.count({ where: { organizationId, OR: [
      { openProductOpportunityCount: { gt: 0 } },
      { openWholesaleOpportunityCount: { gt: 0 } },
      { lapsedWholesaleCount: { gt: 0 } },
    ] } }),
  ]);
  return <section className="dashboard-section">
    <div className="section-heading"><div><h2>Retail actions needing attention</h2></div><Link className="btn secondary compact-btn" href="/agency-focus">Open Retail Intelligence</Link></div>
    <div className="agency-dashboard-grid">
      {tiles.map(([label, state, detail], index) => <Link className="card agency-dashboard-tile" href={`/agency-focus?state=${state}`} key={state}><span>{label}</span><strong>{counts[index]}</strong><small>{detail}</small></Link>)}
      <Link className="card agency-dashboard-tile" href="/agency-focus?state=PLACEMENT_OPPORTUNITY"><span>Retail placement</span><strong>Explore</strong><small>Compare sell-through and Ohio craft evidence</small></Link>
      <Link className="card agency-dashboard-tile" href="/agency-focus"><span>Retail accounts needing attention</span><strong>{agenciesNeedingAttention}</strong><small>Retail or connected restaurant action is available</small></Link>
    </div>
  </section>;
}
