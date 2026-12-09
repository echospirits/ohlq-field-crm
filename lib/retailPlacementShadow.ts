import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient, type RetailPlacementShadowEpisode } from '@prisma/client';
import { assertEchoOrganization } from './echoAccess';
import { prisma } from './prisma';
import { retailPlacementPairKey } from './retailPlacementSales';
import {
  buildRetailPlacementShadowForecast,
  gradeRetailPlacementShadowEpisode,
  pickRetailPlacementShadowForecast,
  RETAIL_PLACEMENT_SHADOW_MODEL_VERSION,
  type RetailPlacementShadowStockedRate,
} from './retailPlacementShadowModel';
import {
  loadRetailPlacementShadowSources,
  type RetailPlacementShadowPairKey,
  type RetailPlacementShadowSourcePair,
  type RetailPlacementShadowSources,
} from './retailPlacementShadowSources';

const RELIST_GAP_DAYS = 28;
const BASELINE_WINDOW_DAYS = 90;
const BATCH_SIZE = 500;
const dateOnly = (date: string) => new Date(`${date}T00:00:00.000Z`);
const dayText = (date: Date) => date.toISOString().slice(0, 10);
const shift = (day: string, offset: number) => dayText(new Date(dateOnly(day).getTime() + offset * 86_400_000));
const keyFor = ({ agencyId, itemCode }: RetailPlacementShadowPairKey) => retailPlacementPairKey(agencyId, itemCode);

type Db = Prisma.TransactionClient;
type Observation = Prisma.RetailPlacementShadowObservationGetPayload<Record<never, never>>;
type Period = {
  startedOn: string;
  endedOn: string | null;
  priorHistory: 'FIRST_OBSERVED' | 'KNOWN_REPLACEMENT' | 'PRIOR_HISTORY_UNKNOWN';
  track: boolean;
};
export type ShadowInventoryDay = {
  date: string;
  inventoryCertified: boolean;
  itemInScope: boolean;
  listed: boolean;
  onHand: number | null;
};

/** A current listing with zero stock is still a listing. Only verified absence can end a placement. */
export function detectRetailPlacementShadowPeriods(
  days: readonly ShadowInventoryDay[],
  initializedThrough: string,
  firstHistoricalSale: string | null,
): Period[] {
  const periods: Period[] = [];
  let active: Period | undefined;
  let previous: string | undefined;
  let absenceStart: string | undefined;
  let absenceDays = 0;
  let knownPreviouslyStocked = false;
  let listedAtInitialization = false;
  let absenceBeforeListing = 0;
  let confirmedRelistGap = false;
  for (const day of days) {
    if (!day.inventoryCertified || !day.itemInScope || (previous && shift(previous, 1) !== day.date)) {
      absenceStart = undefined;
      absenceDays = 0;
    }
    previous = day.date;
    if (!day.inventoryCertified || !day.itemInScope) continue;
    if (!day.listed) {
      absenceStart ??= day.date;
      absenceDays++;
      if (absenceDays === RELIST_GAP_DAYS) {
        if (active) active.endedOn = shift(absenceStart, -1);
        active = undefined;
        listedAtInitialization = false;
        confirmedRelistGap = true;
      }
      continue;
    }
    if (absenceDays) absenceBeforeListing = absenceDays;
    absenceDays = 0;
    absenceStart = undefined;
    if (day.date <= initializedThrough) listedAtInitialization = true;
    if (day.onHand === null || day.onHand <= 0 || active) continue;

    const past = knownPreviouslyStocked || (firstHistoricalSale !== null && firstHistoricalSale < day.date);
    const priorHistory = past && confirmedRelistGap ? 'KNOWN_REPLACEMENT'
      : !past && absenceBeforeListing > 0 ? 'FIRST_OBSERVED' : 'PRIOR_HISTORY_UNKNOWN';
    active = {
      startedOn: day.date,
      endedOn: null,
      priorHistory,
      track: day.date > initializedThrough && !listedAtInitialization,
    };
    periods.push(active);
    knownPreviouslyStocked = true;
    absenceBeforeListing = 0;
    confirmedRelistGap = false;
  }
  return periods;
}

async function reconcileCertifiedDays(db: Db, organizationId: string, sources: RetailPlacementShadowSources, checkedAt: Date) {
  const byDay = new Map(sources.coverage.map((row) => [row.date, row]));
  const saved = await db.retailPlacementShadowDay.findMany({
    where: { organizationId, reportDate: { gte: dateOnly(sources.windowStart), lte: dateOnly(sources.asOfDate) } },
  });
  const savedByDay = new Map(saved.map((row) => [dayText(row.reportDate), row]));
  const changed = new Set<string>();
  // Revoke a certificate when an observed receipt or snapshot no longer reconciles.
  for (const date of new Set([...sources.observedInventoryDates, ...savedByDay.keys()])) {
    const observed = byDay.get(date);
    const prior = savedByDay.get(date);
    const data = {
      inventoryRevision: observed?.inventoryRevision ?? null,
      echoRevision: observed?.echoRevision ?? null,
      statewideRevision: observed?.statewideRevision ?? null,
      inventoryItemCodes: [...(observed?.inventoryItemCodes ?? [])].sort(),
    };
    if (prior && data.inventoryRevision === prior.inventoryRevision && data.echoRevision === prior.echoRevision
      && data.statewideRevision === prior.statewideRevision
      && data.inventoryItemCodes.join(',') === prior.inventoryItemCodes.join(',')) continue;
    const reportDate = dateOnly(date);
    await db.retailPlacementShadowDay.upsert({
      where: { organizationId_reportDate: { organizationId, reportDate } },
      create: { organizationId, reportDate, ...data, checkedAt }, update: { ...data, checkedAt },
    });
    changed.add(date);
  }
  if (!changed.size) return 0;
  await db.retailPlacementShadowObservation.deleteMany({
    where: { organizationId, reportDate: { in: [...changed].map(dateOnly) } },
  });
  const replacement = sources.observations.filter((row) => changed.has(row.date)).map((row) => ({
    organizationId, reportDate: dateOnly(row.date), agencyId: row.agencyId, itemCode: row.itemCode,
    onHand: row.onHand, netRetailBottles: row.netRetailBottles,
  }));
  for (let i = 0; i < replacement.length; i += BATCH_SIZE) {
    await db.retailPlacementShadowObservation.createMany({ data: replacement.slice(i, i + BATCH_SIZE) });
  }
  return changed.size;
}

/** Remember checked receipt changes beyond the daily window without rebuilding the older forecast. */
async function reconcileOlderCorrections(
  db: Db, organizationId: string, windowStart: string, initializedThrough: Date,
  retainedPairs: readonly RetailPlacementShadowPairKey[], checkedAt: Date,
) {
  const older = await db.$queryRaw<{ date: Date }[]>`
    WITH dates AS (
      SELECT "reportDate" AS date FROM "RetailPlacementShadowDay"
      WHERE "organizationId" = ${organizationId} AND "reportDate" < ${dateOnly(windowStart)}::date
      UNION
      SELECT "reportDate" FROM "OhlqTenantInventoryImportStatus"
      WHERE "organizationId" = ${organizationId} AND "reportDate" > ${initializedThrough}::date
        AND "reportDate" < ${dateOnly(windowStart)}::date
    )
    SELECT dates.date
    FROM dates
    LEFT JOIN "RetailPlacementShadowDay" day ON day."organizationId" = ${organizationId}
      AND day."reportDate" = dates.date
    LEFT JOIN "OhlqTenantInventoryImportStatus" inv ON inv."organizationId" = ${organizationId}
      AND inv."reportDate" = dates.date
    LEFT JOIN "EchoBottleSalesDayCoverage" echo ON echo."reportDate" = dates.date
    LEFT JOIN "OhlqReportImportStatus" state ON state."reportDate" = dates.date
      AND state."dataSource" = 'ANNUAL_SALES_SUMMARY'
    WHERE (
      day."reportDate" IS NULL
      OR inv."updatedAt" > day."checkedAt" OR (echo."completedAt" AT TIME ZONE 'UTC') > day."checkedAt"
      OR (echo."reportDate" IS NULL AND day."inventoryRevision" IS NOT NULL AND state."updatedAt" > day."checkedAt")
      OR (day."inventoryRevision" IS NOT NULL AND inv."reportDate" IS NULL)
      OR (day."echoRevision" IS NOT NULL AND echo."reportDate" IS NULL)
      OR (day."statewideRevision" IS NOT NULL AND state."reportDate" IS NULL)
    )
    ORDER BY dates.date
    LIMIT 8
  `;
  let changed = 0;
  for (const { date } of older) {
    const source = await loadRetailPlacementShadowSources({ organizationId, asOfDate: date, windowDays: 1, db, retainedPairs });
    const reconciled = await reconcileCertifiedDays(db, organizationId, source, checkedAt);
    changed += reconciled;
    if (!reconciled) {
      await db.retailPlacementShadowDay.updateMany({ where: { organizationId, reportDate: date }, data: { checkedAt } });
    }
  }
  return changed;
}

function accumulate(rates: Map<string, RetailPlacementShadowStockedRate>, key: string, bottles: number) {
  const rate = rates.get(key) ?? { bottles: 0, stockedDays: 0 };
  rate.bottles += bottles;
  rate.stockedDays++;
  rates.set(key, rate);
}

async function saveForecasts(db: Db, organizationId: string, source: RetailPlacementShadowSources, now: Date) {
  const inventoryThrough = source.inventoryAsOfDate;
  if (inventoryThrough === null || inventoryThrough > dayText(now)) return 0;
  const inventoryRevision = source.coverage.find((day) => day.date === inventoryThrough)?.inventoryRevision ?? null;
  const covered = source.coverage.filter((day) => day.retailRevision !== null && day.date <= inventoryThrough);
  const retailThrough = covered.map((day) => day.date).sort().at(-1) ?? null;
  const baselineFrom = retailThrough ? shift(retailThrough, 1 - BASELINE_WINDOW_DAYS) : null;
  const baselineCoveredReportDays = baselineFrom ? covered.filter((date) => date.date >= baselineFrom).length : 0;
  const statewide = new Map<string, RetailPlacementShadowStockedRate>();
  const store = new Map<string, RetailPlacementShadowStockedRate>();
  const currentlyListed = new Set<string>();
  for (const row of source.observations) {
    if (row.date === inventoryThrough) currentlyListed.add(keyFor(row));
    if (row.netRetailBottles === null || row.onHand === null || row.onHand <= 0) continue;
    accumulate(store, keyFor(row), row.netRetailBottles);
    if (baselineFrom && row.date >= baselineFrom) accumulate(statewide, row.itemCode, row.netRetailBottles);
  }
  const issuedOn = dateOnly(dayText(now));
  const data = source.pairs.filter((row) => row.forecastEligible && !currentlyListed.has(keyFor(row))).map((row) => {
    const prediction = buildRetailPlacementShadowForecast({ statewide: statewide.get(row.itemCode), store: store.get(keyFor(row)) });
    return {
      organizationId, agencyId: row.agencyId, itemCode: row.itemCode, issuedOn, madeAt: now,
      dataCutoff: dateOnly(inventoryThrough), modelVersion: RETAIL_PLACEMENT_SHADOW_MODEL_VERSION,
      expectedBottles: prediction.expectedBottles, baselineBottles: prediction.baselineBottles, status: prediction.status,
      evidence: {
        ...prediction.evidence, storeWeight: prediction.storeWeight, baselineFrom, retailThrough,
        storeWindowStart: source.windowStart, coveredReportDays: covered.length,
        baselineCoveredReportDays, inventoryRevision,
        distribution: 'VERIFIED_STATEWIDE_LISTING',
      },
    };
  });
  let saved = 0;
  for (let i = 0; i < data.length; i += BATCH_SIZE) {
    saved += (await db.retailPlacementShadowForecast.createMany({ data: data.slice(i, i + BATCH_SIZE), skipDuplicates: true })).count;
  }
  return saved;
}

function firstSale(pair: RetailPlacementShadowSourcePair | undefined) {
  return [pair?.firstHistoricalRetailSaleDate, pair?.firstHistoricalWholesaleSaleDate].filter(Boolean).sort()[0] ?? null;
}

function overlap(a: Period, b: RetailPlacementShadowEpisode) {
  return (!a.endedOn || dayText(b.startedOn) <= a.endedOn)
    && (!b.endedOn || a.startedOn <= dayText(b.endedOn));
}

function groupByPair<T extends RetailPlacementShadowPairKey>(records: readonly T[]) {
  const out = new Map<string, T[]>();
  for (const record of records) {
    const key = keyFor(record);
    const group = out.get(key);
    if (group) group.push(record);
    else out.set(key, [record]);
  }
  return out;
}

type EpisodeWithForecast = Prisma.RetailPlacementShadowEpisodeGetPayload<{ include: { forecast: true } }>;

async function saveEpisode(
  db: Db, organizationId: string, pair: RetailPlacementShadowPairKey, period: Period,
  ledger: readonly { date: string; data: Observation | undefined; inventory: boolean; sales: boolean }[],
  existing?: EpisodeWithForecast,
) {
  const { startedOn, endedOn, priorHistory } = period;
  const date = dateOnly(startedOn);
  const candidate = existing ? existing.forecast : await db.retailPlacementShadowForecast.findFirst({
    where: { organizationId, ...pair, issuedOn: { lt: date }, dataCutoff: { lt: date } },
    orderBy: [{ madeAt: 'desc' }, { dataCutoff: 'desc' }, { id: 'desc' }],
  });
  const valid = candidate ? pickRetailPlacementShadowForecast([candidate], startedOn) : null;
  const covered = ledger.filter((row) => row.date >= startedOn && (!endedOn || row.date <= endedOn));
  const grade = gradeRetailPlacementShadowEpisode({
    startedOn, endedOn, forecast: valid,
    observations: covered.map(({ date, data, inventory, sales }) => ({
      date, inventoryCertified: inventory, retailCertified: sales,
      onHand: data?.onHand ?? null, retailBottles: data?.netRetailBottles ?? null,
    })),
  });
  const until = grade.horizonReached ? grade.lastCountedOn : covered.at(-1)?.date;
  const counted = new Set(grade.eligibleDates);
  const evaluated = covered.filter((row) => !until || row.date <= until);
  const coverage = {
    through: until ?? null,
    eligibleDates: evaluated.filter((row) => counted.has(row.date)).map(({ date, data }) => [date, data?.netRetailBottles ?? 0]),
    inventoryVerifiedDates: evaluated.filter((row) => row.inventory).length,
    bothVerifiedDates: evaluated.filter((row) => row.inventory && row.sales).length,
    stockedWithoutRetailDates: evaluated.filter((row) => row.inventory && !row.sales && (row.data?.onHand ?? 0) > 0).length,
  };
  const unscoredReason = !candidate ? 'NO_PRE_PLACEMENT_FORECAST'
    : !valid ? 'FORECAST_NOT_BEFORE_CORRECTED_START'
      : grade.status === 'UNSCORED' ? 'INSUFFICIENT_FORECAST_DATA' : null;
  const fields = {
    startedOn: date, endedOn: endedOn ? dateOnly(endedOn) : null, priorHistory,
    status: grade.status, unscoredReason, eligibleDays: grade.eligibleStockedDays, actualBottles: grade.actualBottles,
    gradedOn: grade.gradedOn ? dateOnly(grade.gradedOn) : null,
    firstCountedOn: grade.firstCountedOn ? dateOnly(grade.firstCountedOn) : null,
    lastCountedOn: grade.lastCountedOn ? dateOnly(grade.lastCountedOn) : null,
    forecastError: grade.forecastError, baselineError: grade.baselineError, coverage,
  };
  const outcomeDigest = digest(fields);
  if (existing?.outcomeDigest === outcomeDigest) return 0;
  const outcomeVersion = (existing?.outcomeVersion ?? 0) + 1;
  const outcomeHistory = history(existing);
  if (existing) {
    await db.retailPlacementShadowEpisode.update({ where: { id: existing.id }, data: { ...fields, outcomeDigest, outcomeVersion, outcomeHistory } });
  } else {
    await db.retailPlacementShadowEpisode.create({
      data: { organizationId, ...pair, detectedOn: date, forecastId: candidate?.id ?? null, ...fields, outcomeDigest, outcomeVersion, outcomeHistory },
    });
  }
  return 1;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function history(episode?: RetailPlacementShadowEpisode, invalidated = false): Prisma.InputJsonValue[] {
  const prior = Array.isArray(episode?.outcomeHistory) ? [...episode.outcomeHistory] as Prisma.InputJsonValue[] : [];
  if (episode && (episode.gradedOn || invalidated)) {
    prior.push({
      version: episode.outcomeVersion, gradedOn: episode.gradedOn ? dayText(episode.gradedOn) : null,
      startedOn: dayText(episode.startedOn), endedOn: episode.endedOn ? dayText(episode.endedOn) : null,
      status: episode.status, priorHistory: episode.priorHistory, eligibleDays: episode.eligibleDays,
      actualBottles: episode.actualBottles, forecastError: episode.forecastError, baselineError: episode.baselineError,
      coverage: episode.coverage,
    });
  }
  return prior;
}

async function reconcileEpisodes(db: Db, organizationId: string, source: RetailPlacementShadowSources, initializedThrough: string) {
  const [days, observations, stored] = await Promise.all([
    db.retailPlacementShadowDay.findMany({ where: { organizationId }, orderBy: { reportDate: 'asc' } }),
    db.retailPlacementShadowObservation.findMany({ where: { organizationId } }),
    db.retailPlacementShadowEpisode.findMany({
      where: { organizationId }, include: { forecast: true }, orderBy: [{ startedOn: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const pairs = new Map(source.pairs.map((row) => [keyFor(row), row]));
  const data = groupByPair(observations);
  const previous = groupByPair(stored);
  let changed = 0;
  for (const key of new Set([...data.keys(), ...previous.keys()])) {
    const rows = data.get(key) ?? [];
    const unreconciled = previous.get(key) ?? [];
    if (!unreconciled.length && !rows.some((r) => (r.onHand ?? 0) > 0 && dayText(r.reportDate) > initializedThrough)) continue;
    const [agencyId, itemCode] = JSON.parse(key) as [string, string];
    const byDay = new Map(rows.map((row) => [dayText(row.reportDate), row]));
    const ledger = days.map((day) => {
      const date = dayText(day.reportDate);
      return {
        date, data: byDay.get(date),
        inventory: day.inventoryRevision !== null && day.inventoryItemCodes.includes(itemCode),
        sales: day.echoRevision !== null || day.statewideRevision !== null,
      };
    });
    const periods = detectRetailPlacementShadowPeriods(ledger.map((row) => ({
      date: row.date, inventoryCertified: row.inventory, itemInScope: row.inventory,
      listed: Boolean(row.data), onHand: row.data?.onHand ?? null,
    })), initializedThrough, firstSale(pairs.get(key))).filter((p) => p.track);

    // Exact starts take precedence when a correction splits an older period.
    const assignments = new Map<Period, EpisodeWithForecast>();
    const used = new Set<string>();
    for (const period of periods) {
      const current = unreconciled.find((episode) => dayText(episode.startedOn) === period.startedOn && !used.has(episode.id));
      if (current) { assignments.set(period, current); used.add(current.id); }
    }
    for (const period of periods) {
      if (assignments.has(period)) continue;
      const current = unreconciled.find((episode) => !used.has(episode.id) && dayText(episode.detectedOn) === period.startedOn);
      if (current) { assignments.set(period, current); used.add(current.id); }
    }
    for (const period of periods) {
      if (!assignments.has(period)) {
        const current = unreconciled.find((episode) => !used.has(episode.id)
          && episode.status !== 'INVALIDATED' && overlap(period, episode));
        if (current) { assignments.set(period, current); used.add(current.id); }
      }
      changed += await saveEpisode(db, organizationId, { agencyId, itemCode }, period, ledger, assignments.get(period));
    }
    for (const episode of unreconciled) {
      if (used.has(episode.id) || episode.status === 'INVALIDATED') continue;
      const coverage = { through: null, eligibleDates: [], inventoryVerifiedDates: 0, bothVerifiedDates: 0, stockedWithoutRetailDates: 0 };
      await db.retailPlacementShadowEpisode.update({
        where: { id: episode.id },
        data: {
          status: 'INVALIDATED', unscoredReason: 'START_NO_LONGER_SUPPORTED', eligibleDays: 0, actualBottles: 0,
          gradedOn: null, firstCountedOn: null, lastCountedOn: null, forecastError: null, baselineError: null,
          coverage, outcomeDigest: digest(coverage), outcomeVersion: { increment: 1 }, outcomeHistory: history(episode, true),
        },
      });
      changed++;
    }
  }
  return changed;
}

/** Called by the gated daily import. An earlier replay repairs evidence without backdating predictions. */
export async function runRetailPlacementShadow({
  organizationId, asOfDate, db = prisma,
}: {
  organizationId: string;
  asOfDate: Date | string;
  db?: Pick<PrismaClient, '$transaction'>;
}) {
  assertEchoOrganization(organizationId);
  return db.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean; checkedAt: Date }[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`retail-placement-shadow:${organizationId}`}, 0)) AS locked,
        CURRENT_TIMESTAMP AS "checkedAt"
    `;
    if (!lock?.locked) return { status: 'BUSY' as const };
    const now = new Date();
    const requested = typeof asOfDate === 'string' ? asOfDate : dayText(asOfDate);
    if (requested > dayText(now)) throw new RangeError('Shadow forecasts cannot read a future reporting day.');
    const [state, previous, retainedPairs] = await Promise.all([
      tx.retailPlacementShadowState.findUnique({ where: { organizationId } }),
      tx.retailPlacementShadowDay.findFirst({
        where: { organizationId, inventoryRevision: { not: null } }, orderBy: { reportDate: 'desc' },
      }),
      tx.retailPlacementShadowEpisode.findMany({ where: { organizationId }, select: { agencyId: true, itemCode: true }, distinct: ['agencyId', 'itemCode'] }),
    ]);
    const source = await loadRetailPlacementShadowSources({ organizationId, asOfDate, db: tx, retainedPairs });
    if (!state && !source.inventoryAsOfDate) return { status: 'WAITING_FOR_INVENTORY' as const };
    const initialized = state ?? await tx.retailPlacementShadowState.create({
      data: { organizationId, initializedThrough: dateOnly(source.inventoryAsOfDate!) },
    });
    const daysChanged = await reconcileCertifiedDays(tx, organizationId, source, lock.checkedAt);
    const olderChanged = state ? await reconcileOlderCorrections(
      tx, organizationId, source.windowStart, initialized.initializedThrough, retainedPairs, lock.checkedAt,
    ) : 0;
    const earlierReplay = previous !== null && (source.inventoryAsOfDate === null || source.inventoryAsOfDate < dayText(previous.reportDate));
    let updatedEpisodes = 0;
    if (state && (daysChanged || olderChanged)) {
      // A correction to an older reporting day must retain the newer historical activity already visible to the observer.
      const episodeSource = earlierReplay
        ? await loadRetailPlacementShadowSources({ organizationId, asOfDate: previous.reportDate, windowDays: 1, db: tx, retainedPairs })
        : source;
      updatedEpisodes = await reconcileEpisodes(tx, organizationId, episodeSource, dayText(initialized.initializedThrough));
    }
    const forecastsSaved = earlierReplay ? 0 : await saveForecasts(tx, organizationId, source, new Date());
    return { status: 'OK' as const, initializedThrough: dayText(initialized.initializedThrough), forecastsSaved, updatedEpisodes };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 90_000 });
}
