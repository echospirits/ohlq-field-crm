# Agency Retail + Wholesale Intelligence V1

## Purpose

Agency Intelligence answers which Echo item needs attention at an Agency, what action to take, and which observed facts support that action. Retail opportunity and linked-wholesale influence remain separate dimensions and are synthesized only in the Agency summary.

## Persisted architecture

- `AgencyProductIntelligence` is the current Agency × Echo item read model. It stores inventory, 7/30-day retail sales, fit, peer metrics, opportunity/action state, explanations, rule versions, and the complete signal snapshot used for the recommendation.
- `AgencyIntelligenceSummary` is the fast Agency-level read model used by Agency pages and dashboard counts.
- `AgencyIntelligenceEvent` is an immutable meaningful-change and user-action history. Its deterministic daily event key makes repeated pipeline runs idempotent.
- `WorklistItem.agencyProductIntelligenceId` links an accepted recommendation to execution without automatically creating tasks for every recommendation.

The existing wholesale `SalesOpportunity`, `OpportunityAccountSignal`, event, score, and purchase-event architecture remains unchanged and is reused when calculating linked wholesale influence.

## V1 retail fit factors

The transparent rule-based model uses:

- 30-day retail sales and observed sales history
- current and previous placement
- peer carry rate and peer 30-day velocity
- D8 tasting eligibility
- linked wholesale influence as a small supporting signal
- penalties for verified slow sell-through and inactive listing statuses

Fit bands are High (65+), Medium (40–64), and Low (below 40). Rules and thresholds live in `lib/agencyIntelligenceConfig.ts`; each refreshed record stores the active rules and scoring versions.

## Inventory and action states

- Out of stock: zero on hand for 10 consecutive daily inventory reports and at least one current case in the store’s supplying warehouse → Restock.
- Restock: inventory below the reported minimum for 10 consecutive daily inventory reports, with bottles still on hand on the latest report and at least one current case in the store’s supplying warehouse.
- At Risk recommends **Investigate** at 30–59 verified in-stock reporting days without a sale.
- Dead Inventory recommends **Investigate** from 60 verified in-stock reporting days without a sale. Both require a current listing with no inactive status, at least three bottles on hand, and stock meeting the reported minimum. The refresh looks back up to 90 calendar days and counts positive stock only on dates with reconciled inventory and sales. The latest verified zero stock or observed positive retail or wholesale sale restarts the count. Missing or unreconciled dates add no time. Returns cannot cancel out observed positive sales when determining the restart date.
- Recently restocked recommends **Monitor** after a confirmed return to stock, with fewer than 45 calendar dates since that observation and fewer than 30 verified in-stock days. Retail Intelligence and the store's Intelligence tab show the verified days toward the 30-day threshold.
- High-fit products without a current or previous placement get **Seek placement**. Placement evidence can still show previously listed products.
- Thin stock history, inactive listings, and previous placements missing from the latest inventory get **Monitor**.
- Healthy: inventory is present without an exception → Maintain/Winning according to fit.
- Insufficient data: no current placement and inadequate fit evidence → Monitor.

## Peer grouping

V1 groups Agencies deterministically by inventory district, falling back to county and then statewide. The current Agency is removed from its peer denominator and averages. Persisted peer facts include Agency count, carry percent, average 30-day retail sales, and average inventory.

## Tasting recommendation

A tasting is recommended only when the Agency is D8 eligible, at least two bottles are on hand, fit is at least 55, 30-day retail sales are four bottles or fewer, and no Agency visit has been recorded in 90 days. Restocking and qualified slow sell-through take precedence over tasting.

## Wholesale influence

The summary reuses linked `WholesaleAccount`, `AccountSalesEvent`, and open `SalesOpportunity` data. It reports linked/active accounts, current Echo buyers, Echo bottles in 30 days, lapsed buyers, and open wholesale opportunities. High and Medium bands use centralized buyer, volume, and opportunity thresholds; they are not averaged into the retail fit score.

## Daily pipeline and safety

The intelligence refresh runs after annual retail sales, wholesale sales, Agency inventory, and the existing wholesale opportunity engine. It verifies that all three OHLQ imports completed successfully for their exact report dates before writing. Current records and summaries use unique-key upserts. Change events use deterministic keys and `createMany(skipDuplicates: true)`.

Meaningful events include first detection, stockout, restock, below-minimum, dead-inventory threshold, missing placement, inventory-state changes, and opportunity-state changes. Signal snapshots and scoring versions preserve the foundation for later outcome analysis.

## Performance

Retail Intelligence checks replenishment eligibility against persisted stock snapshots and accepted same-day warehouse observations. The 10-day window ends at the latest completed store report from today or yesterday. Missing or incomplete days break the streak. A recognized agency warehouse assignment takes precedence over the Ohio store-number mapping. Daily computation loads each source in bounded batch queries, builds maps for joins, aggregates deterministic peer groups in memory, and avoids per-page calculations. Indexes cover Agency/item, date, inventory state, opportunity state, tasting flag, status, priority, and scoring versions.

## Manual QA checklist

Verify representative Agencies for healthy inventory, productive stockout, missing high-fit placement, dead inventory, weak fit with inventory, D8 activation, each retail/wholesale band combination, meaningful linked wholesale buyers, and recent visit history. On mobile verify the snapshot, top actions, collapsible product cards, current inventory, wholesale summary, dashboard links, and Agency Focus actions without horizontal scrolling.

## V1 assumptions and next steps

- Available product-specific retail behavior and deterministic peers are stronger V1 evidence than broad demographic assumptions.
- Logged Agency visits are the conservative proxy for recent activation; a future explicit tasting event type can sharpen the tasting window.
- Current raw sales retention limits the observed history used by V1. Longer persisted product outcomes will improve fit evaluation over time.
- Future work can add category-wide sales, independent/chain classification, tasting before/after windows, external store context, and calibrated outcome-based model versions without replacing the persisted signal architecture.

## Shadow Agency Market Profile V1

The first predictive market-selection layer runs beside the operational engine and does not change the Agency Focus queue. After each successful daily sales import, it evaluates the retained 30-day retail window before raw-row pruning and persists:

- `AgencyMarketProfile`: the current non-tenant market basket for each Agency, including category mix, price coverage, normalized retail volume, Ohio-local affinity, observation coverage, and confidence.
- `AgencyProductMarketFit`: one shadow fit per active tenant product and Agency, classified as entry, expansion, or current placement. It stores category demand, comparable price-lane demand, Ohio-local evidence, product-specific peer-buyer evidence, an immutable initial snapshot, the current snapshot, confidence, and scoring version.

Tenant-product sales are excluded from the category, price-lane, local-affinity, and market-depth components. This prevents current success from becoming circular evidence that an unplaced Agency is a strong prospect. Existing placement changes only the recommendation type; it does not increase fit.

`AGENCY_MARKET_FIT_V1_SHADOW` remains shadow-only. It must accumulate complete forward outcomes and pass chronological, chain-aware validation before it can influence live recommendations. Missing report coverage produces lower confidence rather than a false zero. The next research layer can add verified ownership, chain/independent status, store format, demographics, and nearby-place context to the persisted snapshots without replacing the market-basket baseline.

## Placement evidence

The Placement tab browses eligible Echo products missing from the latest reconciled Ohio inventory snapshot. It uses stored market-fit pairs to find accounts and products. The unfiltered view includes pairs with usable market evidence or earlier placement evidence. Account and product search can also surface pairs with limited market evidence. The tab lists candidates by account and product, with Ohio craft volume shown as supporting context.

- **Past placement.** Show net Echo retail bottles per 30 observed in-stock days using up to 180 days of retained inventory. The denominator counts positive-stock observations on dates with verified sales coverage. Older sale activity can establish a trial even when inventory history cannot supply a rate. Wholesale activity can identify a past placement, while wholesale units are excluded from retail rates.
- **New placement.** Show the SKU’s statewide retail rate over up to 90 days ending on the most recent date with verified sales and inventory coverage. The rate pools bottles and observed in-stock days across Ohio stores carrying the same SKU. The label reflects the available store records. Unavailable exposure stays distinct from a measured zero.
- **Ohio craft comparisons.** Show recent retail sales of individually verified Ohio-produced items of the same style within 30% of the current catalog price per 750 mL. Product sources and the observed report window accompany the comparisons. The reviewed catalog is limited to supported styles. A lack of observed sales applies to those verified comparisons.

Existing account, Log Visit and Worklist actions carry the selected product and store. The existing operational Placement recommendation state and its history remain available in All actions. This view requires no new refresh job or schema migration.

On a retail account, **Intelligence → Products to investigate** uses the same scoped candidates, rates, and Ohio craft evidence. The panel lists products missing from the store’s confirmed assortment and links to the store’s full Placement list. **What sells here** continues to display the observed market basket. The daily market-fit refresh supplies account and product pairs to both views.

The separate Ohio [retail placement shadow forecast](engineering/retail-placement-shadow.md) uses verified sales and inventory to forecast sell-through for the exact Echo SKU. It freezes the forecast before placement and compares it with the first 60 verified in-stock days. An authorized reviewer can inspect the outcomes in a read-only report. The processor is off by default and its results are for evaluation only.
