-- Monthly/product aggregate for the production Board KPIs Monthly Bottle Sales page.
-- Retain the existing Name drilldown; other historical/YTD consumers stay unchanged.
CREATE VIEW public.echo_item_sales_monthly_reporting
WITH (security_barrier = true) AS
WITH current_period AS MATERIALIZED (
  SELECT
    "Month_Start", "Retail_Bottles_MTD", "Wholesale_Bottles_MTD",
    "MTD_Data_Through", "MTD_Coverage_Status"
  FROM public.echo_item_sales_current_kpis
), current_products AS MATERIALIZED (
  SELECT
    k."Month_Start" AS "Month",
    s.brand AS "Brand",
    COALESCE(NULLIF(btrim(p.name), ''), s.brand) AS "Name",
    sum(s."retailBottlesSold")::bigint AS retail,
    sum(s."wholesaleBottlesSold")::bigint AS wholesale,
    true AS is_mtd,
    k."MTD_Data_Through" AS data_through,
    k."MTD_Coverage_Status" AS coverage_status
  FROM current_period k
  JOIN public."OhlqAnnualSalesRow" s
    ON s.vendor = 'Z90399001'
    AND s."reportDate" >= k."Month_Start"
    AND s."reportDate" <= k."MTD_Data_Through"
    AND s.brand NOT IN ('3150B', '3750B', '4359B')
  LEFT JOIN public."OhlqBrandMasterItem" p ON p."itemCode" = s.brand
  GROUP BY k."Month_Start", s.brand, p.name,
    k."MTD_Data_Through", k."MTD_Coverage_Status"
), monthly_rows AS (
  SELECT
    h."Month",
    h."Brand",
    h."Name",
    sum(h."Retail_Bottles_Sold")::bigint AS retail,
    sum(h."Wholesale_Bottles_Sold")::bigint AS wholesale,
    false AS is_mtd,
    (h."Month" + interval '1 month' - interval '1 day')::date AS data_through,
    'COMPLETE_MONTH'::text AS coverage_status
  FROM public.echo_item_sales_reporting h
  CROSS JOIN current_period k
  WHERE h."Brand" NOT IN ('3150B', '3750B', '4359B')
    AND h."Month" < k."Month_Start"
  GROUP BY h."Month", h."Brand", h."Name"

  UNION ALL

  SELECT * FROM current_products

  UNION ALL

  -- Keep the current month visible even before it has reportable product rows.
  -- NULL product identity is a month-only summary, never a fabricated product.
  -- The certified KPI contract supplies NULL for unknown and 0 for a known zero.
  SELECT
    k."Month_Start" AS "Month",
    NULL::text AS "Brand",
    NULL::text AS "Name",
    k."Retail_Bottles_MTD" AS retail,
    k."Wholesale_Bottles_MTD" AS wholesale,
    true AS is_mtd,
    k."MTD_Data_Through" AS data_through,
    k."MTD_Coverage_Status" AS coverage_status
  FROM current_period k
  WHERE NOT EXISTS (SELECT 1 FROM current_products)
)
SELECT
  m."Month",
  to_char(m."Month", 'Mon YYYY') || CASE WHEN m.is_mtd THEN ' (MTD)' ELSE '' END AS "Month_Label",
  m."Brand",
  m."Name",
  m.retail AS "Retail_Bottles_Sold",
  m.wholesale AS "Wholesale_Bottles_Sold",
  (m.retail + m.wholesale)::bigint AS "Total_Bottles_Sold",
  m.is_mtd AS "Is_MTD",
  m.data_through AS "Data_Through",
  m.coverage_status AS "Coverage_Status",
  CASE
    WHEN k."MTD_Data_Through" IS NULL
      THEN to_char(k."Month_Start", 'Mon YYYY') || ' MTD · awaiting certified sales days'
    ELSE to_char(k."Month_Start", 'Mon YYYY') || ' MTD · sales through '
      || to_char(k."MTD_Data_Through", 'Mon DD, YYYY')
  END AS "As_Of_Label"
FROM monthly_rows m
CROSS JOIN current_period k;

REVOKE ALL ON public.echo_item_sales_monthly_reporting FROM PUBLIC;
