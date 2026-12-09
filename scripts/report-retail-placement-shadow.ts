import { parseArgs } from 'node:util';
import { Prisma, PrismaClient } from '@prisma/client';
import { APP_ENVIRONMENTS } from '../lib/appEnvironment';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { loadEnvironmentFile } from '../lib/environmentFile';
import { RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS } from '../lib/retailPlacementShadowModel';

const horizonDays = RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS;
const usage = 'npx tsx scripts/report-retail-placement-shadow.ts --config <env-file> --environment <development|test|production> --target <database-label> [--agency <Ohio agency number>] [--item <SKU>] [--limit <1-100>] [--offset <rows>]';

type ReportGroup = {
  priorHistory: string | null;
  episodes: number;
  inProgress: number;
  completed: number;
  ended: number;
  invalidated: number;
  unscored: number;
  activeUnscored: number;
  verifiedStockedDays: number;
  fullCoverage: number;
  compared: number;
  forecastMae: number | null;
  baselineMae: number | null;
  forecastBias: number | null;
  baselineBias: number | null;
};

function readDatabaseUrl(filePath: string, environment: string, target: string) {
  const config: Record<string, string | undefined> = {};
  loadEnvironmentFile(filePath, { environment: config });
  const url = config.DATABASE_URL;
  let connection: URL | undefined;
  try {
    if (url) connection = new URL(url);
  } catch {
    throw new Error('The named environment file must contain a valid PostgreSQL DATABASE_URL.');
  }
  if (
    !url || !connection || !['postgres:', 'postgresql:'].includes(connection.protocol)
    || !connection.hostname || connection.hostname !== config.EXPECTED_DATABASE_HOST?.trim().toLowerCase()
    || config.APP_ENV !== environment || config.DATABASE_ENVIRONMENT !== environment
    || config.DATABASE_TARGET_ID !== target
  ) {
    throw new Error('The named environment file must match the requested environment and database label and identify the expected PostgreSQL host.');
  }
  return url;
}

async function readReport(db: PrismaClient, { agency, item, limit, offset }: {
  agency?: string;
  item?: string;
  limit: number;
  offset: number;
}) {
  const organizationId = ECHO_ORGANIZATION_ID;
  const where = {
    organizationId,
    agency: { state: 'OH', ...(agency ? { agencyId: agency } : {}) },
    ...(item ? { itemCode: item } : {}),
  };
  const byAgency = agency ? Prisma.sql`AND a."agencyId" = ${agency}` : Prisma.empty;
  const byItem = item ? Prisma.sql`AND e."itemCode" = ${item}` : Prisma.empty;
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const groups = await tx.$queryRaw<ReportGroup[]>`
      WITH episodes AS (
        SELECT e."priorHistory", e.status, e."endedOn", e."eligibleDays",
          e."forecastError", e."baselineError", (
          e.status = 'COMPLETED' AND e."eligibleDays" = ${horizonDays}
          AND e."forecastError" IS NOT NULL AND e."baselineError" IS NOT NULL
        ) AS compared
        FROM "RetailPlacementShadowEpisode" e
        JOIN "Agency" a ON a.id = e."agencyId" AND a.state = 'OH'
        WHERE e."organizationId" = ${organizationId} ${byAgency} ${byItem}
      )
      SELECT "priorHistory",
        COUNT(*)::integer AS episodes,
        (COUNT(*) FILTER (WHERE status = 'IN_PROGRESS'))::integer AS "inProgress",
        (COUNT(*) FILTER (WHERE status = 'COMPLETED'))::integer AS completed,
        (COUNT(*) FILTER (WHERE status = 'ENDED'))::integer AS ended,
        (COUNT(*) FILTER (WHERE status = 'INVALIDATED'))::integer AS invalidated,
        (COUNT(*) FILTER (WHERE status = 'UNSCORED'))::integer AS unscored,
        (COUNT(*) FILTER (WHERE status = 'UNSCORED' AND "endedOn" IS NULL))::integer AS "activeUnscored",
        COALESCE(SUM("eligibleDays") FILTER (WHERE status <> 'INVALIDATED'), 0)::double precision AS "verifiedStockedDays",
        (COUNT(*) FILTER (WHERE status <> 'INVALIDATED' AND "eligibleDays" = ${horizonDays}))::integer AS "fullCoverage",
        (COUNT(*) FILTER (WHERE compared))::integer AS compared,
        AVG(ABS("forecastError")) FILTER (WHERE compared) AS "forecastMae",
        AVG(ABS("baselineError")) FILTER (WHERE compared) AS "baselineMae",
        AVG("forecastError") FILTER (WHERE compared) AS "forecastBias",
        AVG("baselineError") FILTER (WHERE compared) AS "baselineBias"
      FROM episodes
      GROUP BY GROUPING SETS ((), ("priorHistory"))
      ORDER BY GROUPING("priorHistory") DESC, "priorHistory"`;
    const episodes = await tx.retailPlacementShadowEpisode.findMany({
      where,
      orderBy: [{ startedOn: 'desc' }, { id: 'asc' }],
      skip: offset,
      take: limit + 1,
      select: {
        id: true, itemCode: true, detectedOn: true, startedOn: true, endedOn: true,
        priorHistory: true, status: true, unscoredReason: true,
        eligibleDays: true, actualBottles: true, gradedOn: true,
        firstCountedOn: true, lastCountedOn: true, outcomeVersion: true,
        forecastError: true, baselineError: true, coverage: true, outcomeHistory: true,
        agency: { select: { agencyId: true, name: true, city: true } },
        forecast: { select: {
          id: true, issuedOn: true, madeAt: true, dataCutoff: true, modelVersion: true,
          expectedBottles: true, baselineBottles: true, status: true, evidence: true,
        } },
      },
    });
    return {
      organizationId,
      horizonDays,
      errorDirection: 'Predicted minus actual net retail bottles. Positive bias means overforecasting.',
      comparisonCohort: `Completed episodes with ${horizonDays} verified stocked days and both forecast and baseline errors`,
      filters: { agency, item },
      total: groups[0],
      byPriorHistory: groups.slice(1),
      pagination: { offset, limit, hasMore: episodes.length > limit },
      episodes: episodes.slice(0, limit),
    };
  }, { isolationLevel: 'RepeatableRead', maxWait: 5_000, timeout: 60_000 });
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      config: { type: 'string' },
      environment: { type: 'string' },
      target: { type: 'string' },
      agency: { type: 'string' },
      item: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const environment = APP_ENVIRONMENTS.find(value => value === values.environment);
  if (!environment || !values.config || !values.target) {
    throw new Error('Pass an explicit environment, environment file and database target label. Use --help for the command.');
  }
  const agency = values.agency?.trim();
  const item = values.item?.trim().toUpperCase();
  if (agency !== undefined && !/^\d{5}$/.test(agency)) throw new Error('Use a five-digit Ohio agency number.');
  if (item !== undefined && !/^[A-Z0-9-]{1,24}$/.test(item)) throw new Error('Use the exact OHLQ item code.');
  const rawLimit = values.limit ?? '25';
  const rawOffset = values.offset ?? '0';
  const limit = Number(rawLimit);
  const offset = Number(rawOffset);
  if (!/^\d+$/.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Page limit must be an integer from 1 to 100.');
  }
  if (!/^\d+$/.test(rawOffset) || !Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
    throw new Error('Page offset must be an integer from 0 to 1000000.');
  }

  const db = new PrismaClient({ datasourceUrl: readDatabaseUrl(values.config, environment, values.target) });
  try {
    const result = await readReport(db, { agency, item, limit, offset });
    console.log(JSON.stringify({ environment, databaseTarget: values.target, ...result }, null, 2));
  } catch {
    // Connection failures can contain database credentials in raw diagnostics.
    throw new Error('Unable to read Placement shadow results. Check the selected database connection and shadow tables.');
  } finally {
    await db.$disconnect();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Unable to generate the Placement shadow report.');
  process.exitCode = 1;
});
