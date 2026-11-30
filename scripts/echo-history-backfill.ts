import { createHash,publicEncrypt,constants } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Prisma } from '@prisma/client';
import Papa from 'papaparse';
import { prisma } from '../lib/prisma';
import { downloadOhlqEchoSalesPairs, type OhlqAnnualSalesDownloadResult } from '../lib/ohlqAnnualSalesReport';
import { importOhlqAnnualSalesCsv, parseOhlqAnnualSalesByWholesaleCsv } from '../lib/ohlqAnnualSalesImport';

const vendor = 'Z90399001';
const end = '2020-11-07';
const start = end;
const wholesaleId = 'dea7572c-2ea4-45bb-bbbc-29600bd326cc';
let day: string | undefined;
let stage = 'target';
let report: string | undefined;
const sha = (s: Buffer) => createHash('sha256').update(Uint8Array.from(s)).digest('hex');

const daySignatures = (projection: Prisma.Sql, source: Prisma.Sql, order: Prisma.Sql, totals = Prisma.empty) => Prisma.sql`
  SELECT "reportDate", count(*)::int AS n,${totals}
    encode(sha256(convert_to(jsonb_agg(${projection} ORDER BY ${order})::text,'UTF8')),'hex') AS sha
  FROM ${source} GROUP BY "reportDate"
`;
const summarySignatures = daySignatures(Prisma.sql`jsonb_build_array(
  to_char("reportDate",'YYYY-MM-DD'),"agencyId",vendor,brand,"retailBottlesSold","wholesaleBottlesSold")`,
  Prisma.sql`(SELECT * FROM "OhlqAnnualSalesRow" WHERE vendor=${vendor} AND "reportDate" BETWEEN ${start}::date AND ${end}::date) grouped`,
  Prisma.sql`"agencyId" COLLATE "C",vendor COLLATE "C",brand COLLATE "C"`,
  Prisma.sql`sum("retailBottlesSold") AS retail, sum("wholesaleBottlesSold") AS wholesale,`);
const detailProjection = Prisma.sql`jsonb_build_array("agencyId",brand,"permitNumber","wholesaleBottlesSold")`;
const detailOrder = Prisma.sql`"agencyId" COLLATE "C",brand COLLATE "C","permitNumber" COLLATE "C"`;
const detailSignatures = daySignatures(detailProjection,
  Prisma.sql`(SELECT * FROM "OhlqAnnualSalesByWholesaleRow" WHERE vendor=${vendor} AND "reportDate" BETWEEN ${start}::date AND ${end}::date) grouped`, detailOrder);
const emptyHash = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

async function remaining() {
  return prisma.$queryRaw<{ date: string }[]>`
    WITH summary AS (${summarySignatures}), detail AS (${detailSignatures}),
    dates(day) AS (VALUES (${end}::date))
    SELECT to_char(day,'YYYY-MM-DD') AS date
    FROM dates LEFT JOIN "EchoBottleSalesDayCoverage" c ON c."reportDate"=day
    LEFT JOIN summary s ON s."reportDate"=day LEFT JOIN detail w ON w."reportDate"=day
    WHERE c."reportDate" IS NULL OR c."completedAt">now() OR c."expectedRowCount"<>coalesce(s.n,0)
      OR c."expectedRetailBottles"<>coalesce(s.retail,0)
      OR c."expectedWholesaleBottles"<>coalesce(s.wholesale,0)
      OR c."expectedFactsSha256"<>coalesce(s.sha,${emptyHash})
      OR NOT (
        (c."requestReference" LIKE 'echo-pair:%' AND split_part(c."requestReference",':',3)=coalesce(w.sha,${emptyHash}))
        OR (day BETWEEN DATE '2026-09-01' AND DATE '2026-09-30' AND c."requestReference"='echo-history:44953866117')
        OR (c."requestReference" ~ '^daily:[0-9]+$'
          AND EXISTS (SELECT 1 FROM "OhlqReportImportStatus" AS w WHERE w."reportDate"=day
            AND w."dataSource"='ANNUAL_SALES_SUMMARY_BY_WHOLESALE' AND w.status='COMPLETED'
            AND w."skippedRows"=0
            AND w."lastSuccessfulAt" BETWEEN c."completedAt" AND c."completedAt"+interval '30 minutes'))
      )
    ORDER BY day DESC`;
}


type Row = Record<string,string>;
const november = '2020-11-07';
const august = '2020-08-20';
const novemberItem = '0a1f5008a18b0933e776b82d7e8f0bc0947572600340c9d6a2b9d51bb1f7c742';
const novemberKey = '1e74b81b05f61e2dd36b4784a480637e39ffbf60e18873ef65b552ea7900dcea';
const augustKey = '83f2871758b0a587d8f92da39a20a413bd6b3ed6b57e126498c874685510f4f9';
const key = "-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAqo38I1f724I28BcX71uM\nXHNsBG1r65zYTXYzdRbVboedNsoqriGlM/lnbIYxcQrDKWAZHVQOoyq1oq922/4v\nGdzeaSpsyBqfXWxmsGb+rYl/tsp+sTzMcfm3/L+1Wod2Vn8hg66aF7A0OTtbxHWE\nE9S9AfROl6f4DYigzADwdwpxgQAFmtYZC1VL0I9EkktBo15s4Xl9EFLPfrXqFy+e\nfFhy3o1c/4W5NAvnkPowct00vi/NIL7vfPMYiqP0mK1GFJhNkntvTUL/0Ip2JY8X\nozoOQ5mUv/bNvPBgW8TqMsvM+JuObbRy0SN/JOZ4aQA1N6eftjVd0luh2Trtw7V8\nuV4h1JGGP1CtBomO4umMbygnHQaEUwyZ5FV9mQGtp8hSudlSJ5mel7yOgcyjs5IE\nsJdzxXghO69gAlbPz7hLYhel9FWVGtvBhjIaPLLr73Zvsjz4DTXkg0cE5zXuZXb4\nUnFP8PCAlYh+RHg2b9Mc508v7dPly06I+SdGi26OfYmfAgMBAAE=\n-----END PUBLIC KEY-----\n";
const id = (row: Row) => [row.Agency_Id.trim(),row.Brand.trim()];
const permitKey = (row: Row) => [...id(row),row.Permit_Number.trim()];
const digest = (value: unknown) => sha(Buffer.from(JSON.stringify(value),'utf8'));
function quantity(raw: string | undefined) {
  const n = raw?.trim();
  if (!n) return 0;
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(n)) throw Error('Invalid signed wholesale quantity.');
  const value = Number(n.replaceAll(',', ''));
  if (!Number.isSafeInteger(value) || value < -2147483648 || value > 2147483647) throw Error('Invalid signed wholesale quantity.');
  return value;
}
function dba(row: Row) {
  return row.Doing_Business_As?.trim().toUpperCase().replace(/\s+/g, ' ');
}
function trace(date: string, rows: Row[], statewide: boolean) {
  for (const row of rows) {
    const safe = {date,statewide,agency:row.Agency_Id,product:row.Brand,permit:row.Permit_Number,dba:row.Doing_Business_As,bottles:row.Wholesale_Bottles_Sold};
    const sealed = publicEncrypt({ key, oaepHash:'sha256', padding:constants.RSA_PKCS1_OAEP_PADDING }, Uint8Array.from(Buffer.from(JSON.stringify(safe))));
    console.log('SEALED_CORRECTION_EVIDENCE '+sealed.toString('base64'));
  }
}
function wholesaleRows(result: OhlqAnnualSalesDownloadResult, date: string, statewide: boolean) {
  const proof = result.echoWholesaleExport;
  const bytes = result.csvBuffer;
  if (!proof || proof.reportIdentity !== wholesaleId || proof.date !== date || result.reportDate !== date ||
      proof.verifiedEmpty || Boolean(proof.statewide) !== statewide || !bytes?.length || bytes.length !== result.sizeBytes) {
    throw Error('Invalid native wholesale source evidence.');
  }
  const input = Papa.parse(bytes.toString('utf8'), {
    header:true, skipEmptyLines:true, transformHeader:(h:string) => h.trim().replace(/^\uFEFF/,''),
  }) as { data: Row[]; errors: unknown[]; meta: { fields?: string[]; renamedHeaders?: Record<string,string> } };
  const columns = input.meta.fields ?? [];
  const required = ['Agency_Id','Brand','Permit_Number','DimVendor_VendorNumber_','Doing_Business_As','Wholesale_Bottles_Sold'];
  if (input.errors.length || Object.keys(input.meta.renamedHeaders ?? {}).length ||
      required.some(field => !columns.includes(field)) ||
      input.data.some(row => !row.DimVendor_VendorNumber_?.trim())) throw Error('Invalid wholesale CSV structure.');
  const rows = statewide ? input.data.filter(row => row.DimVendor_VendorNumber_.trim() === vendor) : input.data;
  if (rows.some(row => row.DimVendor_VendorNumber_.trim() !== vendor ||
      !row.Agency_Id?.trim() || !row.Brand?.trim() || !row.Permit_Number?.trim())) throw Error('Invalid Echo source keys.');
  for (const row of rows) quantity(row.Wholesale_Bottles_Sold);
  let approved: Row[];
  if (date === november) {
    const target = rows.filter(row => digest(id(row)) === novemberItem);
    const repeated = target.filter(row => digest(permitKey(row)) === novemberKey);
    const keep = rows.filter(row => dba(row) === 'BUSINESS COMPANY INC');
    const remove = target.filter(row => ['DBA MARKET BAR','MARKET BAR','THE MARKET BAR'].includes(dba(row) ?? ''));
    trace(date,[...new Set([...target,...keep])],statewide);
    if (repeated.length !== 2 || repeated.some(row => quantity(row.Wholesale_Bottles_Sold) !== 1) ||
        keep.length !== 2 || remove.length !== 1 || !repeated.includes(remove[0]) ||
        !repeated.some(row => keep.includes(row)) || JSON.stringify(repeated[0]) === JSON.stringify(repeated[1])) {
      throw Error('November source differs from the approved row pattern.');
    }
    approved = rows.filter(row => row !== remove[0]);
    if (digest(permitKey(keep[0])) === digest(permitKey(keep[1]))) {
      if (JSON.stringify(keep[0]) === JSON.stringify(keep[1])) throw Error('Approved rows cannot be distinguished in the source.');
      const bottles = quantity(keep[0].Wholesale_Bottles_Sold) + quantity(keep[1].Wholesale_Bottles_Sold);
      approved = approved.filter(row => row !== keep[1]).map(row => row === keep[0] ? {...row,Wholesale_Bottles_Sold:String(bottles)} : row);
    }
  } else if (date === august) {
    const target = rows.filter(row => digest(permitKey(row)) === augustKey);
    trace(date,target,statewide);
    if (target.length !== 2 || target.some(row => quantity(row.Wholesale_Bottles_Sold) !== 4)) throw Error('August source differs from the approved row pattern.');
    approved = rows.filter(row => row !== target[1]);
  } else {
    throw Error('Date is outside the approved correction scope.');
  }
  const parsed = parseOhlqAnnualSalesByWholesaleCsv(Papa.unparse(approved,{columns}),date);
  if (parsed.skippedRows || parsed.rows.length !== approved.length) throw Error('Unresolved wholesale key problems after correction.');
  return {rows:parsed.rows,csvHash:sha(bytes)};
}

async function confirmedWholesale(summary: OhlqAnnualSalesDownloadResult, wholesale: OhlqAnnualSalesDownloadResult,
  statewide: () => Promise<OhlqAnnualSalesDownloadResult>) {
  const vendorOnly = wholesaleRows(wholesale,summary.reportDate,false);
  const all = wholesaleRows(await statewide(),summary.reportDate,true);
  const canonical = (source: typeof all) => source.rows.map(r => JSON.stringify([r.agencyId,r.brand,r.permitNumber,r.wholesaleBottlesSold])).sort();
  if (JSON.stringify(canonical(vendorOnly)) !== JSON.stringify(canonical(all))) throw Error('Corrected wholesale scopes disagree.');
  return {...vendorOnly, statewideHash:all.csvHash};
}

async function attachDetail(tx: Prisma.TransactionClient, date: string, input: Awaited<ReturnType<typeof confirmedWholesale>>) {
  const when = new Date(date + 'T00:00:00Z');
  const where = { reportDate: when, vendor };
  const rows = input.rows.map(x=>({agencyId:x.agencyId,brand:x.brand,permitNumber:x.permitNumber,wholesaleBottlesSold:x.wholesaleBottlesSold}));
  const digest = (table: Prisma.Sql) => Prisma.sql`SELECT count(*)::int n,
    encode(sha256(convert_to(coalesce(jsonb_agg(${detailProjection} ORDER BY ${detailOrder})::text,'[]'),'UTF8')),'hex') sha
    FROM ${table}`;
  const [expected] = await tx.$queryRaw<{ n: number; sha: string }[]>(digest(Prisma.sql`
    jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x("agencyId" text,brand text,"permitNumber" text,"wholesaleBottlesSold" integer)`));
  await tx.ohlqAnnualSalesByWholesaleRow.deleteMany({ where });
  if (rows.length) {
    const inserted = await tx.ohlqAnnualSalesByWholesaleRow.createMany({ data: rows.map(x => ({ ...x, ...where })) });
    if (inserted.count !== rows.length) throw Error('Incomplete wholesale insert.');
  }
  const [actual] = await tx.$queryRaw<{ n: number; sha: string }[]>(digest(Prisma.sql`
    (SELECT * FROM "OhlqAnnualSalesByWholesaleRow" WHERE vendor=${vendor} AND "reportDate"=${date}::date) x`));
  if (expected.n !== actual.n || expected.sha !== actual.sha) throw Error('Persisted wholesale differs from verified source.');
  return 'echo-pair:' + process.env.GITHUB_RUN_ID + ':' + actual.sha + ':' + input.csvHash + ':user-approved-wholesale-rows:' + input.statewideHash;
}

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (process.env.GITHUB_REPOSITORY !== 'echospirits/ohlq-field-crm' ||
      process.env.APP_ENV !== 'production' || process.env.DATABASE_ENVIRONMENT !== 'production' ||
      !/^ep-proud-recipe-amosj8m9(-pooler)?\.c-5\.us-east-1\.aws\.neon\.tech$/.test(url.hostname) ||
      url.pathname !== '/neondb' || ![null,'public'].includes(url.searchParams.get('schema'))) throw Error('Invalid target.');
  const [target] = await prisma.$queryRaw<{db:string;schema:string;isPrimary:boolean}[]>`
    SELECT current_database() db,current_schema() schema,NOT pg_is_in_recovery() AS "isPrimary"`;
  if (target?.db !== 'neondb' || target.schema !== 'public' || !target.isPrimary) throw Error('Invalid database session.');
  const batch = (await remaining()).map(row => row.date);
  if (!batch.length) return;
  console.log(JSON.stringify({ repairDates: batch, missing: batch.length }));
  let committed = 0;
  let attempts = 0;

  while (committed < batch.length) {
    day = batch[committed];
    stage = 'sign-in';
    report = undefined;
    try {
      await downloadOhlqEchoSalesPairs(batch.slice(committed), {
        headless: true,
        logger: { log() {}, error() {} },
        onDiagnostic: diagnostic => {
          if (typeof diagnostic.stage === 'string') stage = diagnostic.stage;
          if (typeof diagnostic.historyReport === 'string') report = diagnostic.historyReport;
        },
      }, date => {
        day = date;
        stage = 'download';
        report = undefined;
        console.log(JSON.stringify({ starting: date }));
      }, async (summary, wholesale, statewide) => {
        stage = 'validate-summary-evidence';
        const info = summary.summaryNativeExport;
        if (!summary.csvBuffer || summary.csvBuffer.length !== summary.sizeBytes || !info || day !== summary.reportDate) {
          throw Error('Incomplete summary bytes.');
        }
        stage = 'validate-wholesale-source';
        let detail: Awaited<ReturnType<typeof confirmedWholesale>>;
        try {
          detail = await confirmedWholesale(summary,wholesale,statewide);
        } catch (error) {
          if (error instanceof Error && error.name === 'TimeoutError') throw error;
          const diagnostic = error instanceof Error && /^[A-Za-z -]+\.$/.test(error.message) ? error.message : 'Wholesale source validation rejected the correction.';
          console.error(JSON.stringify({ date:summary.reportDate, validation:diagnostic }));
          committed += 1;
          attempts = 0;
          return;
        }
        stage = 'validate-summary-and-persist';
        const result = await importOhlqAnnualSalesCsv({
          csv: summary.csvBuffer, reportDate: summary.reportDate, echoOnly: true,
          evidence: { native: info, requestReference: 'echo-pair:' + process.env.GITHUB_RUN_ID },
          pairedWholesale: async tx => {
            stage = 'persist-wholesale';
            const reference = await attachDetail(tx, summary.reportDate, detail);
            stage = 'reconcile-summary';
            return reference;
          },
        });
        committed += 1;
        attempts = 0;
        console.log(JSON.stringify({ date: summary.reportDate, summary: result.importedRows, wholesale: detail.rows.length, committed: true }));
      });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError' || ++attempts >= 3) throw error;
      console.log(JSON.stringify({ retrying: day, report, stage, attempt: attempts + 1 }));
      await delay(attempts * 15000);
    }
  }
  if ((await remaining()).length) throw Error('The corrected day did not reconcile.');
  console.log(JSON.stringify({ repairDates: batch, verifiedCorrection: true }));
}
main().catch((e:unknown)=>{
  const code=e && typeof e==='object' && 'code' in e && /^P\d{4}$/.test(String(e.code)) ? String(e.code):undefined;
  const message = e instanceof Error ? e.message : '';
  const safeErrors = [["Invalid wholesale bottle quantity","wholesale-quantity"],["Unable to parse OHLQ wholesale CSV","wholesale-csv"],["OHLQ wholesale CSV is missing","wholesale-headers"],["OHLQ wholesale CSV contains conflicting duplicate","wholesale-conflicting-keys"],["Unable to parse OHLQ CSV","summary-csv"],["OHLQ CSV is missing","summary-headers"],["Invalid signed integer in OHLQ sales summary","summary-quantity"],["Invalid integer value in OHLQ CSV","summary-quantity"]];
  const reason = /^[A-Za-z -]+\.$/.test(message) ? message : safeErrors.find(([prefix]) => message.startsWith(prefix))?.[1];
  console.error(JSON.stringify({day,report,stage,code,reason,timeout:e instanceof Error && e.name==='TimeoutError'}));
  process.exitCode=1;
}).finally(()=>prisma.$disconnect());
