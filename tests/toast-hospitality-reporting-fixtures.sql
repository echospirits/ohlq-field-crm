-- ISOLATED LOCAL/REHEARSAL DATABASE ONLY. Never production or shared TST.
-- Requires the actual reviewed migration plus Organization. The runner must set
-- toast.rehearsal = 'isolated'. The outer exception unconditionally rolls every
-- fixture, role and grant back; assertion failures also roll back all changes.
DO $review$
DECLARE
  today date := ((CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York') - interval '4 hours')::date;
  month_start date;
  previous_month date;
  week_start date;
  year_start date;
  fixture_start date;
  expected integer;
  actual_count integer;
BEGIN
  IF current_setting('toast.rehearsal', true) IS DISTINCT FROM 'isolated' THEN
    RAISE EXCEPTION 'Toast SQL fixtures require an explicitly isolated rehearsal database';
  END IF;
  month_start := date_trunc('month', today::timestamp)::date;
  previous_month := (month_start - interval '1 month')::date;
  week_start := date_trunc('week', today::timestamp)::date;
  year_start := date_trunc('year', today::timestamp)::date;
  fixture_start := LEAST(previous_month, week_start - 7, year_start);
  BEGIN
    INSERT INTO public."Organization"
      (id, name, "displayName", slug, active, "accountStatus", "enabledStates", "updatedAt")
    VALUES
      ('org_echo_spirits', 'Echo fixture', 'Echo fixture', 'echo-toast-sql-fixture', true, 'ACTIVE', ARRAY['OH'], CURRENT_TIMESTAMP),
      ('org_toast_sql_other', 'Other fixture', 'Other fixture', 'other-toast-sql-fixture', true, 'ACTIVE', ARRAY['OH'], CURRENT_TIMESTAMP)
    ON CONFLICT (id) DO UPDATE SET active=true, "accountStatus"='ACTIVE', "enabledStates"=ARRAY['OH'];

    INSERT INTO public."ToastHospitalityVenue"
      ("organizationId", "restaurantGuid", "venueKey", "name", "timezone", "closeoutHour", "historyStart", "enabled")
    VALUES
      ('org_echo_spirits', 'toast-fixture-a', 'TOAST_SQL_FIXTURE_A', 'Fixture A', 'America/New_York', 4, previous_month, true),
      ('org_echo_spirits', 'toast-fixture-b', 'TOAST_SQL_FIXTURE_B', 'Fixture B', 'America/New_York', 4, previous_month, false),
      ('org_toast_sql_other', 'toast-fixture-a', 'TOAST_SQL_OTHER', 'Other organization', 'America/New_York', 4, previous_month, true);

    INSERT INTO public."ToastHospitalityCategory"
      ("organizationId", "restaurantGuid", "categoryGuid", "name", "sourceKind", "reportingGroup")
    VALUES
      ('org_echo_spirits', 'toast-fixture-a', 'bar-category', 'Bar', 'SALES_CATEGORY', 'BAR'),
      ('org_echo_spirits', 'toast-fixture-a', 'wine-category', 'Wine To-Go', 'SALES_CATEGORY', 'SPIRIT_SHOP'),
      ('org_echo_spirits', 'toast-fixture-a', '__SERVICE_CHARGES__', 'Service charges', 'SERVICE_CHARGES', 'OTHER'),
      ('org_echo_spirits', 'toast-fixture-a', '__CUSTOM_REFUNDS__', 'Custom refunds', 'CUSTOM_REFUNDS', 'OTHER'),
      ('org_echo_spirits', 'toast-fixture-a', '__UNCATEGORIZED__', 'No Sales Category Assigned', 'UNCATEGORIZED', 'BAR'),
      ('org_echo_spirits', 'toast-fixture-b', 'other-venue-category', 'Only B', 'SALES_CATEGORY', 'BAR'),
      ('org_toast_sql_other', 'toast-fixture-a', 'bar-category', 'External bar', 'SALES_CATEGORY', 'BAR'),
      ('org_toast_sql_other', 'toast-fixture-a', 'external-only-category', 'External only', 'SALES_CATEGORY', 'BAR');

    INSERT INTO public."ToastHospitalityDay"
      ("organizationId", "restaurantGuid", "businessDate", "orderCount", "checkCount", "guestCount",
       "grossSales", "discounts", "netBeforeRefunds", "refunds", "netSales", "serviceCharges",
       "serviceChargeRefunds", "customRefunds", "controlDifference", "unallocatedNetSales", "tax", "tips",
       "coverageStatus", "requestedAt", "fetchedAt", "sourceUpdatedAt", "requestId")
    SELECT 'org_echo_spirits', 'toast-fixture-a', fixture_start + n, 2, 3, NULL,
      150, 10, 143.5, 8.5, 135, 3.5, .5, 1, 0, 0, 10, 20,
      CASE WHEN fixture_start + n = today THEN 'PROVISIONAL' ELSE 'COMPLETE' END,
      CURRENT_TIMESTAMP - interval '2 minutes', CURRENT_TIMESTAMP - interval '1 minute',
      CURRENT_TIMESTAMP - interval '1 day', 'toast-sql-fixture:' || (fixture_start + n)::text
    FROM generate_series(0, today - fixture_start) n;

    INSERT INTO public."ToastHospitalityCategorySales"
      ("organizationId", "restaurantGuid", "businessDate", "categoryGuid", "categoryName", "quantity",
       "grossSales", "discounts", "netBeforeRefunds", "refunds", "netSales")
    SELECT 'org_echo_spirits', 'toast-fixture-a', fixture_start + n, c.category_id, c.category_name, c.quantity,
      c.gross, c.discounts, c.before_refunds, c.refunds, c.net
    FROM generate_series(0, today - fixture_start) n
    CROSS JOIN (VALUES
      ('bar-category', 'Bar', 2::numeric, 100::numeric, 10::numeric, 90::numeric, 5::numeric, 85::numeric),
      ('wine-category', 'Wine To-Go', 1::numeric, 50::numeric, 0::numeric, 50::numeric, 2::numeric, 48::numeric),
      ('__SERVICE_CHARGES__', 'Service charges', NULL::numeric, 3.5::numeric, 0::numeric, 3.5::numeric, .5::numeric, 3::numeric),
      ('__CUSTOM_REFUNDS__', 'Custom refunds', NULL::numeric, 0::numeric, 0::numeric, 0::numeric, 1::numeric, -1::numeric)
    ) c(category_id, category_name, quantity, gross, discounts, before_refunds, refunds, net);

    INSERT INTO public."ToastHospitalityDay"
      ("organizationId", "restaurantGuid", "businessDate", "orderCount", "checkCount",
       "grossSales", "discounts", "netBeforeRefunds", "refunds", "netSales", "serviceCharges",
       "serviceChargeRefunds", "customRefunds", "controlDifference", "coverageStatus", "requestedAt", "fetchedAt", "requestId")
    VALUES ('org_toast_sql_other', 'toast-fixture-a', today, 1, 1, 999, 0, 999, 0, 999, 0, 0, 0, 0,
      'PROVISIONAL', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'external-fixture');
    INSERT INTO public."ToastHospitalityCategorySales"
      ("organizationId", "restaurantGuid", "businessDate", "categoryGuid", "categoryName",
       "grossSales", "discounts", "netBeforeRefunds", "refunds", "netSales")
    VALUES ('org_toast_sql_other', 'toast-fixture-a', today, 'bar-category', 'External bar', 999, 0, 999, 0, 999);

    expected := today - month_start + 1;
    IF (SELECT "Is_Ready" AND "Is_Classified" AND "Expected_Day_Count"=expected
        AND "Acquired_Day_Count"=expected AND "Missing_Day_Count"=0
        AND "Net_Sales"=135*expected AND "Bar_Net_Sales"=85*expected
        AND "Spirit_Shop_Net_Sales"=48*expected AND "Other_Net_Sales"=2*expected
        AND "Guest_Count" IS NULL AND "Coverage_Status"='PROVISIONAL'
        AND "Reconciliation_Status"='UNVERIFIED' AND "Verified_Day_Count"=0
        AND "Data_Through"=today AND "Source_Updated_At" < "Latest_Fetched_At"
        FROM public.echo_toast_hospitality_periods
        WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'MTD totals, refunds, groups, null guests, source clocks or independent reconciliation failed';
    END IF;

    IF EXISTS (SELECT 1 FROM public.echo_toast_hospitality_periods WHERE "Venue_Key" IN ('TOAST_SQL_OTHER','TOAST_SQL_FIXTURE_B'))
      OR EXISTS (SELECT 1 FROM public.echo_toast_hospitality_category_daily WHERE "Category_Name"='External bar') THEN
      RAISE EXCEPTION 'External organization or disabled venue leaked through fixed reader scope';
    END IF;
    IF (SELECT "Period_Start"=week_start AND "Period_End"=today
        FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='WTD') IS DISTINCT FROM true
      OR (SELECT "Period_Start"=week_start-7 AND "Period_End"=week_start-1 AND "Expected_Day_Count"=7
        FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='LAST_WEEK') IS DISTINCT FROM true
      OR (SELECT "Expected_Day_Count"=today-year_start+1 FROM public.echo_toast_hospitality_periods
        WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='YTD') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Monday-Sunday or full-calendar YTD denominator failed';
    END IF;
    IF (SELECT "Month_Label"=to_char(month_start,'Mon YYYY')||' (MTD)' AND "Is_MTD"
        AND "Net_Sales"=135*expected AND "Period_End"=today
        FROM public.echo_toast_hospitality_monthly WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Month"=month_start) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Current month MTD label or value failed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.echo_toast_hospitality_category_daily
        WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Source_Kind"<>'SALES_CATEGORY' AND "Source_Category_Guid" IS NOT NULL)
      OR (SELECT count(*)=expected AND bool_and("Reporting_Group"='SPIRIT_SHOP')
        FROM public.echo_toast_hospitality_category_daily WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A'
        AND "Business_Date">=month_start AND "Category_Name"='Wine To-Go') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Reserved source identity or Wine To-Go grouping failed';
    END IF;

    -- Missing first and middle days must never look like a zero or a full total.
    BEGIN
      DELETE FROM public."ToastHospitalityDay" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=month_start;
      IF (SELECT NOT "Is_Ready" AND "Missing_Day_Count"=1 AND "Net_Sales" IS NULL AND "Data_Through" IS NULL
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true
        OR (SELECT "Is_Acquired"=false AND "Net_Sales" IS NULL AND "Order_Count" IS NULL
          FROM public.echo_toast_hospitality_daily WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Business_Date"=month_start) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Missing first day was converted to zero or a full-period total';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore first-day fixture';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;
    BEGIN
      DELETE FROM public."ToastHospitalityDay" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=previous_month+1;
      IF (SELECT NOT "Is_Ready" AND "Missing_Day_Count"=1 AND "Net_Sales" IS NULL
          AND "Data_Through"=previous_month AND "Latest_Acquired_Date"=month_start-1
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='LAST_MONTH') IS DISTINCT FROM true
        OR (SELECT "Coverage_Status"='PARTIAL' AND "Net_Sales" IS NULL
          FROM public.echo_toast_hospitality_monthly WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Month"=previous_month) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Missing middle day failed contiguous prefix or closed-month completeness';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore middle-day fixture';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    BEGIN
      DELETE FROM public."ToastHospitalityDay" WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      IF (SELECT bool_and(NOT "Is_Ready" AND "Net_Sales" IS NULL AND "Data_Through" IS NULL
          AND "Acquired_Day_Count"=0 AND "Coverage_Status"='AWAITING_DATA')
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A') IS DISTINCT FROM true
        OR NOT EXISTS (SELECT 1 FROM public.echo_toast_hospitality_monthly
          WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Is_MTD" AND "Net_Sales" IS NULL) THEN
        RAISE EXCEPTION 'Never-fetched venue lost its explicit missing state or current month';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore missing venue fixture';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;
    BEGIN
      DELETE FROM public."ToastHospitalityCategorySales" WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      UPDATE public."ToastHospitalityDay" SET "orderCount"=0, "checkCount"=0, "guestCount"=0,
        "grossSales"=0, "discounts"=0, "netBeforeRefunds"=0, "refunds"=0, "netSales"=0,
        "serviceCharges"=0, "serviceChargeRefunds"=0, "customRefunds"=0, "tax"=0, "tips"=0
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      IF (SELECT bool_and("Is_Ready" AND "Is_Classified" AND "Net_Sales"=0 AND "Bar_Net_Sales"=0
          AND "Order_Count"=0 AND "Guest_Count"=0 AND "Missing_Day_Count"=0)
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Explicit successful zero days were not distinguishable from missing data';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore zero-day fixture';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    -- Unmapped categories keep known total net but suppress incomplete group KPIs.
    BEGIN
      UPDATE public."ToastHospitalityCategory" SET "reportingGroup"='UNMAPPED'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "categoryGuid"='bar-category';
      IF (SELECT "Is_Ready" AND NOT "Is_Classified" AND "Net_Sales"=135*expected
          AND "Bar_Net_Sales" IS NULL AND "Spirit_Shop_Net_Sales" IS NULL
          AND "Unmapped_Net_Sales"=85*expected AND "Unmapped_Day_Count"=expected
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Unmapped group data masqueraded as complete BAR/SHOP totals';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore category mapping';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;
    BEGIN
      DELETE FROM public."ToastHospitalityCategorySales" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=month_start AND "categoryGuid"='wine-category';
      IF (SELECT NOT "Is_Ready" AND "Net_Sales" IS NULL AND "Unbalanced_Day_Count"=1
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'A broken category allocation remained reportable';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore category allocation';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    -- Aggregate precise amounts first; do not add independently rounded days.
    BEGIN
      UPDATE public."ToastHospitalityDay" SET "grossSales"="grossSales"+.0049,
        "netBeforeRefunds"="netBeforeRefunds"+.0049, "netSales"="netSales"+.0049
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a'
        AND "businessDate" IN (previous_month,previous_month+1);
      UPDATE public."ToastHospitalityCategorySales" SET "grossSales"="grossSales"+.0049,
        "netBeforeRefunds"="netBeforeRefunds"+.0049, "netSales"="netSales"+.0049
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a'
        AND "businessDate" IN (previous_month,previous_month+1) AND "categoryGuid"='bar-category';
      IF (SELECT "Net_Sales"=135*(month_start-previous_month)+.01
          FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='LAST_MONTH') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Period sums lost four-decimal precision before presentation';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore precision fixture';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    -- A failed replacement rolls its delete and header change back together.
    BEGIN
      DELETE FROM public."ToastHospitalityCategorySales" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=month_start;
      UPDATE public."ToastHospitalityDay" SET "grossSales"=160, "netBeforeRefunds"=153.5, "netSales"=145
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=month_start;
      INSERT INTO public."ToastHospitalityCategorySales"
        ("organizationId", "restaurantGuid", "businessDate", "categoryGuid", "categoryName",
         "grossSales", "discounts", "netBeforeRefunds", "refunds", "netSales")
      VALUES ('org_echo_spirits', 'toast-fixture-a', month_start, 'other-venue-category', 'Invalid venue join', 145, 0, 145, 0, 145);
      RAISE EXCEPTION 'Cross-venue category relation was accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    IF (SELECT "netSales"=135 FROM public."ToastHospitalityDay" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=month_start) IS DISTINCT FROM true
      OR (SELECT count(*) FROM public."ToastHospitalityCategorySales" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=month_start) <> 4 THEN
      RAISE EXCEPTION 'Failed atomic replacement did not preserve the previous day and category set';
    END IF;
    BEGIN
      INSERT INTO public."ToastHospitalityCategorySales"
        ("organizationId", "restaurantGuid", "businessDate", "categoryGuid", "categoryName",
         "grossSales", "discounts", "netBeforeRefunds", "refunds", "netSales")
      VALUES ('org_echo_spirits', 'toast-fixture-a', month_start, 'external-only-category', 'Invalid tenant join', 0, 0, 0, 0, 0);
      RAISE EXCEPTION 'Cross-organization category relation was accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;

    BEGIN
      UPDATE public."ToastHospitalityDay" SET "controlDifference"=.0001
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=today;
      RAISE EXCEPTION 'Nonzero control difference was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalityDay" SET "unallocatedNetSales"=.0001
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=today;
      RAISE EXCEPTION 'Unallocated residual was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalityDay" SET "requestedAt"="fetchedAt"+interval '1 second'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=today;
      RAISE EXCEPTION 'Invalid request/fetch clock ordering was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalityDay" SET "reconciliationStatus"='VERIFIED'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=today;
      RAISE EXCEPTION 'Report reconciliation without evidence was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalityCategory" SET "reportingGroup"='BAR'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "categoryGuid"='wine-category';
      RAISE EXCEPTION 'Wine To-Go was permitted to leave Spirit Shop';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalityVenue" SET "closeoutHour"=24
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      RAISE EXCEPTION 'Invalid closeout hour was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;

    BEGIN
      UPDATE public."ToastHospitalityDay" SET "reconciliationStatus"='VERIFIED',
        "reconciledAt"=CURRENT_TIMESTAMP, "reconciliationReference"='isolated-fixture-report'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      IF (SELECT bool_and("Reconciliation_Status"='VERIFIED') FROM public.echo_toast_hospitality_periods
          WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Independent report evidence did not propagate separately from acquisition';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore unverified acquisition';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    INSERT INTO public."ToastHospitalitySyncState"
      ("organizationId", "restaurantGuid", "lastAttemptDate", "lastAttemptAt", "lastSuccessAt", "status", "lastErrorCode")
    VALUES ('org_echo_spirits', 'toast-fixture-a', today, CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP-interval '1 minute', 'FAILED', 'TOAST_HTTP_503');
    IF (SELECT "Sync_Status"='FAILED' AND "Net_Sales"=135*expected AND "Is_Ready"
        FROM public.echo_toast_hospitality_periods WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Failure status erased or relabeled the last successful financial snapshot';
    END IF;

    IF (SELECT cardinality("pendingBusinessDates")=0 AND "pendingModifiedThroughAt" IS NULL
        FROM public."ToastHospitalitySyncState" WHERE "organizationId"='org_echo_spirits'
        AND "restaurantGuid"='toast-fixture-a') IS DISTINCT FROM true
      OR (SELECT "Pending_Business_Date_Count"=0 AND "Modified_Through_At" IS NULL
        AND "Pending_Modified_Through_At" IS NULL FROM public.echo_toast_hospitality_venue_status
        WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Pending queue defaults manufactured completed or pending source freshness';
    END IF;
    BEGIN
      UPDATE public."ToastHospitalitySyncState" SET "pendingBusinessDates"=ARRAY[today::text]
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      RAISE EXCEPTION 'Nonempty pending queue without its source-window target was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalitySyncState" SET "pendingBusinessDates"=NULL
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      RAISE EXCEPTION 'Null pending queue was accepted';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalitySyncState" SET "pendingBusinessDates"=array_fill(today::text, ARRAY[3661]),
        "pendingModifiedThroughAt"=CURRENT_TIMESTAMP
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      RAISE EXCEPTION 'Pending queue larger than 3660 business dates was accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalitySyncState" SET "pendingBusinessDates"=array_fill(today::text, ARRAY[3660]),
        "pendingModifiedThroughAt"=CURRENT_TIMESTAMP, "modifiedThroughAt"=CURRENT_TIMESTAMP-interval '1 hour'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      IF (SELECT "Pending_Business_Date_Count"=3660 AND "Modified_Through_At"=CURRENT_TIMESTAMP-interval '1 hour'
          AND "Pending_Modified_Through_At"=CURRENT_TIMESTAMP
          FROM public.echo_toast_hospitality_venue_status WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Queue boundary or completed-versus-pending watermark readback failed';
      END IF;
      UPDATE public."ToastHospitalitySyncState" SET "pendingBusinessDates"=ARRAY[]::text[]
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      IF (SELECT "Pending_Business_Date_Count"=0 AND "Modified_Through_At"=CURRENT_TIMESTAMP-interval '1 hour'
          AND "Pending_Modified_Through_At"=CURRENT_TIMESTAMP
          FROM public.echo_toast_hospitality_venue_status WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Empty queue lost the pending mandatory-current-day target or advanced its checkpoint';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore pending queue fixture';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    BEGIN
      UPDATE public."ToastHospitalityVenue" SET "historyStart"=today, "firstBusinessDate"=today
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a';
      IF (SELECT "Expected_Day_Count"=expected FROM public.echo_toast_hospitality_periods
          WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Backfill or source first-business-date floor silently shortened the calendar MTD denominator';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore history start';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;
    BEGIN
      UPDATE public."ToastHospitalityDay" SET "coverageStatus"='COMPLETE'
        WHERE "organizationId"='org_echo_spirits' AND "restaurantGuid"='toast-fixture-a' AND "businessDate"=today;
      IF (SELECT "Coverage_Status"='PROVISIONAL' FROM public.echo_toast_hospitality_daily
          WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Business_Date"=today) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Current business date was incorrectly presented as a completed day';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore current-day provisional flag';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    -- Independently fixed civil-time vectors, including DST and Monday rollover.
    IF EXISTS (
      SELECT 1 FROM (VALUES
        ('2026-03-08 07:30:00+00'::timestamptz, '2026-03-07'::date, '2026-03-02'::date),
        ('2026-03-08 08:00:00+00'::timestamptz, '2026-03-08'::date, '2026-03-02'::date),
        ('2026-11-01 06:30:00+00'::timestamptz, '2026-10-31'::date, '2026-10-26'::date),
        ('2026-11-01 09:00:00+00'::timestamptz, '2026-11-01'::date, '2026-10-26'::date),
        ('2026-12-21 08:59:00+00'::timestamptz, '2026-12-20'::date, '2026-12-14'::date),
        ('2026-12-21 09:00:00+00'::timestamptz, '2026-12-21'::date, '2026-12-21'::date),
        ('2027-01-01 08:59:00+00'::timestamptz, '2026-12-31'::date, '2026-12-28'::date)
      ) c(instant, business_date, monday)
      WHERE ((c.instant AT TIME ZONE 'America/New_York') - make_interval(hours => 4))::date <> c.business_date
        OR date_trunc('week', ((c.instant AT TIME ZONE 'America/New_York') - make_interval(hours => 4)))::date <> c.monday
    ) THEN RAISE EXCEPTION 'New York DST, closeout or Monday rollover vector failed'; END IF;

    BEGIN
      UPDATE public."Organization" SET active=false WHERE id='org_echo_spirits';
      IF EXISTS (SELECT 1 FROM public.echo_toast_hospitality_periods)
        OR EXISTS (SELECT 1 FROM public.echo_toast_hospitality_monthly)
        OR EXISTS (SELECT 1 FROM public.echo_toast_hospitality_category_daily) THEN
        RAISE EXCEPTION 'Inactive Echo organization retained reader visibility';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore active organization';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;
    BEGIN
      UPDATE public."Organization" SET "accountStatus"='SUSPENDED' WHERE id='org_echo_spirits';
      IF EXISTS (SELECT 1 FROM public.echo_toast_hospitality_venue_status) THEN
        RAISE EXCEPTION 'Suspended Echo organization retained reader visibility';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore organization status';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;
    BEGIN
      UPDATE public."Organization" SET "enabledStates"=ARRAY['KY'] WHERE id='org_echo_spirits';
      IF EXISTS (SELECT 1 FROM public.echo_toast_hospitality_daily) THEN
        RAISE EXCEPTION 'Echo organization without Ohio eligibility retained reader visibility';
      END IF;
      RAISE EXCEPTION USING ERRCODE='PZ778', MESSAGE='restore state eligibility';
    EXCEPTION WHEN SQLSTATE 'PZ778' THEN NULL; END;

    SELECT count(*) INTO actual_count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname LIKE 'echo_toast_hospitality_%' AND c.relkind='v'
      AND 'security_barrier=true'=ANY(c.reloptions);
    IF actual_count<>7 THEN RAISE EXCEPTION 'A Toast reporting view lacks its security barrier'; END IF;
    IF EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      WHERE n.nspname='public' AND (c.relname LIKE 'echo_toast_hospitality_%' OR c.relname LIKE 'ToastHospitality%')
        AND a.grantee=0
    ) THEN RAISE EXCEPTION 'PUBLIC retains a Toast relation privilege'; END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name LIKE 'echo_toast_hospitality_%'
        AND lower(column_name) IN ('leasetoken','lease_token','reconciliationreference','requestid')) THEN
      RAISE EXCEPTION 'Private operational identifiers entered a reporting view';
    END IF;

    -- This throwaway role/grant is within the rollback-only fixture, not the
    -- migration or any production reader. It exercises actual view privileges.
    CREATE ROLE toast_hospitality_fixture_reader NOLOGIN;
    GRANT USAGE ON SCHEMA public TO toast_hospitality_fixture_reader;
    GRANT SELECT ON public.echo_toast_hospitality_periods TO toast_hospitality_fixture_reader;
    SET LOCAL ROLE toast_hospitality_fixture_reader;
    IF (SELECT "Net_Sales"=135*expected FROM public.echo_toast_hospitality_periods
        WHERE "Venue_Key"='TOAST_SQL_FIXTURE_A' AND "Period_Key"='MTD') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Restricted view reader did not receive the fixed Echo aggregate';
    END IF;
    BEGIN
      PERFORM 1 FROM public."ToastHospitalityDay" LIMIT 1;
      RAISE EXCEPTION 'Restricted view reader can read the underlying table';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;

    RAISE EXCEPTION USING ERRCODE='PZ777', MESSAGE='All Toast SQL fixtures passed; roll back fixtures and role';
  EXCEPTION WHEN SQLSTATE 'PZ777' THEN
    RAISE NOTICE 'PASS: fixed tenant/venue scope, exact money, refunds/groups, coverage gaps/zeros, report evidence, atomic rollback, FK isolation, source clocks, DST/Monday/MTD, last-good snapshots, security barriers and restricted-reader privileges. All fixtures rolled back.';
  END;
END;
$review$;
