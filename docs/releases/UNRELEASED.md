# Unreleased

## Toast hospitality reporting — proposed 0.17.0, December 21, 2026

An owner-authorized main-only candidate prepares automatic Toast acquisition for the original production Board KPIs dashboard. It adds venue/day and category aggregates, fixed-Echo reporting views, Monday-based weeks/current MTD, explicit coverage/reconciliation labels, atomic publication and a durable correction queue. Dashboard reads use stored aggregates. Existing bottle-sales retention and unrelated production/TST work remain outside this scope.

The 0.17.0 candidate is based on production **`d08845d729c3ec6c9ddd8aa185e35b6a3ae11d37` / 0.16.0**. A complete local suite passed all **1,729 tests**, along with strict TypeScript/schema checks and the inert production-configured build; the additive production migration is applied/read back. A later local TCP seed-connection blocker wrote no data, so the candidate adds a bounded authenticated hosted backfill mode for one configured venue and at most seven inclusive dates through the same sync/publisher. Its nine new parser/route tests, combined 33-test affected run, post-addition strict TypeScript and post-operator production-configured inert build pass. The final post-addition full suite also passes all **1,738 tests / 84 suites**, with zero failures, cancellations, skips or todos, in 29.53 seconds. October monthly parity and minimal SELECT-only reader access to the period/status views are verified. Daily independent reconciliation remains separate. All six Vercel settings and the matching GitHub **Production** job secret are saved, with **`TOAST_REPORTING_ENABLED=false`** and scheduling disabled. Exact-candidate hosted CI, seed acceptance, deployment, scheduler execution and original-dashboard cutover remain open. The first dashboard addition preserves all existing historical source/chart bindings during catch-up. No release, active scheduled ingestion or completed dashboard connection is claimed. See the [plan](0.17.0-plan.md), [validation](0.17.0-validation.md), [checklist](0.17.0-checklist.md) and [engineering contract](../engineering/toast-hospitality-reporting.md).

## Spirits calculators — released 0.16.0, December 14, 2026

Production → Calculators adds eleven tools for proofing, gauging, conversion, blending, fermentation and bottling. See the [0.16.0 release notes](0.16.0.md) and [operator guide](../spirits-calculators.md). No migration, data changes, configuration or dependency changes.

## Transient wholesale directory entries — December 14, 2026

Neat now ignores OHLQ directory rows marked “transient” in the name or ownership field when checking a buyer’s address. A seller’s address can no longer block a valid permit match or confirm an unrelated location. The sales remain eligible for both tracked and all-spirits totals. Exact saved permits, the unique first-location rule, higher-suffix checks and the 30-day window are unchanged. No migration, historical rewrite, configuration or dependency change. See the [0.15.31 release notes](0.15.31.md).

## First-location wholesale permits — December 14, 2026

A report ending in `-1` can now match a saved bare permit or alias when only one account claims the numeric base and no known address conflicts. Leading zeros are ignored. Explicit permit matches still take priority. Other suffix changes still require confirmation at the same premises. The 30-day window and product filters are unchanged. No migration, historical rewrite, configuration or dependency change. See the [0.15.30 release notes](0.15.30.md).

## Wholesale purchase attribution — December 14, 2026

Purchases now match a unique full permit or a saved permit alias. A different numeric suffix requires the same permit base and a matching street address and locality from the directory entry for the reported permit. Sharing a street, ZIP code, address or official account link alone never credits a sale. Unresolved permits remain unattributed. The inclusive 30-day window and organization product filters are unchanged. This applies to live reads and new purchase processing. Existing ledger history and cached snapshots are not rewritten. No schema, dependency, environment or feature flag change. See the [0.15.29 release notes](0.15.29.md).

## Retail Intelligence sales-risk thresholds and filter groups — December 11, 2026

At Risk covers 30–59 verified in-stock days without a sale. Dead Inventory starts at 60. Both use the same stock, sales coverage and reset rules. Filters group inventory, slow sales and store opportunities alongside All actions. Saved recommendations update through the existing Retail Intelligence refresh.

## Facebook Page analytics — December 11, 2026

Echo administrators can switch between Instagram and Facebook in Social Media Analytics. Facebook shows 7-, 30-, and 90-day Page totals, current followers, and recent post insights. See the [0.15.28 release notes](0.15.28.md).

## Analytics dashboard redesign — December 11, 2026

Analytics now links directly to Social Media Analytics for Echo administrators. KPI cards, trend charts, and breakdown panels bring a consistent layout to sales, account performance, activity, purchasing continuity, relationship reporting, and Production Forecasting. See the [0.15.27 release notes](0.15.27.md).

## Retail replenishment alerts — December 11, 2026

Restock and Out of stock show products with a verified 10-day inventory exception and at least one case in the supplying warehouse. See the [0.15.26 release notes](0.15.26.md).

## Instagram Insights — December 10, 2026

Echo administrators can view 7-, 30-, and 90-day account summaries, follower changes, and recent post metrics for the three Echo Instagram accounts. See the [0.15.25 release notes](0.15.25.md).

## Stock availability in Retail Intelligence — December 9, 2026

Dead Inventory now requires 45 verified in-stock reporting days without a sale. A confirmed stockout restarts the count. The Recently restocked filter and each store's Intelligence tab show how many verified selling days have elapsed. See the [0.15.24 release notes](0.15.24.md).

## Ohio retail placement shadow forecast — December 9, 2026

The optional OHLQ post-import processor forecasts 60 stocked days of net retail sell-through for exact Echo agency–SKU pairs using verified Ohio and store history. It detects placements from reconciled inventory, freezes an earlier forecast, and compares the outcome with a statewide baseline. A read-only report shows coverage, forecast errors, and corrected outcomes. The release includes an additive migration and ships with shadow processing disabled by default. [0.15.23 release notes](0.15.23.md)

## Placement evidence on retail accounts — December 8, 2026

**Products to investigate** on Ohio retail accounts uses the same product eligibility, retail sell-through and Ohio craft comparisons as the Placement tab. Past placements show observed store sales and available inventory history. First-observed placements show statewide sales per 30 stocked days for the same SKU. The account panel links to Placement for that store.

## Retail Placement evidence — December 8, 2026

Placement shows eligible products missing from a store’s current Ohio assortment. Past placements lead with observed retail sell-through, while new placements show the statewide rate for the same SKU. Verified Ohio craft comparisons include product sources and sales coverage. See [0.15.21](0.15.21.md).

## Supplies barrel purchase discovery — December 8, 2026

The Production purchase scan looks for procurement correspondence about empty, used and filled barrels before a Dx5 alert or catalog match exists. See [0.15.20](0.15.20.md).

## Monthly bottle sales include MTD — November 30, 2026

The production Monthly Bottle Sales table includes the current month, labels it **(MTD)**, and shows its certified sales through-date. Chronological sorting and product drill-down are retained. The dedicated monthly source applies the existing three item exclusions and uses the same certified MTD cutoff as Sales Stats; historical reporting and YTD definitions remain unchanged. Missing current coverage stays unknown, and certified zero sales remain zero. See [scope and verification](echo-monthly-mtd-2026-11-30.md).

## Faster Board KPI bottle queries — November 25, 2026

The production reporting status query now reuses each live daily certification and complete-month calculation within the same query. This removes repeated full-history validation while preserving all existing counts, coverage/YTD flags, source clocks, security barriers and reader permissions. The change is one SQL view replacement; no cache refresh job, compute upgrade or application version change is included. See [measurements and verification](echo-dashboard-performance-2026-11-25.md).

## Account search by address — November 25, 2026

Find Retail and Restaurant accounts by street address, city, county, state, ZIP, or combined address details in Account Search, the account directories, and Log Visit and scheduling account pickers. See [0.15.19](0.15.19.md).

## Current bottle KPI cards — November 25, 2026

Owner-authorized production reporting now exposes certified retail/wholesale month-to-date and Monday-based week-to-date bottle totals for four Sales Stats cards. A separate fixed-Echo security-barrier view preserves signed sales and all three item exclusions, stops each period before a missing or invalid daily receipt, and supplies an accurate as-of label. The existing reader receives SELECT on this aggregate only. Main database/reader readback and six date/coverage boundary fixtures pass; Looker card acceptance is tracked separately. See [scope and verification](echo-current-bottle-kpis-2026-11-25.md).

## Echo reporting history — November 25, 2026

The owner-authorized 0.15.18 hotfix extends the existing production Echo reporting horizon to January 1, 2019. Already certified older months become available automatically; partial months and incomplete YTD comparisons remain gated. Existing vendor/tenant scope, reader grants, imports, retention, schedules and source facts remain unchanged. See [release notes](0.15.18.md) and [validation](0.15.18-validation.md). Production deployment and dashboard acceptance are tracked separately; this entry is not a completion claim.

## Supplies freight and recent email — November 25, 2026

Supplies checks recent watched-order replies and freight notices every 15 minutes in production. Old mail stays on its six-hour schedule. Authenticated vendor messages and their matching bills of lading enrich one shipment. Ward freight tracking is available for a configured tenant with approved API credentials. See [0.15.17](0.15.17.md).

## OHLQ search from wholesale purchases — November 25, 2026

Item codes in Tracked products and All purchases open OHLQ search results for the exact code in a new tab. See the [0.15.16 release notes](0.15.16.md).

## Wholesale account purchase prices — November 24, 2026

Recent OHLQ Purchases shows the latest imported wholesale price per bottle by exact item code in Tracked products and All purchases. See the [0.15.15 release notes](0.15.15.md).

## Log Visit actions and default outcome — November 24, 2026

Cancel and Save visit appear after the last field. No action needed appears first and starts selected on new sales visits. Selecting another outcome replaces that default. Choosing to save a next step switches No action needed to Follow-up needed. See the [0.15.14 release notes](0.15.14.md).

## Echo sales account access — November 24, 2026

Echo Settings drops Account states. The sales team can browse accounts and available sales data across states within its existing permissions. See the [0.15.12 release notes](0.15.12.md).

## Faster Log Visit — November 23, 2026

In-person sales visits require a note and at least one outcome. Outcomes and Sales status stay visible, with **No change** selected by default. **Add photo proof** starts with one picker and keeps offering another as photos are added. The structured dictation option and Voice note shortcut are removed. See the [0.15.10 release notes](0.15.10.md).

## My Schedule order — November 23, 2026

Route planning now follows the personal schedule. Search and unassigned work come before Explore opportunities and Team activity and performance. The organization-wide events list follows both insight sections. See the [0.15.9 release notes](0.15.9.md).

## OHLQ daily load fallback — November 23, 2026

Production keeps the Vercel morning load and one GitHub fallback at 9:47 a.m. Eastern. The automatic runs share a lock and check required sales, inventory and downstream data before installing the browser or importing. Complete saved data skips another full load. A confirmed gap permits recovery and the existing final verifier checks the result. An unavailable database check retries and never authorizes another import by itself. Manual imports remain available. TST's disabled schedules and both application versions are preserved.

## My Schedule dashboard panels — November 23, 2026

Explore opportunities and Team activity and performance are always expanded in My Schedule. See the [0.15.8 release notes](0.15.8.md).

## Account Research location matching — November 23, 2026

Account Research recognizes Ohio liquor-permit street-number ranges, explicit number lists, and verified alternate city labels within the same ZIP. The validator checks the full street and any required unit alongside the existing venue evidence. See the [0.15.7 release notes](0.15.7.md).

## Retail Inventory restriction labels — November 23, 2026

Retail Intelligence and retail account views show **Restricted** for store and product pairs with OHLQ-reported restricted coverage. See the [0.15.6 release notes](0.15.6.md).

## Automatic restaurant research recovery — released 0.15.4, November 23, 2026

Give the hosted research worker explicit Echo Spirits account-state access and retain one pilot per invocation. Fill free submission slots within the existing concurrency and spending bounds. Keep inaccessible or overdue provider responses on their original jobs for reconciliation so other accounts can proceed. The production recovery resumes the existing October 4 batch and preserves prior research and submission history. See [0.15.4 release notes and recovery results](0.15.4.md).

## Retail Intelligence 90-day sales — November 23, 2026

All Retail Intelligence recommendation filters and the Product opportunities table on retail account pages show **Sales · 7 / 30 / 90d**, with partial or unavailable history labeled in each row. See the [0.15.5 release notes](0.15.5.md).

## Supplies email freshness — released 0.15.1, November 21, 2026

Recent replies on watched orders take priority within the existing four daily batch slots. Authenticated replies can match across connected Production mailboxes, verified receipts clear payment holds, and stale email coverage appears on Supplies. Both deployments are READY. The Tennessee Bottles production card shows **Awaiting shipment**, with zero shipments and no ETA after validating the supplier's payment email. See the [release notes and verification](0.15.1.md).

## Direct Echo bottle-sales reporting — released 0.15.0, November 21, 2026

Owner-authorized application **`ae13b6d4298574f9ec538de1f52c56a655669311`** / **0.15.0** is deployed READY and healthy; published stable [v0.15.0](https://github.com/echospirits/ohlq-field-crm/releases/tag/v0.15.0) is verified Latest at that exact application. The scoped 14-path release advanced from `d37ba817918ce55eb833a49569fbfd4d5872b712` / 0.12.0, preserving unrelated main/TST work. Exact-tree Node 22.23.5/npm 10.9.9 CI, scope/schema/type/build checks and reporting SQL security/coverage fixtures pass. Local tests record 1,470 passes and five unchanged Chrome fixtures blocked; no full fresh browser-suite pass is invented. The additive evidence table and fixed-Echo monthly/status views retain signed sales and identifiers while withholding uncertified history. The accepted TST adapter remains prior evidence, not the data destination.

The user-directed data workflow is **main only**. Do not run the backfill in `neat-tst` or copy production history there. Existing production importers, workflows, schedules, dependency graph, tenant/product boundaries, unrelated TST pilots and in-flight backfill progress remain outside this adapter change. Codex separately owns validated receipts for backfill, zero-sale dates, corrections and future daily loads. Original production dashboard cutover remains conditional on certified history and reconciliation; connecting the copied dashboard to production does not certify absent history.

The exact production migration/ledger and actual restricted-reader verification pass. Both reusable Looker sources connect to production over SSL with no field changes; saved inventory confirms four sales-chart and four status-card bindings. After report reload, all four pages show **History pending**, three tables return valid **No data**, and Channel has an empty iframe without Looker field/system errors. No fresh populated Channel plot/legend or mobile acceptance is claimed. Existing formulas, filters, layout, other sources and the original production report's spreadsheet bindings are preserved. Version 0.15.0 avoids already allocated 0.13.x/0.14.0 history; every prior archive and ref remains intact. Reviewed release records are archived in [notes/manifest](0.15.0.md), [checklist](0.15.0-checklist.md) and [validation](0.15.0-validation.md), with the [reporting contract](../engineering/echo-item-sales-reporting.md) and [main-only Codex handoff](../engineering/echo-item-sales-main-backfill-handoff.md). Development remains frozen; no TST synchronization or broader cycle is opened.

## Permanent Echo bottle-sales retention — released 0.12.0, November 20, 2026

Owner-authorized application `d197ecfc` / **0.12.0** is deployed READY and healthy; published stable [v0.12.0](https://github.com/echospirits/ohlq-field-crm/releases/tag/v0.12.0) is verified Latest at that application. Exact Echo vendor `Z90399001` survives age cleanup in both canonical daily sales tables; other vendors retain the existing 30-day window. Exact-candidate Node 22/npm 10 CI, 1,470 local production tests, strict typecheck and build pass; five unchanged browser fixtures are locally blocked with prior matching hosted evidence. All 287 UI/static paths, production schedules/configuration and tenant/completeness guards are unchanged. No new-policy live cleanup/import, historical backfill or dashboard cutover was performed; an older in-flight daily run was not observed completed. Reviewed release records are archived in [notes/manifest](0.12.0.md), [validation](0.12.0-validation.md), [checklist](0.12.0-checklist.md) and the [guide](../engineering/echo-sales-retention.md). TST stays 0.10.0-dev with unrelated pilots preserved; development remains frozen. Historical entries below are preserved.

## Direct Bailment reporting — released 0.11.0, November 20, 2026

Owner-authorized application `2f360744` / **0.11.0** is deployed READY and healthy, selectively advanced from `f71a71c7` / 0.10.2. The native source download publishes complete typed financial snapshots independently of forecasting. Exact-candidate Node 22/npm 10 CI, combined local/browser tests, typecheck/build, PostgreSQL 17 rehearsal and production migration, restricted-login privileges and the first focused native acquisition pass. Targeted reporting readiness passes; the full normal daily verifier was skipped in focused mode and is not claimed as executed.

The original dashboard passes monetary/source-clock reconciliation, native Monday-based weekly presets, existing rolling periods, explicit Neon exclusions on all affected charts, saved-viewer reload and desktop layout checks. Other monthly-source chart counts, filters and Core measures remain unchanged. Mobile viewport override was ineffective; mobile acceptance is unavailable, not passed. Published stable [v0.11.0](https://github.com/echospirits/ohlq-field-crm/releases/tag/v0.11.0) is verified Latest at the tested application, and the reviewed release is archived in [notes](0.11.0.md), [validation](0.11.0-validation.md) and [checklist](0.11.0-checklist.md). Production schedules, application UI and dependency graph remain preserved; TST-only archive/bootstrap tools and unrelated pilots are excluded. TST stays 0.10.0-dev and development remains frozen. Preserve all historical records below, including unresolved 0.10.2 runtime/tag status. See the [guide](../engineering/bailment-reporting.md).

## OHLQ notifications after recovery — November 19, 2026

Delivered to main **0.10.2** (`393ea583`) and TST **0.10.0-dev** (`6c64e4e9`) under the owner's hotfix authorization, with both versions retained. Group the daily report dates into one load, retry temporary setup/download/database transport failures within safe read or fixed-value status boundaries, and require a separate read-only persisted-data verification job. A failed attempt with independently verified current data is a warning; missing, incomplete or unverifiable required data still fails after bounded checks. Both deployments are READY/healthy; full suites, strict typechecks/builds, exact Node 22 CI, outcome fixtures and real loads pass. Production verification passed all 17 checks and TST all 21, with zero issues or warnings. Preserve typed optional lookup/stale-publication warnings, the paused TST daily schedules, and existing focused maintenance behavior. No schema/dependency/version, hosted secret, notification preference or UI changes. See [scope and validation](ohlq-outcome-notifications-2026-11-19.md).

## Scheduled-job usage controls — November 17, 2026

Production **0.10.2 deployed**, application `7437cb7d`; TST companion `3227bed2` stays at 0.10.0-dev. Both are READY/healthy and all local/required CI checks pass. Supplies is configured for four automatic batches/watchdogs per day; TST Supplies, daily OHLQ schedules and retail/wholesale account research are disabled. Vercel Workflow quota currently returns `ThrottleError`: the new production timer is persisted but STARTING; old-run cancellation was rejected, so a completed handoff, executed six-hour cycle and provider freshness are not claimed. The annotated release tag exists locally and is not published remotely. Unrelated TST work remains excluded. See [release notes](0.10.2.md), [checklist](0.10.2-checklist.md), [validation](0.10.2-validation.md) and [scope/timing](scheduled-job-usage-2026-11-17.md).

## OHLQ runner compatibility recovery — November 15, 2026

Pin the four existing Playwright ingestion/verification workflows to Ubuntu 24.04 after Ubuntu 26.04 browser installation failures. Keep production version 0.10.1 and preserve all application/dependency/schema/configuration files and unrelated TST pilots. Verify TST before selective promotion and recover missing report dates. [Scope and validation](ohlq-runner-compatibility-2026-11-15.md).

## Current stable release

Deployed **0.10.2** contains the scoped usage controls above; runtime acceptance is limited by Workflow quota and its remote tag is pending. Historical stable **0.10.1** selectively released the authorized Production Supplies reliability hotfix at application `b75da7a2987d6bb95c71fde16b77cad5ae01d068`. Confirmed Production orders can open cards; material matching, decorative-image filtering and immutable attachment identity were corrected. Its historical 15-minute cadence is superseded by 0.10.2's six-hour configuration. The bounded audited production correction is preserved with source history, inventory, receipts and mailbox state. See [historical release notes](0.10.1.md), [validation](0.10.1-validation.md) and [checklist](0.10.1-checklist.md).

Historical **0.10.0** remains archived in [release notes](0.10.0.md), [checklist](0.10.0-checklist.md) and [validation](0.10.0-validation.md), with [v0.10.0](https://github.com/echospirits/ohlq-field-crm/releases/tag/v0.10.0) at verified application `3503020a33b9f20778d26b4ee51685875304b343`.

## Post-release production configuration

The owner separately approved and enabled Echo's Production Supplies entitlement/team, dedicated production OAuth/encryption/job secrets, Joe's own read-only Gmail consent and the 15-minute job. Initial real ingestion and mobile/desktop access pass. The [activation record](production-supplies-production-activation.md) preserves exact deployment, worker and data receipts and distinguishes bounded backfill from completed history. Karl and Nikhil each still need their own consent. Paid tracking remains disabled; no TST credentials/private data or new accounts were transferred.

The original activation record is historical configuration against 0.10.0. The 0.10.1 hotfix reuses those existing credentials and consent; no new hosted configuration, migration, account or paid tracking was added. Historical backfill remains incomplete. Unrelated TST Tasting Management and concurrent Social Publishing remain in TST, outside this production release.

Development remains frozen. Open the next development cycle deliberately; preserve all historical refs and the concurrent TST state.
