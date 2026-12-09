# Ohio retail placement shadow forecast

`RETAIL_PLACEMENT_SHADOW_V1` forecasts how many net consumer-retail bottles an exact Echo Spirits OHLQ SKU will sell at an Ohio retail agency over its first 60 verified in-stock days. Existing OHLQ imports supply the evidence. Only the read-only reviewer report consumes the shadow results. The forecast and outcome lifecycle runs independently of Worklist tasks and visits.

## Coverage and eligible pairs

- The shadow source reads official five-digit Ohio agencies and Echo inventory and sales for exact vendor `Z90399001` and item code. An inventory report is verified when its completed tenant receipt reconciles to its saved snapshot row count and parsed rows. A missing agency–SKU row is evidence of an unlisted product on that day only when the exact SKU is present in the verified statewide Echo snapshot. Uncovered dates and SKUs outside the snapshot's scope are unknown.
- Retail coverage uses the completed Echo receipt. The source checks the saved row count, signed channel totals, and fingerprint against the actual Echo facts. When an Echo receipt is absent, a completed statewide import with zero skipped rows and an exact saved row count can certify that day's retail coverage. The shadow ledger saves that receipt revision and a fingerprint of the Echo facts so the certificate can survive routine retention of non-Echo rows while the receipt and Echo facts still match. An Echo receipt that fails reconciliation leaves the day uncovered. The import's source date determines which sales and inventory observations can be combined. [Echo bottle sales reporting](echo-item-sales-reporting.md)
- Forecast candidates are unlisted agency–SKU pairs from the latest verified inventory. The product must be active in the Echo Ohio portfolio, be owned or represented, and have a qualifying Ohio distribution listing and active state catalog status. A verified statewide listing establishes distribution evidence. The sales forecast estimates demand conditional on placement. Historical observations and retained episodes preserve outcome evidence when a SKU loses forecast eligibility.

## Forecast and placement start

The statewide pool uses the exact SKU's net retail bottles and in-stock store-days across Ohio, over 90 report dates ending on the latest jointly verified date. Agency history uses up to 180 report dates for that same agency and SKU. Each rate uses only positive on-hand observations on dates that reconcile for both sources. The model's demand inputs are those two stocked-day rates.

In the calculation below, `r` is the statewide bottles per in-stock store-day, `b` is the agency's net retail bottles, and `d` is the agency's verified in-stock days.

```text
Statewide baseline for 60 stocked days = 60 × r
Expected bottles for 60 stocked days  = 60 × (b + 60 × r) / (d + 60)
Weight on the agency's own rate      = d / (d + 60)
```

The 60-stocked-day prior gives the statewide rate the same weight as 60 days of agency history. This starting assumption lets agency results gradually carry more weight. With no agency exposure the forecast equals the baseline. With no verified statewide SKU exposure both values are unavailable and the forecast is marked insufficient data. Each forecast saves the model version, issuance time, inventory cutoff, retail through-date, counts, and the evidence used to weight the rates.

The first positive on-hand observation from a reconciled inventory snapshot starts a placement episode. The grading clock adds days as sales coverage also reconciles. At initialization, existing listings supply evidence for the forecast and establish which placements are already underway. An existing listing can support a later episode after 28 consecutive calendar days of verified unlisted observations. A zero-stock listing remains listed. Unknown inventory dates interrupt the run of verified absence.

Prior positive inventory or retained retail or wholesale activity can establish a known re-placement after the verified gap. The first-observed label describes the available observation history. Pairs missing sufficient history retain an unknown classification. Both the saved forecast's issuance day and its data cutoff must strictly precede the observed start on the UTC report-date calendar. A placement without a qualifying forecast is recorded as unscored.

## Grading and corrections

An episode accumulates signed net retail bottles over the first 60 distinct dates with both verified sources and positive stock. A covered in-stock date with no retail sales adds one day and zero bottles. Dates with zero stock or missing coverage add neither. Wholesale volume can inform prior placement history and is excluded from retail forecasts and actuals. The report includes progress, closed placements with partial coverage, and unscored episodes with their available evidence.

The daily run replaces an observation date when its coverage revisions change. An older correction can move the episode start, remove an eligible date, or revise its units. If a correction makes an episode or its original forecast ineligible for grading, the report preserves the recorded episode and its outcome status. The original forecast remains frozen. Updated outcomes carry a new version and retain earlier completed grades. The routine source scan covers 180 report dates, with up to eight older changed receipt dates rechecked individually each run. Older source corrections need the corresponding receipt change to be discovered by that check. A full outcome reconciliation scans the accumulated shadow day and observation ledger, so its storage and runtime grow with history.

## Import hook and reviewer report

`RETAIL_PLACEMENT_SHADOW_ENABLED` defaults to false. The existing OHLQ sales-and-inventory workflow calls the optional shadow processor after import. The corresponding GitHub Actions variable is read by the post-import intelligence step after the separate inventory stage. The processor checks its own persisted coverage and records failures independently of the required OHLQ import receipts. Enabling the processor requires the additive migration `20261209090000_retail_placement_shadow` on the authorized database.

An authorized reviewer with read access to a database with the shadow migration can run this command from the checkout root.

```sh
npx tsx scripts/report-retail-placement-shadow.ts --config .env.shadow-local --environment development --target placement-shadow-rehearsal --item 2806B --limit 25
```

Use the environment file and safe target label for the authorized database. The script checks `APP_ENV`, `DATABASE_ENVIRONMENT`, `DATABASE_TARGET_ID`, and `EXPECTED_DATABASE_HOST` from that file and runs the report in a read-only transaction. `--agency` filters by the official five-digit agency number. `--item` filters by an exact OHLQ code. `--limit` and `--offset` control episode pagination. The report shows the agency, SKU, episode dates and status, prior history, forecast and baseline, actual units, verified days, and outcome versions. Its aggregate counts and error metrics use all matching episodes across pages. Mean absolute error and signed bias use only completed forecasts with 60 verified stocked days and both error values. A positive signed bias means overforecasting. The output includes those metrics by prior-history classification.

## Validation boundaries

Echo's sales history extends to 2019, while jointly verified inventory and sales history covers a much shorter period. A retained sale can support prior-placement evidence but cannot supply stocked-day exposure by itself. Competitor data has a shorter retention policy, and the forecast has no cross-brand input. This release evaluates prospective episodes after initialization, so already-existing stock supplies context without producing retrospective forecasts or grades. Any future historical evaluation needs a chronological holdout, contemporaneous input evidence, and the full 60-day horizon. [Echo sales retention](echo-sales-retention.md)

The implementation is local with the shadow flag off by default. Hosted import timing and forward outcome performance are unverified. TST delivery, hosted deployment, production migration, activation, and any future use of the forecast in live ranking each require separate authorization.
