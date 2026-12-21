-- Dedicated, tenant-owned Toast hospitality aggregates. No credentials, orders,
-- payments, guests or employees are retained. This migration grants no access.
-- Apply only this reviewed migration to the explicitly verified target.

CREATE TABLE public."ToastHospitalityVenue" (
  "organizationId" TEXT NOT NULL,
  "restaurantGuid" TEXT NOT NULL,
  "venueKey" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "timezone" TEXT NOT NULL,
  "closeoutHour" INTEGER NOT NULL,
  "historyStart" DATE NOT NULL,
  "firstBusinessDate" DATE,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ToastHospitalityVenue_pkey" PRIMARY KEY ("organizationId", "restaurantGuid"),
  CONSTRAINT "ToastHospitalityVenue_org_venue_key" UNIQUE ("organizationId", "venueKey"),
  CONSTRAINT "ToastHospitalityVenue_organization_fkey" FOREIGN KEY ("organizationId")
    REFERENCES public."Organization" (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ToastHospitalityVenue_identity_check" CHECK
    (btrim("restaurantGuid") <> '' AND btrim("venueKey") <> '' AND btrim("name") <> ''),
  -- This release supports the verified Eastern venues only. Do not silently
  -- substitute the organization timezone for restaurant configuration.
  CONSTRAINT "ToastHospitalityVenue_timezone_check" CHECK ("timezone" = 'America/New_York'),
  CONSTRAINT "ToastHospitalityVenue_closeout_check" CHECK ("closeoutHour" BETWEEN 0 AND 23)
);

CREATE TABLE public."ToastHospitalityCategory" (
  "organizationId" TEXT NOT NULL,
  "restaurantGuid" TEXT NOT NULL,
  "categoryGuid" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "sourceKind" TEXT NOT NULL DEFAULT 'SALES_CATEGORY',
  "reportingGroup" TEXT NOT NULL DEFAULT 'UNMAPPED',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ToastHospitalityCategory_pkey" PRIMARY KEY
    ("organizationId", "restaurantGuid", "categoryGuid"),
  CONSTRAINT "ToastHospitalityCategory_venue_fkey" FOREIGN KEY
    ("organizationId", "restaurantGuid") REFERENCES public."ToastHospitalityVenue"
    ("organizationId", "restaurantGuid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ToastHospitalityCategory_identity_check" CHECK
    (btrim("categoryGuid") <> '' AND btrim("name") <> ''),
  CONSTRAINT "ToastHospitalityCategory_group_check" CHECK
    ("reportingGroup" IN ('BAR', 'SPIRIT_SHOP', 'OTHER', 'UNMAPPED')),
  CONSTRAINT "ToastHospitalityCategory_source_check" CHECK (
    ("sourceKind" = 'SALES_CATEGORY' AND "categoryGuid" NOT IN
      ('__UNCATEGORIZED__', '__SERVICE_CHARGES__', '__CUSTOM_REFUNDS__'))
    OR ("sourceKind" = 'UNCATEGORIZED' AND "categoryGuid" = '__UNCATEGORIZED__')
    OR ("sourceKind" = 'SERVICE_CHARGES' AND "categoryGuid" = '__SERVICE_CHARGES__')
    OR ("sourceKind" = 'CUSTOM_REFUNDS' AND "categoryGuid" = '__CUSTOM_REFUNDS__')
  ),
  CONSTRAINT "ToastHospitalityCategory_synthetic_group_check" CHECK
    ("sourceKind" NOT IN ('SERVICE_CHARGES', 'CUSTOM_REFUNDS') OR "reportingGroup" = 'OTHER'),
  -- Owner-approved rule. Retain the source ID and name; do not rename Toast.
  CONSTRAINT "ToastHospitalityCategory_wine_to_go_check" CHECK
    (lower(btrim("name")) <> 'wine to-go' OR "reportingGroup" = 'SPIRIT_SHOP')
);

CREATE TABLE public."ToastHospitalityDay" (
  "organizationId" TEXT NOT NULL,
  "restaurantGuid" TEXT NOT NULL,
  "businessDate" DATE NOT NULL,
  "orderCount" INTEGER NOT NULL,
  "checkCount" INTEGER NOT NULL,
  "guestCount" INTEGER,
  "grossSales" NUMERIC(20,4) NOT NULL,
  "discounts" NUMERIC(20,4) NOT NULL,
  "netBeforeRefunds" NUMERIC(20,4) NOT NULL,
  "refunds" NUMERIC(20,4) NOT NULL,
  "netSales" NUMERIC(20,4) NOT NULL,
  "serviceCharges" NUMERIC(20,4) NOT NULL,
  "serviceChargeRefunds" NUMERIC(20,4) NOT NULL,
  "customRefunds" NUMERIC(20,4) NOT NULL,
  "controlDifference" NUMERIC(20,4) NOT NULL,
  "unallocatedNetSales" NUMERIC(20,4),
  "tax" NUMERIC(20,4),
  "tips" NUMERIC(20,4),
  "coverageStatus" TEXT NOT NULL,
  "reconciliationStatus" TEXT NOT NULL DEFAULT 'UNVERIFIED',
  "reconciledAt" TIMESTAMPTZ,
  "reconciliationReference" TEXT,
  "requestedAt" TIMESTAMPTZ NOT NULL,
  "fetchedAt" TIMESTAMPTZ NOT NULL,
  "sourceUpdatedAt" TIMESTAMPTZ,
  "requestId" TEXT NOT NULL,
  CONSTRAINT "ToastHospitalityDay_pkey" PRIMARY KEY
    ("organizationId", "restaurantGuid", "businessDate"),
  CONSTRAINT "ToastHospitalityDay_venue_fkey" FOREIGN KEY
    ("organizationId", "restaurantGuid") REFERENCES public."ToastHospitalityVenue"
    ("organizationId", "restaurantGuid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ToastHospitalityDay_counts_check" CHECK
    ("orderCount" >= 0 AND "checkCount" >= 0 AND ("guestCount" IS NULL OR "guestCount" >= 0)),
  CONSTRAINT "ToastHospitalityDay_amounts_check" CHECK
    ("netBeforeRefunds" = "grossSales" - "discounts" + "serviceCharges"
      AND "netSales" = "netBeforeRefunds" - "refunds"),
  CONSTRAINT "ToastHospitalityDay_controls_check" CHECK
    ("controlDifference" = 0 AND ("unallocatedNetSales" IS NULL OR "unallocatedNetSales" = 0)),
  CONSTRAINT "ToastHospitalityDay_coverage_check" CHECK
    ("coverageStatus" IN ('COMPLETE', 'PROVISIONAL')),
  CONSTRAINT "ToastHospitalityDay_reconciliation_check" CHECK (
    ("reconciliationStatus" = 'UNVERIFIED' AND "reconciledAt" IS NULL AND "reconciliationReference" IS NULL)
    OR ("reconciliationStatus" = 'VERIFIED' AND "reconciledAt" IS NOT NULL
      AND "reconciliationReference" IS NOT NULL AND btrim("reconciliationReference") <> '')
  ),
  CONSTRAINT "ToastHospitalityDay_request_check" CHECK
    (btrim("requestId") <> '' AND length("requestId") <= 200 AND "requestedAt" <= "fetchedAt")
);

CREATE TABLE public."ToastHospitalityCategorySales" (
  "organizationId" TEXT NOT NULL,
  "restaurantGuid" TEXT NOT NULL,
  "businessDate" DATE NOT NULL,
  "categoryGuid" TEXT NOT NULL,
  "categoryName" TEXT NOT NULL,
  "quantity" NUMERIC(20,4),
  "grossSales" NUMERIC(20,4) NOT NULL,
  "discounts" NUMERIC(20,4) NOT NULL,
  "netBeforeRefunds" NUMERIC(20,4) NOT NULL,
  "refunds" NUMERIC(20,4) NOT NULL,
  "netSales" NUMERIC(20,4) NOT NULL,
  CONSTRAINT "ToastHospitalityCategorySales_pkey" PRIMARY KEY
    ("organizationId", "restaurantGuid", "businessDate", "categoryGuid"),
  CONSTRAINT "ToastHospitalityCategorySales_day_fkey" FOREIGN KEY
    ("organizationId", "restaurantGuid", "businessDate") REFERENCES public."ToastHospitalityDay"
    ("organizationId", "restaurantGuid", "businessDate") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ToastHospitalityCategorySales_category_fkey" FOREIGN KEY
    ("organizationId", "restaurantGuid", "categoryGuid") REFERENCES public."ToastHospitalityCategory"
    ("organizationId", "restaurantGuid", "categoryGuid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ToastHospitalityCategorySales_name_check" CHECK (btrim("categoryName") <> ''),
  CONSTRAINT "ToastHospitalityCategorySales_amounts_check" CHECK
    ("netBeforeRefunds" = "grossSales" - "discounts" AND "netSales" = "netBeforeRefunds" - "refunds")
);

CREATE TABLE public."ToastHospitalitySyncState" (
  "organizationId" TEXT NOT NULL,
  "restaurantGuid" TEXT NOT NULL,
  "lastAttemptDate" DATE,
  "lastAttemptAt" TIMESTAMPTZ,
  "lastSuccessAt" TIMESTAMPTZ,
  "status" TEXT NOT NULL DEFAULT 'IDLE',
  "lastErrorCode" TEXT,
  "backfillCursor" DATE,
  "modifiedThroughAt" TIMESTAMPTZ,
  "pendingBusinessDates" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "pendingModifiedThroughAt" TIMESTAMPTZ,
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMPTZ,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ToastHospitalitySyncState_pkey" PRIMARY KEY ("organizationId", "restaurantGuid"),
  CONSTRAINT "ToastHospitalitySyncState_venue_fkey" FOREIGN KEY
    ("organizationId", "restaurantGuid") REFERENCES public."ToastHospitalityVenue"
    ("organizationId", "restaurantGuid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ToastHospitalitySyncState_status_check" CHECK
    ("status" IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED')),
  CONSTRAINT "ToastHospitalitySyncState_error_check" CHECK
    ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  CONSTRAINT "ToastHospitalitySyncState_pending_check" CHECK
    (cardinality("pendingBusinessDates") <= 3660
      AND (cardinality("pendingBusinessDates") = 0 OR "pendingModifiedThroughAt" IS NOT NULL)),
  CONSTRAINT "ToastHospitalitySyncState_lease_check" CHECK
    (("leaseToken" IS NULL) = ("leaseExpiresAt" IS NULL))
);

CREATE INDEX "ToastHospitalityDay_org_date_idx"
  ON public."ToastHospitalityDay" ("organizationId", "businessDate");
CREATE INDEX "ToastHospitalityCategorySales_category_date_idx"
  ON public."ToastHospitalityCategorySales"
  ("organizationId", "restaurantGuid", "categoryGuid", "businessDate");

-- The fixed organization and eligibility predicate are deliberately independent
-- of connection/session variables. Tokens, leases and raw provider errors never
-- enter reader views. A failed sync retains the last published financial rows.
CREATE VIEW public.echo_toast_hospitality_venue_status
WITH (security_barrier = true) AS
SELECT
  v."organizationId" AS "Organization_Id",
  v."restaurantGuid" AS "Restaurant_Guid",
  v."venueKey" AS "Venue_Key",
  v."name" AS "Venue_Name",
  v."timezone" AS "Timezone",
  v."closeoutHour" AS "Closeout_Hour",
  v."historyStart" AS "History_Start",
  v."firstBusinessDate" AS "First_Business_Date",
  ((CURRENT_TIMESTAMP AT TIME ZONE v."timezone")
    - make_interval(hours => v."closeoutHour"))::date AS "Current_Business_Date",
  s."lastAttemptAt" AS "Last_Attempt_At",
  s."lastSuccessAt" AS "Last_Success_At",
  s."modifiedThroughAt" AS "Modified_Through_At",
  COALESCE(cardinality(s."pendingBusinessDates"), 0) AS "Pending_Business_Date_Count",
  s."pendingModifiedThroughAt" AS "Pending_Modified_Through_At",
  COALESCE(s."status", 'IDLE') AS "Sync_Status",
  s."lastErrorCode" AS "Last_Error_Code"
FROM public."ToastHospitalityVenue" v
JOIN public."Organization" o ON o.id = v."organizationId"
LEFT JOIN public."ToastHospitalitySyncState" s
  ON s."organizationId" = v."organizationId" AND s."restaurantGuid" = v."restaurantGuid"
WHERE o.id = 'org_echo_spirits' AND o.active
  AND o."accountStatus" NOT IN ('SUSPENDED', 'CANCELLED')
  AND 'OH' = ANY(o."enabledStates") AND v."enabled";

-- Internal exact-precision relation. Calendar scaffolding makes missing days
-- explicit and keeps a late backfill start from shrinking an MTD/YTD denominator.
CREATE VIEW public.echo_toast_hospitality_daily_internal
WITH (security_barrier = true) AS
WITH venues AS (
  SELECT v.*, LEAST(
    date_trunc('month', v."History_Start"::timestamp)::date,
    date_trunc('year', v."Current_Business_Date"::timestamp)::date,
    (date_trunc('month', v."Current_Business_Date"::timestamp) - interval '1 month')::date,
    date_trunc('week', v."Current_Business_Date"::timestamp)::date - 7
  ) AS display_start
  FROM public.echo_toast_hospitality_venue_status v
), category_totals AS (
  SELECT s."organizationId", s."restaurantGuid", s."businessDate",
    sum(s."netSales") AS category_net,
    COALESCE(sum(s."netSales") FILTER (WHERE c."reportingGroup" = 'BAR'), 0) AS bar_net,
    COALESCE(sum(s."netSales") FILTER (WHERE c."reportingGroup" = 'SPIRIT_SHOP'), 0) AS shop_net,
    COALESCE(sum(s."netSales") FILTER (WHERE c."reportingGroup" = 'OTHER'), 0) AS other_net,
    COALESCE(sum(s."netSales") FILTER (WHERE c."reportingGroup" = 'UNMAPPED'), 0) AS unmapped_net,
    count(*) FILTER (WHERE c."reportingGroup" = 'UNMAPPED') AS unmapped_categories
  FROM public."ToastHospitalityCategorySales" s
  JOIN public."ToastHospitalityCategory" c
    ON c."organizationId" = s."organizationId" AND c."restaurantGuid" = s."restaurantGuid"
    AND c."categoryGuid" = s."categoryGuid"
  JOIN venues v ON v."Organization_Id" = s."organizationId"
    AND v."Restaurant_Guid" = s."restaurantGuid"
  WHERE s."businessDate" BETWEEN v.display_start AND v."Current_Business_Date"
  GROUP BY s."organizationId", s."restaurantGuid", s."businessDate"
)
SELECT
  v."Organization_Id", v."Restaurant_Guid", v."Venue_Key", v."Venue_Name",
  v."Timezone", v."Closeout_Hour", v."History_Start", v."First_Business_Date",
  v."Current_Business_Date", v."Last_Attempt_At", v."Last_Success_At", v."Sync_Status",
  v.display_start + n.day_offset AS "Business_Date",
  d."businessDate" IS NOT NULL AS "Is_Acquired",
  d."businessDate" IS NOT NULL AND d."netSales" = COALESCE(c.category_net, 0) AS "Is_Ready",
  d."businessDate" IS NOT NULL AND COALESCE(c.unmapped_categories, 0) = 0 AS "Is_Classified",
  CASE
    WHEN d."businessDate" IS NULL THEN 'MISSING'
    WHEN v.display_start + n.day_offset = v."Current_Business_Date" THEN 'PROVISIONAL'
    ELSE d."coverageStatus"
  END AS "Coverage_Status",
  COALESCE(d."reconciliationStatus", 'UNVERIFIED') AS "Reconciliation_Status",
  CASE WHEN d."businessDate" IS NULL THEN 'MISSING'
    WHEN d."netSales" = COALESCE(c.category_net, 0) THEN 'BALANCED' ELSE 'UNBALANCED'
  END AS "Allocation_Status",
  CASE WHEN d."businessDate" IS NULL THEN 'MISSING'
    WHEN COALESCE(c.unmapped_categories, 0) = 0 THEN 'MAPPED' ELSE 'UNMAPPED'
  END AS "Classification_Status",
  d."orderCount" AS "Order_Count", d."checkCount" AS "Check_Count", d."guestCount" AS "Guest_Count",
  d."grossSales" AS "Gross_Sales", d."discounts" AS "Discounts",
  d."netBeforeRefunds" AS "Net_Before_Refunds", d."refunds" AS "Refunds",
  CASE WHEN d."netSales" = COALESCE(c.category_net, 0) THEN d."netSales" END AS "Net_Sales",
  CASE WHEN d."netSales" = COALESCE(c.category_net, 0) AND COALESCE(c.unmapped_categories, 0) = 0
    THEN COALESCE(c.bar_net, 0) END AS "Bar_Net_Sales",
  CASE WHEN d."netSales" = COALESCE(c.category_net, 0) AND COALESCE(c.unmapped_categories, 0) = 0
    THEN COALESCE(c.shop_net, 0) END AS "Spirit_Shop_Net_Sales",
  CASE WHEN d."netSales" = COALESCE(c.category_net, 0) AND COALESCE(c.unmapped_categories, 0) = 0
    THEN COALESCE(c.other_net, 0) END AS "Other_Net_Sales",
  CASE WHEN d."businessDate" IS NOT NULL THEN COALESCE(c.unmapped_net, 0) END AS "Unmapped_Net_Sales",
  d."serviceCharges" AS "Service_Charges", d."serviceChargeRefunds" AS "Service_Charge_Refunds",
  d."customRefunds" AS "Custom_Refunds", d."controlDifference" AS "Control_Difference",
  d."netSales" - COALESCE(c.category_net, 0) AS "Category_Difference",
  d."tax" AS "Tax", d."tips" AS "Tips", d."fetchedAt" AS "Fetched_At",
  d."sourceUpdatedAt" AS "Source_Updated_At"
FROM venues v
CROSS JOIN LATERAL generate_series(0, v."Current_Business_Date" - v.display_start) n(day_offset)
LEFT JOIN public."ToastHospitalityDay" d ON d."organizationId" = v."Organization_Id"
  AND d."restaurantGuid" = v."Restaurant_Guid" AND d."businessDate" = v.display_start + n.day_offset
LEFT JOIN category_totals c ON c."organizationId" = d."organizationId"
  AND c."restaurantGuid" = d."restaurantGuid" AND c."businessDate" = d."businessDate";

CREATE VIEW public.echo_toast_hospitality_daily
WITH (security_barrier = true) AS
SELECT "Venue_Key", "Venue_Name", "Business_Date", "Current_Business_Date",
  "Is_Acquired", "Is_Ready", "Is_Classified", "Coverage_Status", "Reconciliation_Status",
  "Allocation_Status", "Classification_Status", "Order_Count", "Check_Count", "Guest_Count",
  round("Gross_Sales", 2)::numeric(20,2) AS "Gross_Sales",
  round("Discounts", 2)::numeric(20,2) AS "Discounts",
  round("Net_Before_Refunds", 2)::numeric(20,2) AS "Net_Before_Refunds",
  round("Refunds", 2)::numeric(20,2) AS "Refunds",
  round("Net_Sales", 2)::numeric(20,2) AS "Net_Sales",
  round("Bar_Net_Sales", 2)::numeric(20,2) AS "Bar_Net_Sales",
  round("Spirit_Shop_Net_Sales", 2)::numeric(20,2) AS "Spirit_Shop_Net_Sales",
  round("Other_Net_Sales", 2)::numeric(20,2) AS "Other_Net_Sales",
  round("Unmapped_Net_Sales", 2)::numeric(20,2) AS "Unmapped_Net_Sales",
  round("Service_Charges", 2)::numeric(20,2) AS "Service_Charges",
  round("Service_Charge_Refunds", 2)::numeric(20,2) AS "Service_Charge_Refunds",
  round("Custom_Refunds", 2)::numeric(20,2) AS "Custom_Refunds",
  round("Tax", 2)::numeric(20,2) AS "Tax", round("Tips", 2)::numeric(20,2) AS "Tips",
  "Fetched_At", "Source_Updated_At", "Last_Attempt_At", "Last_Success_At", "Sync_Status"
FROM public.echo_toast_hospitality_daily_internal;

CREATE VIEW public.echo_toast_hospitality_category_daily
WITH (security_barrier = true) AS
SELECT v."Venue_Key", v."Venue_Name", s."businessDate" AS "Business_Date",
  s."categoryGuid" AS "Category_Key",
  CASE WHEN c."sourceKind" = 'SALES_CATEGORY' THEN s."categoryGuid" END AS "Source_Category_Guid",
  s."categoryName" AS "Category_Name", c."sourceKind" AS "Source_Kind",
  c."reportingGroup" AS "Reporting_Group", s."quantity" AS "Quantity",
  round(s."grossSales", 2)::numeric(20,2) AS "Gross_Sales",
  round(s."discounts", 2)::numeric(20,2) AS "Discounts",
  round(s."netBeforeRefunds", 2)::numeric(20,2) AS "Net_Before_Refunds",
  round(s."refunds", 2)::numeric(20,2) AS "Refunds",
  round(s."netSales", 2)::numeric(20,2) AS "Net_Sales",
  CASE WHEN s."businessDate" = v."Current_Business_Date" THEN 'PROVISIONAL'
    ELSE d."coverageStatus" END AS "Coverage_Status",
  d."reconciliationStatus" AS "Reconciliation_Status", d."fetchedAt" AS "Fetched_At",
  d."sourceUpdatedAt" AS "Source_Updated_At"
FROM public.echo_toast_hospitality_venue_status v
JOIN public."ToastHospitalityDay" d ON d."organizationId" = v."Organization_Id"
  AND d."restaurantGuid" = v."Restaurant_Guid" AND d."businessDate" <= v."Current_Business_Date"
JOIN public."ToastHospitalityCategorySales" s ON s."organizationId" = d."organizationId"
  AND s."restaurantGuid" = d."restaurantGuid" AND s."businessDate" = d."businessDate"
JOIN public."ToastHospitalityCategory" c ON c."organizationId" = s."organizationId"
  AND c."restaurantGuid" = s."restaurantGuid" AND c."categoryGuid" = s."categoryGuid";

-- One aggregation contract for calendar months and current KPI periods. Full
-- monetary totals remain NULL until every expected day is ready. Data_Through
-- is a contiguous prefix, not merely the latest fetched date. A closed date
-- still marked PROVISIONAL remains provisional until reacquired after closeout.
CREATE VIEW public.echo_toast_hospitality_summary_internal
WITH (security_barrier = true) AS
WITH windows AS (
  SELECT v.*, p.period_key, p.period_start, p.period_end
  FROM public.echo_toast_hospitality_venue_status v
  CROSS JOIN LATERAL (VALUES
    ('MTD'::text, date_trunc('month', v."Current_Business_Date"::timestamp)::date, v."Current_Business_Date"),
    ('WTD'::text, date_trunc('week', v."Current_Business_Date"::timestamp)::date, v."Current_Business_Date"),
    ('LAST_WEEK'::text, date_trunc('week', v."Current_Business_Date"::timestamp)::date - 7,
      date_trunc('week', v."Current_Business_Date"::timestamp)::date - 1),
    ('LAST_MONTH'::text, (date_trunc('month', v."Current_Business_Date"::timestamp) - interval '1 month')::date,
      date_trunc('month', v."Current_Business_Date"::timestamp)::date - 1),
    ('YTD'::text, date_trunc('year', v."Current_Business_Date"::timestamp)::date, v."Current_Business_Date")
  ) p(period_key, period_start, period_end)
  UNION ALL
  SELECT v.*, 'MONTH'::text, m.month_start::date,
    LEAST((m.month_start + interval '1 month' - interval '1 day')::date, v."Current_Business_Date")
  FROM public.echo_toast_hospitality_venue_status v
  CROSS JOIN LATERAL generate_series(
    date_trunc('month', v."History_Start"::timestamp),
    date_trunc('month', v."Current_Business_Date"::timestamp), interval '1 month'
  ) m(month_start)
), summaries AS (
  SELECT w."Venue_Key", w."Venue_Name", w."Current_Business_Date", w."Last_Attempt_At",
    w."Last_Success_At", w."Sync_Status", w.period_key, w.period_start, w.period_end,
    w.period_end - w.period_start + 1 AS expected_days,
    count(*) FILTER (WHERE d."Is_Acquired")::integer AS acquired_days,
    count(*) FILTER (WHERE d."Is_Ready")::integer AS ready_days,
    count(*) FILTER (WHERE d."Coverage_Status" = 'PROVISIONAL')::integer AS provisional_days,
    count(*) FILTER (WHERE d."Reconciliation_Status" = 'VERIFIED')::integer AS verified_days,
    count(*) FILTER (WHERE d."Allocation_Status" = 'UNBALANCED')::integer AS unbalanced_days,
    count(*) FILTER (WHERE d."Classification_Status" = 'UNMAPPED')::integer AS unmapped_days,
    min(d."Business_Date") FILTER (WHERE NOT d."Is_Ready") AS first_unready,
    max(d."Business_Date") FILTER (WHERE d."Is_Acquired") AS latest_acquired,
    sum(d."Order_Count") AS orders, sum(d."Check_Count") AS checks,
    CASE WHEN count(d."Guest_Count") = w.period_end - w.period_start + 1
      THEN sum(d."Guest_Count") END AS guests,
    sum(d."Gross_Sales") AS gross, sum(d."Discounts") AS discounts,
    sum(d."Net_Before_Refunds") AS before_refunds, sum(d."Refunds") AS refunds,
    sum(d."Net_Sales") AS net, sum(d."Bar_Net_Sales") AS bar,
    sum(d."Spirit_Shop_Net_Sales") AS shop, sum(d."Other_Net_Sales") AS other,
    sum(d."Unmapped_Net_Sales") AS unmapped,
    min(d."Fetched_At") AS oldest_fetched, max(d."Fetched_At") AS latest_fetched,
    max(d."Source_Updated_At") AS source_updated
  FROM windows w
  LEFT JOIN public.echo_toast_hospitality_daily_internal d
    ON d."Organization_Id" = w."Organization_Id" AND d."Restaurant_Guid" = w."Restaurant_Guid"
    AND d."Business_Date" BETWEEN w.period_start AND w.period_end
  GROUP BY w."Venue_Key", w."Venue_Name", w."Current_Business_Date", w."Last_Attempt_At",
    w."Last_Success_At", w."Sync_Status", w.period_key, w.period_start, w.period_end
)
SELECT "Venue_Key", "Venue_Name", period_key AS "Period_Key", period_start AS "Period_Start",
  period_end AS "Period_End", "Current_Business_Date", expected_days AS "Expected_Day_Count",
  acquired_days AS "Acquired_Day_Count", expected_days - acquired_days AS "Missing_Day_Count",
  provisional_days AS "Provisional_Day_Count", verified_days AS "Verified_Day_Count",
  unbalanced_days AS "Unbalanced_Day_Count", unmapped_days AS "Unmapped_Day_Count",
  ready_days = expected_days AS "Is_Ready",
  ready_days = expected_days AND unmapped_days = 0 AS "Is_Classified",
  CASE WHEN acquired_days = 0 THEN 'AWAITING_DATA'
    WHEN ready_days <> expected_days THEN 'PARTIAL'
    WHEN provisional_days > 0 THEN 'PROVISIONAL' ELSE 'COMPLETE' END AS "Coverage_Status",
  CASE WHEN ready_days = expected_days AND verified_days = expected_days
    THEN 'VERIFIED' ELSE 'UNVERIFIED' END AS "Reconciliation_Status",
  CASE WHEN first_unready = period_start THEN NULL
    ELSE COALESCE(first_unready - 1, period_end) END AS "Data_Through",
  latest_acquired AS "Latest_Acquired_Date",
  CASE WHEN ready_days = expected_days THEN orders END AS "Order_Count",
  CASE WHEN ready_days = expected_days THEN checks END AS "Check_Count",
  CASE WHEN ready_days = expected_days THEN guests END AS "Guest_Count",
  CASE WHEN ready_days = expected_days THEN round(gross, 2)::numeric(20,2) END AS "Gross_Sales",
  CASE WHEN ready_days = expected_days THEN round(discounts, 2)::numeric(20,2) END AS "Discounts",
  CASE WHEN ready_days = expected_days THEN round(before_refunds, 2)::numeric(20,2) END AS "Net_Before_Refunds",
  CASE WHEN ready_days = expected_days THEN round(refunds, 2)::numeric(20,2) END AS "Refunds",
  CASE WHEN ready_days = expected_days THEN round(net, 2)::numeric(20,2) END AS "Net_Sales",
  CASE WHEN ready_days = expected_days AND unmapped_days = 0 THEN round(bar, 2)::numeric(20,2) END AS "Bar_Net_Sales",
  CASE WHEN ready_days = expected_days AND unmapped_days = 0 THEN round(shop, 2)::numeric(20,2) END AS "Spirit_Shop_Net_Sales",
  CASE WHEN ready_days = expected_days AND unmapped_days = 0 THEN round(other, 2)::numeric(20,2) END AS "Other_Net_Sales",
  CASE WHEN ready_days = expected_days THEN round(unmapped, 2)::numeric(20,2) END AS "Unmapped_Net_Sales",
  oldest_fetched AS "Oldest_Fetched_At", latest_fetched AS "Latest_Fetched_At",
  source_updated AS "Source_Updated_At", "Last_Attempt_At", "Last_Success_At", "Sync_Status"
FROM summaries;

CREATE VIEW public.echo_toast_hospitality_periods
WITH (security_barrier = true) AS
SELECT * FROM public.echo_toast_hospitality_summary_internal WHERE "Period_Key" <> 'MONTH';

CREATE VIEW public.echo_toast_hospitality_monthly
WITH (security_barrier = true) AS
SELECT "Venue_Key", "Venue_Name", "Period_Start" AS "Month",
  to_char("Period_Start", 'Mon YYYY') || CASE
    WHEN "Period_Start" = date_trunc('month', "Current_Business_Date"::timestamp)::date
    THEN ' (MTD)' ELSE '' END AS "Month_Label",
  "Period_Start" = date_trunc('month', "Current_Business_Date"::timestamp)::date AS "Is_MTD",
  "Period_End", "Expected_Day_Count", "Acquired_Day_Count", "Missing_Day_Count",
  "Provisional_Day_Count", "Verified_Day_Count", "Unbalanced_Day_Count", "Unmapped_Day_Count",
  "Is_Ready", "Is_Classified", "Coverage_Status", "Reconciliation_Status", "Data_Through",
  "Latest_Acquired_Date", "Order_Count", "Check_Count", "Guest_Count", "Gross_Sales",
  "Discounts", "Net_Before_Refunds", "Refunds", "Net_Sales", "Bar_Net_Sales",
  "Spirit_Shop_Net_Sales", "Other_Net_Sales", "Unmapped_Net_Sales", "Oldest_Fetched_At",
  "Latest_Fetched_At", "Source_Updated_At", "Last_Attempt_At", "Last_Success_At", "Sync_Status"
FROM public.echo_toast_hospitality_summary_internal WHERE "Period_Key" = 'MONTH';

REVOKE ALL ON public."ToastHospitalityVenue", public."ToastHospitalityCategory",
  public."ToastHospitalityDay", public."ToastHospitalityCategorySales",
  public."ToastHospitalitySyncState" FROM PUBLIC;
REVOKE ALL ON public.echo_toast_hospitality_venue_status,
  public.echo_toast_hospitality_daily_internal, public.echo_toast_hospitality_daily,
  public.echo_toast_hospitality_category_daily, public.echo_toast_hospitality_summary_internal,
  public.echo_toast_hospitality_periods, public.echo_toast_hospitality_monthly FROM PUBLIC;

-- Deliberately no GRANT. Separately review the reporting login's existing/default
-- privileges, validate the source baseline, then authorize only approved views.
