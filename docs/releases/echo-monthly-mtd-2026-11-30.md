# Monthly Bottle Sales with current MTD — November 30, 2026

## Scope and delivery

The owner requested that the production Board KPIs **Monthly Bottle Sales** report include the current month's sales and clearly identify them as a partial month. The scoped change adds `public.echo_item_sales_monthly_reporting` and binds only this page's monthly table and freshness display to the new source. Its existing product drill-down is preserved.

Production report: [Monthly Bottle Sales](https://datastudio.google.com/u/1/reporting/6fd5e80b-5a35-4c0d-826a-9b74c466f5fd/page/p_jmco3o5j4d).

Target: Neon project `crimson-river-91402927`, production `main / br-solitary-lake-am9whrqb`, database `neondb`. Repository base read for this change: `46f197ac73b79e1f859ffc76dde855d75f12b858`. Preserve unrelated subsequent main changes. `neat-tst` is outside the scope.

- Migration: [`20261130172500_echo_item_sales_monthly_mtd`](../../prisma/migrations/20261130172500_echo_item_sales_monthly_mtd/migration.sql).
- Exact migration SHA-256: `9720ed8eeccbb531702da7f8bbe7654545f2aa916ab4b4cd7ab007f02c497462` (**3,225 UTF-8 bytes**).
- The migration, SELECT-only reporting grant and matching Prisma ledger record committed atomically on production at **2026-11-30 17:21:41.384 UTC (12:21:41 p.m. Eastern)**. The ledger has `applied_steps_count = 1`; stored definition MD5 `cda241aaacc6246eee0be0be03e98013` matches rehearsal.
- Production embedded source `ds69`, displayed as **PostgreSQL - neondb**, runs `SELECT * FROM public.echo_item_sales_monthly_reporting` and shows **Working** on the monthly table and freshness note after reload.
- Final named report version: **Added current month to Monthly Bottle Sales - 2026-11-30**, verified in version history at **12:31 p.m. Eastern**.

This is a reporting SQL and dashboard configuration change. It does not change the application package/version, dependency graph, deployment environment or release tags; application-wide build and test claims are outside this record.

## Reporting behavior

The new view has one row per month, item code and current product name. The existing closed-month dataset supplies historical rows; quantities retain their signed values. Current product rows use the native Annual Sales Summary facts for exact Echo vendor `Z90399001`, bounded by `Month_Start` and `MTD_Data_Through` from the existing current KPI view. The latter verifies daily receipts and exposes only the contiguous certified prefix. Both reads share one SQL statement snapshot.

The current KPI calculation is materialized once inside the query. Product aggregation remains restricted to that current month and certified cutoff. No persistent cache, refresh job, additional index, larger compute, ingestion run or data backfill is introduced.

All three dashboard item exclusions—`3150B`, `3750B` and `4359B`—are applied inside the new view for both closed and current periods. Only this table's binding to the old **Neon bottle exclusions** Brand filter was removed. That removal also allows the null-product month summary below to remain visible. Existing filters on other dashboard charts are preserved.

| Field or behavior | Contract |
| --- | --- |
| `Month` | Actual first-of-month date; date-range dimension and basis for chronological sorting |
| `Month_Label` | `Mon YYYY`, with ` (MTD)` appended only to the current Eastern calendar month |
| `Brand`, `Name` | Original item code and current master name, falling back to the item code; preserve real product drill-down |
| Retail, Wholesale, Total bottles | Signed included sales; total is retail plus wholesale |
| `Data_Through` | Real month end for closed months; certified MTD cutoff for current month |
| `Coverage_Status` | `COMPLETE_MONTH` for history; existing MTD status for current rows |
| `As_Of_Label` | One current-month freshness statement, repeated consistently for a dimension scorecard |

When the current month has no included product rows, one month-only summary preserves the month label. `Brand` and `Name` are both null; no product identity is fabricated. The existing current KPI totals determine whether that row is unknown (null, awaiting certified coverage) or a certified zero. Actual product rows with a signed net zero remain real rows. A null current value is not rewritten as zero.

The label moves automatically when the Eastern calendar month changes. A month becomes a closed historical month only after all of its days satisfy the existing receipt checks. The original historical and current KPI views are unchanged, so Product, Agency, Channel, matched YTD and Sales Stats behavior remains independent of the monthly table's extension.

## Dashboard configuration

The table's default dimension is `Month_Label`, displayed as **Month**, followed by the retained `Name` drill-down level. The date-range dimension remains `Month`. A hidden chart calculation, `MAX(YEAR(Month) * 100 + MONTH(Month))`, sorts descending to keep the text month labels in true chronological order. Its internal field ID is `qt_s5w3t9hs9d` (saved field name **New Field**). The editor did not support retaining a direct hidden date sort with this displayed text label, so the numeric year/month key provides the same ordering.

The existing note now displays `As_Of_Label` with its field name hidden. At acceptance it reads **Nov 2026 MTD · sales through Nov 29, 2026** and fits legibly in the existing layout. Table styling, 20-row pagination, summary row and product drill-down are retained.

After saved report reload, source `ds69` is Working on two charts. The former historical sales source `ds59` and historical status source `ds60` each now have three charts. Current KPI source `ds63` remains on five charts and Bailment source `ds54` remains on 15. The change rebinds only the Monthly page's table and note; it does not reconnect or alter the other sources.

## Security and permissions

The additive view has `security_barrier = true` and is owned by `neondb_owner`. The migration revokes Public access; the separate activation statement grants the existing restricted reporting login, `looker_echo_bailment_prod`, SELECT on this view only in the same deployment transaction. There is no new credential, role membership, base-table or private receipt entitlement, or reporting write permission.

Both branches inherit the eligible Echo organization gate from the source reporting contracts. Inactive, suspended, cancelled or non-Ohio Echo organizations produce no report rows, including no month-only summary. No other vendor or wholesale-customer detail is exposed.

## Verification

The rehearsal branch is the disposable production-derived `br-hidden-wave-amxu0ood`, configured to expire at **2026-11-30 21:18:28 UTC**. It is separate from the production branch and from TST. The [focused SQL fixtures](../../tests/echo-item-sales-monthly-mtd-fixtures.sql) exercised the actual installed view and automatically rolled back all fixture mutations.

Backend verification completed:

- The exact migration applied successfully on the rehearsal branch. The stored view definition MD5 is `cda241aaacc6246eee0be0be03e98013`; ownership is `neondb_owner`, the security barrier is enabled, and the ACL contains the owner plus SELECT-only `looker_echo_bailment_prod`.
- Independent same-snapshot comparison found zero differences in either direction for historical `Month`/`Brand`/`Name` aggregates.
- Current MTD contains 15 real products and reconciles to the existing KPI totals: 715 retail + 492 wholesale = 1,207 bottles through November 29, 2026.
- All eight focused fixture groups passed: historical month/product exact bidirectional parity; current KPI sum/cutoff parity; signed product amounts with vendor scope, exclusions, name fallback and MTD labels; missing first day yielding an unknown month summary; missing middle day stopping the prefix; certified excluded-only zero; certified fully empty zero; and disabled organization hiding all rows.
- Post-fixture readback found zero test facts and zero test receipts, with the organization active and the original November totals/cutoff restored. The fixtures did not alter production. Month/year rollover was reviewed structurally through the shared Eastern `Month_Start` and disjoint historical/current bounds; no future-clock simulation was run.
- The actual restricted reader successfully queried both the rehearsal and production views. Production returned 1,029 month/product rows across 86 months, totaling 40,299 retail + 39,666 wholesale = 79,965 bottles. The real reader's raw-sales and receipt-table privileges remained unavailable, and reporting write access remained false.
- Production monthly readback returned November MTD 715 / 492 / 1,207 through November 29, October 2026 715 / 522 / 1,237, and September 2026 592 / 823 / 1,415 (retail / wholesale / total).
- Representative monthly `EXPLAIN ANALYZE` timings were 644.566 ms execution / 4.625 ms planning for the candidate and 676.589 ms execution / 2.661 ms planning in production. These are measured query executions, not latency guarantees or a claim of browser speed improvement.

Dashboard acceptance completed:

- Saved View-mode reload shows **Nov 2026 (MTD)** first, then October, September and the earlier months in chronological order. November displays 715 retail, 492 wholesale and 1,207 total bottles; the visible freshness note states sales through November 29, 2026.
- In the viewer, selecting November and using **Drill down** produces 15 product names with a grand total of 715 retail / 492 wholesale / 1,207 bottles. **Reset** restores the default monthly table.
- A further reload and navigation back to Monthly Bottle Sales confirmed persisted labels, values, freshness and ordering. Source inventory confirmed the two new bindings and preserved counts for the current KPI and Bailment sources.
- Both the pre-change checkpoint at **12:17 p.m. Eastern** and the final saved version at **12:31 p.m. Eastern** were verified in version history. Focused desktop screenshot inspection found the month label and freshness note readable and fitting in their existing layout.
- No new mobile layout acceptance, full application test/build, or fresh visual acceptance of every other dashboard page is claimed. Database/source checks and the focused Monthly page viewer checks are the evidence for this scoped change.

Initial read-only production observation at the start of this task: the existing historical monthly table showed 85 displayed months totaling **39,584 retail + 39,174 wholesale = 78,758**. Adding the independently reconciled November MTD amount gives the verified **79,965** combined total. These are dated observations, not fixed fixture expectations: independently owned backfill can advance history while this work runs. Historical parity was checked in the same statement snapshot rather than against stale row counts.

## Rollback

The pre-change report checkpoint is named **Before current-month Monthly Bottle Sales - 2026-11-30**. Restore that saved report version, or restore the monthly table's original historical source/Month date dimension/Brand exclusion filter and its prior status scorecard, to return the page to closed-month-only presentation.

The new view can remain unused after a dashboard rollback. No source fact, receipt, import, retention record or backfill history needs deletion. Any later database removal or access revocation is a separate reviewed change; rollback does not require changing the shared historical or current KPI view definitions.

