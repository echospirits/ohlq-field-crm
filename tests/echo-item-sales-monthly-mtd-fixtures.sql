-- ISOLATED PRODUCTION-DERIVED REHEARSAL BRANCH ONLY. Never production/main.
-- Tests the actual installed view, with a statement-local rollback block.
-- Every fixture mutation is unconditionally rolled back by the caught PZ777
-- exception after all checks pass. A failed assertion also rolls back the block.
-- Run at least on day 3 of an Eastern calendar month; today is not overridden.
DO $review$
DECLARE
  month_start date := date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date;
  today date := (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date;
  first_receipt public."EchoBottleSalesDayCoverage"%ROWTYPE;
  second_receipt public."EchoBottleSalesDayCoverage"%ROWTYPE;
  first_fingerprint text;
  second_fingerprint text;
  excluded_fingerprint text;
  empty_fingerprint text := '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
BEGIN
  IF today < month_start + 2 THEN
    RAISE EXCEPTION 'These focused fixtures require at least two closed current-month days';
  END IF;
  BEGIN
    -- Preserve every historical month/product amount and label grouping.
    IF EXISTS (
      WITH expected AS MATERIALIZED (
        SELECT "Month", "Brand", "Name", sum("Retail_Bottles_Sold")::bigint retail,
          sum("Wholesale_Bottles_Sold")::bigint wholesale
        FROM public.echo_item_sales_reporting
        WHERE "Brand" NOT IN ('3150B','3750B','4359B')
        GROUP BY "Month", "Brand", "Name"
      ), actual AS MATERIALIZED (
        SELECT "Month", "Brand", "Name", "Retail_Bottles_Sold" retail,
          "Wholesale_Bottles_Sold" wholesale
        FROM public.echo_item_sales_monthly_reporting WHERE NOT "Is_MTD"
      )
      (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual)
      UNION ALL
      (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
    ) THEN
      RAISE EXCEPTION 'Historical month/product rows changed';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.echo_item_sales_current_kpis k
      CROSS JOIN LATERAL (
        SELECT sum("Retail_Bottles_Sold") retail, sum("Wholesale_Bottles_Sold") wholesale,
          min("Data_Through") through_date
        FROM public.echo_item_sales_monthly_reporting WHERE "Is_MTD"
      ) m
      WHERE m.retail IS DISTINCT FROM k."Retail_Bottles_MTD"
        OR m.wholesale IS DISTINCT FROM k."Wholesale_Bottles_MTD"
        OR m.through_date IS DISTINCT FROM k."MTD_Data_Through"
    ) THEN
      RAISE EXCEPTION 'Live MTD view does not reconcile to current KPI contract';
    END IF;

    DELETE FROM public."OhlqAnnualSalesRow"
      WHERE vendor='Z90399001' AND "reportDate">=month_start AND "reportDate"<today;
    DELETE FROM public."EchoBottleSalesDayCoverage"
      WHERE "reportDate">=month_start AND "reportDate"<today;
    UPDATE public."Organization"
      SET active=true, "accountStatus"='ACTIVE', "enabledStates"=ARRAY['OH']
      WHERE id='org_echo_spirits';

    INSERT INTO public."OhlqAnnualSalesRow"
      ("reportDate", "agencyId", vendor, brand, "retailBottlesSold", "wholesaleBottlesSold")
    VALUES
      (month_start, 'ECHO_MONTHLY_FIXTURE_AGENCY', 'Z90399001', '3150B', 50, 60),
      (month_start, 'ECHO_MONTHLY_FIXTURE_AGENCY', 'Z90399001', 'ECHO_MTD_FIXTURE_A', 10, 20),
      (month_start, 'ECHO_MONTHLY_FIXTURE_AGENCY', 'Z90399001', 'ECHO_MTD_FIXTURE_B', -2, -3),
      (month_start+1, 'ECHO_MONTHLY_FIXTURE_AGENCY', 'Z90399001', 'ECHO_MTD_FIXTURE_A', -1, -4),
      (month_start+1, 'ECHO_MONTHLY_FIXTURE_AGENCY', 'Z90399001', 'ECHO_MTD_FIXTURE_B', 0, 0),
      (month_start, 'ECHO_MONTHLY_FIXTURE_AGENCY', 'MONTHLY_REVIEW_OTHER_VENDOR', 'ECHO_MTD_FIXTURE_A', 9999, 9999);

    -- Fixed input vectors, independently serialized in protocol order. Do not
    -- obtain receipt fingerprints by querying the view under test.
    first_fingerprint := encode(sha256(convert_to(format(
      '[["%s", "ECHO_MONTHLY_FIXTURE_AGENCY", "Z90399001", "3150B", 50, 60], ["%s", "ECHO_MONTHLY_FIXTURE_AGENCY", "Z90399001", "ECHO_MTD_FIXTURE_A", 10, 20], ["%s", "ECHO_MONTHLY_FIXTURE_AGENCY", "Z90399001", "ECHO_MTD_FIXTURE_B", -2, -3]]',
      to_char(month_start,'YYYY-MM-DD'),to_char(month_start,'YYYY-MM-DD'),to_char(month_start,'YYYY-MM-DD')), 'UTF8')), 'hex');
    second_fingerprint := encode(sha256(convert_to(format(
      '[["%s", "ECHO_MONTHLY_FIXTURE_AGENCY", "Z90399001", "ECHO_MTD_FIXTURE_A", -1, -4], ["%s", "ECHO_MONTHLY_FIXTURE_AGENCY", "Z90399001", "ECHO_MTD_FIXTURE_B", 0, 0]]',
      to_char(month_start+1,'YYYY-MM-DD'),to_char(month_start+1,'YYYY-MM-DD')), 'UTF8')), 'hex');
    excluded_fingerprint := encode(sha256(convert_to(format(
      '[["%s", "ECHO_MONTHLY_FIXTURE_AGENCY", "Z90399001", "3150B", 50, 60]]',
      to_char(month_start,'YYYY-MM-DD')), 'UTF8')), 'hex');

    INSERT INTO public."EchoBottleSalesDayCoverage"
    SELECT d::date,'Z90399001','9781fc23-73de-4ee8-b0b8-77ae6f9b7c4e','VENDOR_FILTERED',
      d::date,d::date,'synthetic-monthly-review:'||to_char(d,'YYYY-MM-DD'),
      repeat('a',64),1000::bigint,
      CASE d::date WHEN month_start THEN 3 WHEN month_start+1 THEN 2 ELSE 0 END,
      0,true,NULL::timestamptz,date_trunc('milliseconds',CURRENT_TIMESTAMP),
      CASE d::date WHEN month_start THEN 3 WHEN month_start+1 THEN 2 ELSE 0 END,
      CASE d::date WHEN month_start THEN 58 WHEN month_start+1 THEN -1 ELSE 0 END::bigint,
      CASE d::date WHEN month_start THEN 77 WHEN month_start+1 THEN -4 ELSE 0 END::bigint,
      CASE d::date WHEN month_start THEN first_fingerprint WHEN month_start+1 THEN second_fingerprint ELSE empty_fingerprint END
    FROM generate_series(month_start,today-1,interval '1 day') d;

    IF (SELECT count(*)=2 AND sum("Retail_Bottles_Sold")=7
        AND sum("Wholesale_Bottles_Sold")=13 AND sum("Total_Bottles_Sold")=20
        AND bool_and("Data_Through"=today-1)
        AND bool_and("Month_Label"=to_char(month_start,'Mon YYYY')||' (MTD)')
        AND bool_and("Name"="Brand")
        AND bool_and("Brand" NOT IN ('3150B','3750B','4359B'))
        FROM public.echo_item_sales_monthly_reporting WHERE "Is_MTD") IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Signed products, vendor/exclusion scope, name fallback or MTD label failed';
    END IF;

    SELECT * INTO first_receipt FROM public."EchoBottleSalesDayCoverage" WHERE "reportDate"=month_start;
    SELECT * INTO second_receipt FROM public."EchoBottleSalesDayCoverage" WHERE "reportDate"=month_start+1;
    DELETE FROM public."EchoBottleSalesDayCoverage" WHERE "reportDate"=month_start;
    IF (SELECT count(*)=1 AND bool_and("Brand" IS NULL AND "Name" IS NULL
          AND "Retail_Bottles_Sold" IS NULL AND "Wholesale_Bottles_Sold" IS NULL
          AND "Total_Bottles_Sold" IS NULL AND "Data_Through" IS NULL
          AND "Coverage_Status"='AWAITING_CERTIFIED_DAYS'
          AND "As_Of_Label" LIKE '%awaiting certified sales days')
        FROM public.echo_item_sales_monthly_reporting WHERE "Is_MTD") IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Missing first day must produce one unknown month summary without product identity';
    END IF;

    INSERT INTO public."EchoBottleSalesDayCoverage" SELECT first_receipt.*;
    DELETE FROM public."EchoBottleSalesDayCoverage" WHERE "reportDate"=month_start+1;
    IF (SELECT count(*)=2 AND sum("Retail_Bottles_Sold")=8
        AND sum("Wholesale_Bottles_Sold")=17 AND bool_and("Data_Through"=month_start)
        FROM public.echo_item_sales_monthly_reporting WHERE "Is_MTD") IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Missing middle day must stop all product amounts at the contiguous certified cutoff';
    END IF;

    INSERT INTO public."EchoBottleSalesDayCoverage" SELECT second_receipt.*;
    DELETE FROM public."OhlqAnnualSalesRow" WHERE vendor='Z90399001'
      AND "reportDate">=month_start AND "reportDate"<today AND brand<>'3150B';
    UPDATE public."EchoBottleSalesDayCoverage" SET
      "sourceRowCount"=CASE WHEN "reportDate"=month_start THEN 1 ELSE 0 END,
      "expectedRowCount"=CASE WHEN "reportDate"=month_start THEN 1 ELSE 0 END,
      "expectedRetailBottles"=CASE WHEN "reportDate"=month_start THEN 50 ELSE 0 END,
      "expectedWholesaleBottles"=CASE WHEN "reportDate"=month_start THEN 60 ELSE 0 END,
      "expectedFactsSha256"=CASE WHEN "reportDate"=month_start THEN excluded_fingerprint ELSE empty_fingerprint END
      WHERE "reportDate">=month_start AND "reportDate"<today;
    IF (SELECT count(*)=1 AND bool_and("Brand" IS NULL AND "Name" IS NULL
          AND "Retail_Bottles_Sold"=0 AND "Wholesale_Bottles_Sold"=0
          AND "Total_Bottles_Sold"=0 AND "Data_Through"=today-1
          AND "Coverage_Status"='READY_THROUGH_YESTERDAY')
        FROM public.echo_item_sales_monthly_reporting WHERE "Is_MTD") IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Certified excluded-only month must retain one known-zero summary';
    END IF;

    DELETE FROM public."OhlqAnnualSalesRow" WHERE vendor='Z90399001'
      AND "reportDate">=month_start AND "reportDate"<today;
    UPDATE public."EchoBottleSalesDayCoverage" SET "sourceRowCount"=0,"expectedRowCount"=0,
      "expectedRetailBottles"=0,"expectedWholesaleBottles"=0,"expectedFactsSha256"=empty_fingerprint
      WHERE "reportDate">=month_start AND "reportDate"<today;
    IF (SELECT count(*)=1 AND bool_and("Brand" IS NULL AND "Name" IS NULL
          AND "Retail_Bottles_Sold"=0 AND "Wholesale_Bottles_Sold"=0
          AND "Total_Bottles_Sold"=0 AND "Data_Through"=today-1)
        FROM public.echo_item_sales_monthly_reporting WHERE "Is_MTD") IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Certified empty month must be distinguishable from missing coverage';
    END IF;

    UPDATE public."Organization" SET active=false WHERE id='org_echo_spirits';
    IF EXISTS (SELECT 1 FROM public.echo_item_sales_monthly_reporting) THEN
      RAISE EXCEPTION 'Disabled organization must hide all monthly rows including sentinel';
    END IF;

    RAISE EXCEPTION USING ERRCODE='PZ777', MESSAGE='All monthly MTD focused fixtures passed; roll back fixture changes';
  EXCEPTION WHEN SQLSTATE 'PZ777' THEN
    RAISE NOTICE 'PASS: historical product parity; live KPI parity; signed/excluded/vendor/fallback products; missing first day; missing middle day; excluded-only zero; empty zero; tenant gate. Fixture changes rolled back.';
  END;
END;
$review$;
