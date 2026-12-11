export const AGENCY_INTELLIGENCE_RULES_VERSION = 'AGENCY_RULES_V4';
export const AGENCY_INTELLIGENCE_SCORING_VERSION = 'AGENCY_RETAIL_FIT_V3';

export const agencyIntelligenceConfig = {
  inventory: {
    understockedDaysOfSupply: 14,
    atRiskInStockDaysWithoutSale: 30,
    deadInventoryInStockDaysWithoutSale: 60,
    salesRiskMinimumOnHand: 3,
    recentlyRestockedCalendarDays: 45,
  },
  fit: {
    highMinimum: 65,
    mediumMinimum: 40,
    strongSales30: 8,
    moderateSales30: 4,
    historicalSales: 12,
    strongPeerCarryPercent: 60,
    moderatePeerCarryPercent: 30,
    minimumPeerAgencies: 3,
  },
  tasting: {
    minimumFitScore: 55,
    minimumOnHand: 2,
    maximumSales30: 4,
    noRecentVisitDays: 90,
  },
  priority: {
    highMinimum: 70,
    mediumMinimum: 40,
  },
  wholesale: {
    highBuyerCount: 4,
    highBottles30: 24,
    highOpenOpportunityCount: 3,
    mediumBuyerCount: 1,
    mediumBottles30: 6,
    mediumOpenOpportunityCount: 1,
    lapseDays: 30,
  },
} as const;
