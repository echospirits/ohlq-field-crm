# Toast hospitality reporting

This integration keeps venue/day and sales-category aggregates in dedicated Toast tables for the original production Board KPIs dashboard. Dashboard reads use PostgreSQL reporting views over those aggregates. Opening a dashboard does not fetch orders from Toast.

The scoped destination is `echospirits/ohlq-field-crm/main` and its verified production database. The implementation does not copy hospitality history into `neat-tst`. Existing bottle-sales facts and reporting views remain independent.

## Source and storage contracts

The schema is defined by [`20261221_toast_hospitality_reporting`](../../prisma/migrations/20261221_toast_hospitality_reporting/migration.sql). The corresponding Prisma models live in [`schema.prisma`](../../prisma/schema.prisma). Provider acquisition and aggregation are in [`api.ts`](../../lib/toastReporting/api.ts) and [`aggregation.ts`](../../lib/toastReporting/aggregation.ts); [`persistence.ts`](../../lib/toastReporting/persistence.ts) owns transactional publication.

| Table | Grain and purpose |
| --- | --- |
| `ToastHospitalityVenue` | Organization + Toast restaurant GUID. Retains a stable dashboard venue key, source name, verified timezone/closeout hour, acquisition floor and optional first business date. A new row defaults to disabled. |
| `ToastHospitalityCategory` | Organization + restaurant + category key. Preserves source identity/name and the explicit reporting group. Synthetic keys have a separate source kind. |
| `ToastHospitalityDay` | Organization + restaurant + business date. Holds counts, precise financial totals, acquisition provenance and independent report-reconciliation evidence. |
| `ToastHospitalityCategorySales` | Organization + restaurant + business date + category key. Holds the category-name snapshot, financial amounts and optional quantity. |
| `ToastHospitalitySyncState` | Organization + restaurant. Records the latest attempt/success, bounded error code, backfill cursor, completed modified-data cursor, pending business-date queue/target and lease/fencing state. |

Every relationship includes organization and restaurant identity. A category belonging to another venue or organization cannot be attached to a day. The migration adds no seed venues, credentials or provider identifiers.

Only aggregates are retained in these tables. There are no guest/customer records, employee records, payment instruments or raw order payloads. `guestCount` and category `quantity` remain null when their meaning or value is unavailable. Category quantity is a source item quantity; it is not a certified bottle count.

### Money and category identity

Money is stored as `NUMERIC(20,4)`. Reporting amounts use two decimal places, with period/month totals calculated from the precise stored values before rounding. Do not calculate a period total by adding already rounded daily presentation values.

The financial equations enforced by database checks are:

```text
Day.netBeforeRefunds = Day.grossSales - Day.discounts + Day.serviceCharges
Day.netSales = Day.netBeforeRefunds - Day.refunds

Category.netBeforeRefunds = Category.grossSales - Category.discounts
Category.netSales = Category.netBeforeRefunds - Category.refunds
```

Day gross sales and discounts are item sales. Net sales includes eligible service charges and subtracts item, service-charge and confirmed custom refunds. Tax and tips are separate optional fields. The API aggregation must reject unknown refund residuals or nonzero control differences; the database also requires `controlDifference = 0` and `unallocatedNetSales` to be null or zero. A synthetic balancing sale/refund is never inserted to make a difference disappear.

| Category identity | `sourceKind` | Reporting rule |
| --- | --- | --- |
| Actual Toast category GUID | `SALES_CATEGORY` | Preserve source ID/name. Use the reviewed `BAR`, `SPIRIT_SHOP` or `OTHER` classification; new unknown categories default to `UNMAPPED`. |
| `__UNCATEGORIZED__` | `UNCATEGORIZED` | Represents an absent source category. Explicitly classified `BAR` to preserve the owner-approved existing Board “No Sales Category Assigned” bucket. |
| `__SERVICE_CHARGES__` | `SERVICE_CHARGES` | `OTHER`; contains eligible charge amounts and their confirmed refunds. |
| `__CUSTOM_REFUNDS__` | `CUSTOM_REFUNDS` | `OTHER`; contains confirmed custom refunds as a refund-only category row. |

The owner-approved **Wine To-Go → Spirit Shop** rule is enforced for the trimmed, case-insensitive source name `Wine To-Go`. The source category ID and name are retained. The separate approved source-null “No Sales Category Assigned” bucket uses the reserved `__UNCATEGORIZED__` key and Bar classification. If Toast supplies an actual category GUID, preserve that distinct source identity and its reviewed mapping even when its name resembles the source-null bucket. Genuine unknown source categories still default to `UNMAPPED`.

The category reader exposes the internal `Category_Key` and a separate `Source_Category_Guid`. Synthetic keys have a null source GUID. Consumers must not present a reserved key as an actual Toast category ID.

## Business dates and truthful coverage

Venue timezone and `closeoutHour` must come from verified restaurant configuration. This release accepts the verified `America/New_York` venues only; it does not assume a closeout hour from the organization default. The database derives the current business date using local civil time:

```sql
((CURRENT_TIMESTAMP AT TIME ZONE venue.timezone)
  - make_interval(hours => venue."closeoutHour"))::date
```

Before the configured closeout, the preceding calendar date is still the current business date. This also determines which month and week are current at a month/year/Monday boundary. Weeks start Monday; the previous full week ends Sunday. Local-time arithmetic handles daylight-saving transitions without treating every local day as a fixed 24-hour interval.

An acquired day is a successful, fully paginated source result, including a result that explicitly confirms no sales. An absent day is unknown and remains null. The current business date is always reported as `PROVISIONAL`, even if a stored flag incorrectly says complete. Closed days require a successful acquisition after closeout before they become `COMPLETE`; a previous provisional result stays provisional until refreshed.

`historyStart` controls the intended historical acquisition/display range. It never silently shortens an MTD, WTD or YTD denominator. `firstBusinessDate` retains source metadata; it does not manufacture known-zero days or certify an opening date. Acquisition may begin at the later of the configured history start and Toast's first business date. That request floor does not shorten the period's expected date range or turn preceding dates into zeros. The first displayed historical month still expects its full calendar date range. Partial backfill therefore remains visibly partial until all expected days are fetched.

Period readiness requires every expected business date to have an acquired day and category totals that reconcile to that day's net sales. An acquired day with no categories and zero net sales is a valid known-zero day. An acquired nonzero day whose category amounts do not balance is not ready.

`Is_Ready` means complete date coverage with balanced category allocation. `Is_Classified` additionally requires every contributing category to have a reporting group. If a category remains `UNMAPPED`, total net sales can still be known, while Bar/Spirit Shop/Other headline amounts are null. `Unmapped_Net_Sales` and `Unmapped_Day_Count` make that classification gap explicit.

### Acquisition is separate from report reconciliation

Successful pagination, valid equations and complete date coverage do not prove that the result matches an independent Toast financial report. All new publications default to `reconciliationStatus = UNVERIFIED`.

`VERIFIED` requires both `reconciledAt` and a nonempty `reconciliationReference` identifying the independent evidence. An `UNVERIFIED` row must have neither field. A correction to financial data or its classification invalidates prior report reconciliation unless new evidence verifies that corrected result. Do not attach credentials, raw payloads or private personal details to the reference.

Period reconciliation is `VERIFIED` only when every expected ready day is independently verified. Current-day coverage can remain `PROVISIONAL` even when its point-in-time report comparison is verified. These are different facts and must keep separate labels.

## Atomic publication and failure behavior

The database does not fetch data or run a publisher function. The application publisher follows these steps inside a Prisma transaction after source acquisition and validation:

1. Recheck the server-derived organization, active/eligible venue and run lease/fencing identity. Acquire the per-venue transaction lock.
2. Compare `requestedAt` with the last publication before changing any shared category metadata. An older request that finishes later must not overwrite a newer request.
3. Upsert validated category identities/classifications, upsert the complete day header, and replace the complete category-sales set for that day in the same transaction. Validate that the category net sum equals the day net amount.
4. Preserve independent report reconciliation only when the compared financial/classification content is unchanged. Otherwise reset it to `UNVERIFIED` with null evidence fields.
5. Publish success/cursor changes only after the financial transaction succeeds. Failure records retain bounded error codes and leave the last successful financial snapshot intact.

`requestedAt` records when source acquisition starts; `fetchedAt` records its actual completion. The schema requires `requestedAt <= fetchedAt`. `sourceUpdatedAt` is nullable and contains the actual Toast modification clock when supplied; it is not replaced with acquisition or database-write time.

Category metadata is shared across business dates. Stale-request rejection must precede category upserts, and an unreviewed new name/default classification must not overwrite an established mapping. Intentionally changing a reporting group can change historical Bar/Spirit Shop totals and requires corresponding reconciliation handling.

`SyncState.status` is `IDLE`, `RUNNING`, `SUCCEEDED` or `FAILED`. A failed run does not mean the previous financial snapshot is zero. Both lease fields must be populated together or both null. `backfillCursor` is a business date; `modifiedThroughAt` is the completed modified-data polling checkpoint and must never advance over a partially acquired interval.

A fully discovered modified-data window can contain more business dates than one bounded run can refresh. `pendingBusinessDates` persists the remaining ISO business dates, and `pendingModifiedThroughAt` preserves that window's target without advancing the completed checkpoint. The array defaults to empty, cannot be null, and is capped at 3,660 entries. A nonempty queue requires a target timestamp. An empty queue may retain its target while mandatory current-business-day work is still pending; zero queued dates alone is therefore not proof that the target window completed. Resume the pending work before discovering another window, and advance `modifiedThroughAt` only after all required work succeeds.

## Hosted operator backfill

The existing `GET /api/cron/toast-reporting` route supports a bounded operator backfill through the same `runToastReportingSync` and atomic publisher used for routine acquisition. It is an application operation on the existing hosted production database connection. It does not accept SQL, connection strings, organization IDs, restaurant GUIDs or alternative provider/database targets.

| Mode | Accepted query contract |
| --- | --- |
| Routine hourly | No query parameters, or only `mode=hourly`. |
| Routine nightly | Only `mode=nightly`. |
| Operator backfill | Exactly `mode=backfill`, `venueKey=GRANDVIEW` or `venueKey=ON_THE_VINE`, `from=YYYY-MM-DD`, and `through=YYYY-MM-DD`. The range contains **one through seven inclusive calendar dates**. |

The operator surface is narrower than the internal/local CLI's bounded range. Unknown or repeated query keys—including duplicates that become identical after URL decoding—are rejected. Missing/empty fields, foreign or case-changed venue keys, invalid dates, reversed ranges and ranges longer than seven dates are rejected. The venue key resolves only through the existing verified production configuration. Source history/onboarding floors, the actual restaurant business calendar, active Echo eligibility, runtime environment checks and all publisher controls still apply.

Authentication is the existing `Authorization: Bearer ...` policy: either the configured `CRON_SECRET` or `TOAST_REPORTING_JOB_SECRET` may authorize the route. The dedicated Toast secret is used by the scoped workflow/operator setup. Credentials are never accepted in query parameters. Runtime `TOAST_REPORTING_ENABLED` must be enabled for actual work; a saved secret or a deployed endpoint does not activate acquisition by itself.

| Response | Meaning |
| --- | --- |
| `401` | Missing or incorrect bearer authorization; authentication runs first. |
| `200` with `environmentDisabled: true` | Authenticated request while Toast is disabled; no synchronization occurred. This response precedes mode parsing. |
| `400` | Authenticated, enabled request has an invalid parameter/mode contract; rejected before sync/provider/database calls. |
| `200` with a synchronization receipt | Inspect each venue result. A `busy` result is not a completed seed. |
| `503` | A synchronization receipt contains failures, or the handler encountered a sanitized execution failure. Some earlier days may have committed successfully; inspect date coverage before retrying. |

Every response uses `Cache-Control: no-store`. Receipts contain bounded status/count/error information, not credentials or raw provider records. A successful response alone does not certify independent financial reconciliation: new daily rows remain `UNVERIFIED` unless separate daily-grain evidence verifies them.

After accepted code is deployed, verify deployed identity and disabled/authentication behavior before enabling a specifically authorized operator batch. Request one configured venue and at most seven dates, inspect the receipt, and read back the expected daily coverage and totals. Resume only the remaining dates after a partial result; the published snapshots and fenced checkpoint behavior are unchanged. Manual repair may remove matching correction-queue entries but does not advance the automatic modification watermark. A subsequent automatic run must satisfy the queue and mandatory current-date requirements before advancing it.

The GitHub workflow remains hourly/nightly only. It retains the exact production-main repository/ref, existing `Production` environment, dedicated secret and `TOAST_REPORTING_SCHEDULE_ENABLED` gate. An authorized operator request does not enable that schedule. The endpoint keeps the established 300-second runtime ceiling; no hosting-plan upgrade or second publishing implementation is introduced.

## Dashboard read contracts

The fixed views allow only `org_echo_spirits` when that organization is active, its account is neither suspended nor cancelled, Ohio remains enabled, and the venue is enabled. Session variables or a requested organization ID cannot broaden that scope. Every view uses a security barrier.

| View | Intended use |
| --- | --- |
| `echo_toast_hospitality_venue_status` | Verified source clock and sanitized venue/sync status, completed `Modified_Through_At`, `Pending_Business_Date_Count`, and `Pending_Modified_Through_At`. No lease token or raw provider error. |
| `echo_toast_hospitality_daily` | One expected business date per venue, including explicit missing rows. Monetary values have two decimal places. |
| `echo_toast_hospitality_category_daily` | Acquired source-category detail with source identity, reporting group, provenance and the day's coverage/reconciliation labels. Use the daily/period coverage contract when presenting complete totals. |
| `echo_toast_hospitality_periods` | One row per enabled venue and `MTD`, `WTD`, `LAST_WEEK`, `LAST_MONTH` or `YTD`. |
| `echo_toast_hospitality_monthly` | One calendar-month row per enabled venue, including the current business month labeled `Mon YYYY (MTD)`. |
| `echo_toast_hospitality_daily_internal` | Exact-precision internal relation used by aggregate views. Not a dashboard grant target. |
| `echo_toast_hospitality_summary_internal` | Shared internal coverage/aggregation implementation. Not a dashboard grant target. |

Period/month financial amounts are null until the entire expected period is ready. `Data_Through` identifies the contiguous ready prefix; it is not the latest date fetched beyond a gap. `Latest_Acquired_Date`, oldest/latest fetch clocks, and the provider modification clock are separate fields. Coverage is `AWAITING_DATA`, `PARTIAL`, `PROVISIONAL` or `COMPLETE`. The original timestamps remain timestamps; dashboard formatting should show Eastern time.

The initial cards are **per venue**. A future cross-venue total must require every included venue to be ready, and grouped sales must also require every included venue to be classified, before summing. Ordinary SQL/chart `SUM` ignores nulls and could otherwise omit a missing venue while displaying a seemingly complete total. Do not sum multiple `Period_Key` rows together or aggregate daily presentation values into financial period totals.

The initial original-Board change is additive. Source inventory confirms `ds7` Grandview Bar (two charts), `ds9` Grandview Spirit Shop (one), `ds36` On the Vine Bar (two), and `ds37` On the Vine Spirit Shop (one); all remain intact during catch-up. Embedded `Toast Hospitality - Current`, alias `ds71`, is saved with two Working charts using the copied secure production PostgreSQL connection and restricted reader. The copied connection source `ds69` retains its two charts, and all other original source chart counts remain unchanged. The new source uses a 15-minute report cache; that cache interval is separate from acquisition frequency.

Hospitality is saved as page 2 of 8. Saved-viewer reload confirms four venue/period rows with matching MTD/WTD Bar, Spirit Shop and Total Net Sales values. All three money columns use USD/two decimals, friendly venue labels sort ascending before Period ascending, and summary/cross-filtering are disabled. The note identifies month to date, Monday–Sunday weeks and a provisional current day. The second table shows Refreshed (Eastern) and Data through; it uses the chart-local Include `Period_Key` Equal to `MTD` filter so different MTD/WTD fetch seconds cannot duplicate venue rows. Financial-table configuration and source SQL are unchanged by that filter.

After the successful workflow, final saved-viewer reload shows exactly two freshness rows: Grandview 5:06:24 p.m. Eastern and On the Vine 5:06:26 p.m. Eastern, both through December 21. The main financial table still has four rows. The hourly acquisition/15-minute cache note is saved.

Desktop acceptance passes at 1536 × 735. The primary metrics are legible and source timestamps remain visible lower on the page. Mobile acceptance **fails** at an effective 390 × 844 viewport: document width/scroll width are both 390, but the fixed-width inner report canvas clips important names/money and requires horizontal scrolling. The override was reset. Preserve this concrete limitation; it is neither an unavailable test nor a mobile pass.

The migration revokes `PUBLIC` privileges and deliberately grants no reporting login access. Before application, inspect existing default privileges because a prior role-specific default grant is independent of `REVOKE PUBLIC`. After the live source baseline is reconciled and access is authorized, grant only the approved reader views to the existing restricted reporting login. Keep the base tables and internal views private. SQL migration application, reader authorization, scheduled runtime activation and dashboard source cutover require separate recorded outcomes; creation of these objects alone does not establish any of them.

## Validation and operational limits

On December 21, 2026, the exact migration, including the persisted pending-window fields, and [`toast-hospitality-reporting-fixtures.sql`](../../tests/toast-hospitality-reporting-fixtures.sql) executed successfully in an isolated PGlite PostgreSQL **17.5** runtime. No repository dependency or lockfile changed for this local rehearsal. The harness used a minimal `Organization` prerequisite with the required identity/eligibility columns; this is SQL/contract evidence, not a production-derived full-schema rehearsal or a live Neon permission check.

The fixture suite exercises fixed organization/venue eligibility, tenant/venue foreign keys, category/financial equations, refunds and source identity, Wine To-Go, unmapped classifications, missing first/middle/all days, known-zero days, current MTD and Monday periods, unshortened YTD denominators, four-decimal aggregation, actual request/fetch/source clocks, DST/closeout boundaries, reconciliation proof requirements, failure retention and failed atomic-replacement rollback. It also verifies pending-queue defaults, target requirements, the 3,660-date bound, an empty queue with a retained target, and truthful completed-versus-pending watermark readback. It checks every security barrier and the absence of `PUBLIC` privileges. A throwaway restricted role can read the fixed aggregate view but cannot read a base table. That role, its grant and every fixture row are rolled back; the post-run venue-row count was zero.

The SQL fixture refuses to run unless its connection explicitly sets `toast.rehearsal = 'isolated'`. Use it only on an identified isolated database with the migration installed. It is not a production smoke test. Live source reconciliation, actual production-role grants, deployed environment identity, scheduler operation and original-dashboard acceptance must be verified and recorded by the rollout owner.

### Production schema application — December 21, 2026

The owner-authorized additive migration was applied to production main at 4:15 p.m. Eastern and independently read back successfully. The exact applied file checksum is `17ce0e8339fc8c3503103d822efa6475a10a138f5c4a4bcc1f003c66a7097de9`. Its DDL and single completed migration-ledger record committed in one bounded transaction.

Readback confirms five new tables, seven security-barrier views, eight supporting/constraint indexes and all 32 named constraints validated. At schema handoff all new tables/views were owned by the application database owner with no non-owner grant; an actual restricted reporting-login connection could access none of the twelve new relations. The five tables were empty at that handoff. The existing migration-ledger records, public view definitions, relation grants and default privileges matched their captured pre-application baselines.

This records schema provisioning only. Reader grants, source-data publication, scheduler activation and dashboard cutover are separate rollout steps. Detailed target identities, historical ledger observations, atomic application payload and post-commit receipts are retained in the private operator record outside the repository. The applied migration file is frozen; subsequent schema changes require a new migration.

### Minimal reader activation — December 21, 2026

The separately authorized reader activation was verified at 4:25 p.m. Eastern. The existing restricted reporting login now has SELECT only on `echo_toast_hospitality_periods` and `echo_toast_hospitality_venue_status` among the new relations. An actual connection as that login selected both successfully; each returned zero rows before source publication.

The same connection was denied with `insufficient_privilege` on every other new relation: all five base tables and the remaining five views. It has no mutation, maintenance or grant-option privilege on the new relations. All seven security barriers remain active. The five prior view grants, seven prior view definitions, 150 prior relation ACL records and two default ACL records remained unchanged. The precise role/target identity and evidence are private.

This readback establishes the minimum approved reader scope, not populated data or a completed dashboard connection. Additional views require separately reviewed access; do not broaden grants to resolve a missing or partial seed.

### Local seed transport limitation

After the migration, the generated Prisma client's read-only connection probe could not reach the verified production database on TCP port 5432 from the local execution runtime. No seed write occurred. A fresh authorized Neon readback confirmed all five Toast tables still empty and no MTD/WTD rows: hospitality data is unavailable, not known-zero sales.

The existing hosted production application and authorized Neon connection remain reachable through their normal supported paths. The bounded operator route lets the tested sync/publisher run on the application's established production database connection after deployment and explicit activation. No handwritten financial SQL seed, alternative database target, reader-privilege broadening or migration modification is substituted for that publisher. The private connection/blocker receipt remains outside the repository. Hosted seed outcome, populated reader results, scheduling and dashboard acceptance must be recorded separately.

### Production application and bounded activation — December 21, 2026

Application `d6ee9deb9cc8de404849504c526dc58095427caf`, tree `1533d622a6259f607c7108a8171a92531ab67b6c`, is deployed as 0.17.0 on production main. Exact-tree hosted dependency-lockfile CI passed using Node 22.24.0/npm 10.9.9; the reviewed change remains one commit and 30 paths from the 0.16.0 base. The separate [release validation](../releases/0.17.0-validation.md) records the complete local test/type/build evidence and hosted job.

Deployment `dpl_su2Y81gUQqmqVUuCM3AM524CztBe` is READY at the exact application SHA and canonical alias. Canonical health returned HTTP 200 at 4:36:21 p.m. Eastern, confirming production environment, a connected database and the expected target. The runtime flag was initially disabled during preparation and subsequently saved as `true` before this redeployment for bounded acquisition. After data acceptance the dedicated GitHub schedule enable variable was also saved as `true`.

Fresh canonical health at 5:09:50 p.m. Eastern returned HTTP 200 with cache MISS and reconfirmed a connected database and the expected production target after the workflow/dashboard checks.

The deployed route rejects missing and incorrect bearer authorization with 401, and returns 400 for an invalid mode under the correct dedicated Toast bearer. Every response retains `Cache-Control: no-store`. These are routing/authorization/validation receipts; the subsequent source-publication acceptance is recorded below. Daily rows remain `UNVERIFIED` without independent evidence at daily grain.

### Hosted data acceptance — December 21, 2026

The actual publisher completed 26 bounded authenticated backfill requests, all HTTP 200 with zero errors and no stale or rejected publication. The initial seed covers October 31 days, November 30 days and December 1–21 per venue: 164 venue-days. Its readback found two venues, 21 categories, 164 days, 467 category-sales rows and two sync states, with no out-of-scope rows or invalid financial controls. Persisted October totals, category allocations and reporting-group sums exactly match the approved private source baseline. Later hourly progress does not overwrite this initial checkpoint.

One normal hourly request also succeeded for both venues, advanced both completed modification watermarks and cleared pending queues. The later enabled workflow acceptance is recorded separately below.

Initial restricted-reader period checks show MTD 21/21 and WTD 1/1 ready/classified with provisional coverage, and last week 7/7 plus last month 30/30 ready/classified with complete coverage. All daily independent reconciliation remains `UNVERIFIED`. Initial YTD coverage was 82/355 with null financial totals. Retain the old historical charts while earlier coverage catches up.

The reader privilege matrix remains exactly two new approved SELECT views plus its original five grants, with no base-table/internal-view or mutation/grant-option access. All seven Toast security barriers remain set. Real source figures, production connection identities and detailed receipts remain private. Stable publication is verified below; the known mobile limit remains distinct from the passed data/desktop checks. See the [release validation](../releases/0.17.0-validation.md#hosted-publication-and-populated-reader-acceptance).

### Enabled workflow and query measurement

The first enabled hourly GitHub `workflow_dispatch` from main passed as run 50910466874, refresh job 157153560683, using the exact application SHA. Source-reported execution ran from 5:06:23.755 to 5:06:26.336 p.m. Eastern. Both venues succeeded with three published days, zero stale/pending days, advanced watermarks and zero errors. All three workflow steps passed. This verifies the enabled Production workflow and dedicated authorization through the real publisher. A timed schedule event was not observed; do not relabel this manual dispatch as one.

Fresh readback at 5:09:01 p.m. Eastern confirms 83 acquired days per venue, 166 total, from September 30–December 21. Both backfill cursors are September 29, both statuses succeeded and queues are empty. YTD remains partial/not ready at 83/355, with 272 missing days and null Net/Bar/Spirit Shop totals. January 1–September 29 remains unacquired; normal hourly catch-up continues to advance older history.

At 5:06:37 p.m. Eastern, one actual-reader `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on the exact saved four-row MTD/WTD period/status query returned four rows with 2.157 ms planning and 3.395 ms execution, 269 shared hits, no shared reads/writes and no temporary reads/writes. This is an observed database-only result with accepted data, no earlier comparison and no browser/network speedup claim. Dashboard SQL reads stored aggregates and makes no provider request.

### Stable application release

Stable [v0.17.0](https://github.com/echospirits/ohlq-field-crm/releases/tag/v0.17.0) was published at 5:12:08 p.m. Eastern on December 21, 2026 and verified Latest, non-draft and non-prerelease. Its tag resolves directly to application commit `d6ee9deb9cc8de404849504c526dc58095427caf`; the release target is the same full SHA. The reviewed publication body matched after line-ending/trailing-newline normalization. Later documentation-only closeout preserves that exact application/tag identity and all earlier release artifacts.

Desktop acceptance, enabled workflow dispatch and data acquisition are passed receipts. Mobile clipping, an unobserved timed firing, incomplete earlier history and unverified daily independent reconciliation remain explicit limits, not inferred passes. See the [archive](../releases/0.17.0.md) and [validation](../releases/0.17.0-validation.md#stable-publication-verification).
