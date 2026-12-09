export const RETAIL_PLACEMENT_SHADOW_MODEL_VERSION = 'RETAIL_PLACEMENT_SHADOW_V1';
export const RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS = 60;
export const RETAIL_PLACEMENT_SHADOW_PRIOR_DAYS = 60;

type DateInput = Date | string;

export type RetailPlacementShadowStockedRate = {
  bottles: number;
  stockedDays: number;
};

export type RetailPlacementShadowPrediction = {
  expectedBottles: number | null;
  baselineBottles: number | null;
};

function verifiedRate(rate: RetailPlacementShadowStockedRate | null | undefined) {
  return rate && Number.isSafeInteger(rate.bottles) && Number.isSafeInteger(rate.stockedDays) && rate.stockedDays > 0
    ? { bottles: rate.bottles, stockedDays: rate.stockedDays }
    : null;
}

/**
 * Use the pooled SKU rate as a prior with the weight of 60 verified stocked days.
 * The store receives half the weight at 60 verified days and gains weight thereafter.
 * This first version uses signed net retail and no market, demographic, or rep inputs.
 */
export function buildRetailPlacementShadowForecast(input: {
  statewide?: RetailPlacementShadowStockedRate | null;
  store?: RetailPlacementShadowStockedRate | null;
}) {
  const statewide = verifiedRate(input.statewide);
  const store = verifiedRate(input.store);
  const evidence = { statewide, store, priorStockedDays: RETAIL_PLACEMENT_SHADOW_PRIOR_DAYS };
  if (!statewide) {
    return { expectedBottles: null, baselineBottles: null, storeWeight: 0, status: 'INSUFFICIENT_DATA' as const, evidence };
  }

  const statewideRate = statewide.bottles / statewide.stockedDays;
  const baselineBottles = RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS * statewideRate;
  if (!store) {
    return { expectedBottles: baselineBottles, baselineBottles, storeWeight: 0, status: 'STATEWIDE_ONLY' as const, evidence };
  }

  const stockedDays = store.stockedDays + RETAIL_PLACEMENT_SHADOW_PRIOR_DAYS;
  const expectedBottles = RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS
    * (store.bottles + RETAIL_PLACEMENT_SHADOW_PRIOR_DAYS * statewideRate) / stockedDays;
  return {
    expectedBottles,
    baselineBottles,
    storeWeight: store.stockedDays / stockedDays,
    status: 'STORE_AND_STATEWIDE' as const,
    evidence,
  };
}

function timestamp(value: DateInput): number {
  // Offset-free clock times have a host-dependent meaning. Database date-only
  // values and ISO timestamps with an explicit time zone are deterministic.
  if (typeof value !== 'string') return value.getTime();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) && instant.toISOString().startsWith(value) ? instant.getTime() : NaN;
  }
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return Date.parse(value);
  return NaN;
}

function utcDay(value: DateInput) {
  const instant = timestamp(value);
  if (!Number.isFinite(instant)) throw new RangeError('Expected a valid UTC report date or timestamp.');
  return new Date(instant).toISOString().slice(0, 10);
}

type SavedForecast = {
  id: string;
  madeAt: DateInput;
  dataCutoff: DateInput;
};

/** Select from one agency/SKU pair. Filtering by calendar day prevents same-day leakage. */
export function pickRetailPlacementShadowForecast<T extends SavedForecast>(
  forecasts: readonly T[],
  startedOn: DateInput,
): T | null {
  const start = utcDay(startedOn);
  let selected: T | null = null;
  let selectedTime = -Infinity;
  let selectedCutoff = '';
  for (const forecast of forecasts) {
    const madeAt = timestamp(forecast.madeAt);
    if (!Number.isFinite(madeAt) || !Number.isFinite(timestamp(forecast.dataCutoff))) continue;
    const madeOn = utcDay(forecast.madeAt);
    const cutoff = utcDay(forecast.dataCutoff);
    if (madeOn >= start || cutoff >= start || cutoff > madeOn) continue;
    const newerTie = madeAt === selectedTime && (cutoff > selectedCutoff
      || (cutoff === selectedCutoff && selected !== null && forecast.id > selected.id));
    if (madeAt > selectedTime || newerTie) {
      selected = forecast;
      selectedTime = madeAt;
      selectedCutoff = cutoff;
    }
  }
  return selected;
}

export type RetailPlacementShadowObservation = {
  date: DateInput;
  inventoryCertified: boolean;
  retailCertified: boolean;
  onHand: number | null;
  /** No retail row on a certified day is zero. This value excludes wholesale. */
  retailBottles: number | null;
  /** Monotonic source revision for this date when more than one version is supplied. */
  revision?: number;
};

type CanonicalObservation = {
  observation: RetailPlacementShadowObservation;
  revision: number;
  conflicted: boolean;
};

function sameObservation(a: RetailPlacementShadowObservation, b: RetailPlacementShadowObservation) {
  return a.inventoryCertified === b.inventoryCertified && a.retailCertified === b.retailCertified
    && a.onHand === b.onHand && (a.retailBottles ?? 0) === (b.retailBottles ?? 0);
}

export type RetailPlacementShadowOutcomeState = 'IN_PROGRESS' | 'COMPLETED' | 'ENDED' | 'UNSCORED';

export type RetailPlacementShadowOutcome = {
  status: RetailPlacementShadowOutcomeState;
  eligibleStockedDays: number;
  eligibleDates: string[];
  conflictingDates: string[];
  actualBottles: number;
  firstCountedOn: string | null;
  lastCountedOn: string | null;
  gradedOn: string | null;
  horizonReached: boolean;
  forecastError: number | null;
  forecastAbsoluteError: number | null;
  baselineError: number | null;
  baselineAbsoluteError: number | null;
};

/**
 * Recalculate from the latest certified observations, keeping the caller's
 * frozen forecast. A correction can change both the first 60 days and their units.
 */
export function gradeRetailPlacementShadowEpisode(input: {
  startedOn: DateInput;
  endedOn?: DateInput | null;
  observations: readonly RetailPlacementShadowObservation[];
  forecast?: RetailPlacementShadowPrediction | null;
}): RetailPlacementShadowOutcome {
  const startedOn = utcDay(input.startedOn);
  const endedOn = input.endedOn == null ? null : utcDay(input.endedOn);
  if (endedOn !== null && endedOn < startedOn) throw new RangeError('Placement end date precedes its start.');

  const byDate = new Map<string, CanonicalObservation>();
  for (const observation of input.observations) {
    const date = utcDay(observation.date);
    if (date < startedOn || (endedOn !== null && date > endedOn)) continue;
    const revision = observation.revision ?? 0;
    const current = byDate.get(date);
    if (!current || revision > current.revision) {
      byDate.set(date, { observation, revision, conflicted: false });
    } else if (revision === current.revision && !sameObservation(current.observation, observation)) {
      current.conflicted = true;
    }
  }

  const eligibleDates: string[] = [];
  const conflictingDates: string[] = [];
  let actualBottles = 0;
  for (const date of [...byDate.keys()].sort()) {
    const { observation, conflicted } = byDate.get(date)!;
    if (conflicted) {
      conflictingDates.push(date);
      continue;
    }
    const { inventoryCertified, retailCertified, onHand, retailBottles } = observation;
    if (eligibleDates.length === RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS
      || !inventoryCertified || !retailCertified || onHand === null || onHand <= 0) continue;
    eligibleDates.push(date);
    actualBottles += retailBottles ?? 0;
  }

  const eligibleStockedDays = eligibleDates.length;
  const horizonReached = eligibleStockedDays === RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS;
  const lastCountedOn = eligibleDates.at(-1) ?? null;
  const { expectedBottles = null, baselineBottles = null } = input.forecast ?? {};
  const scorable = expectedBottles !== null && baselineBottles !== null
    && Number.isFinite(expectedBottles) && Number.isFinite(baselineBottles);
  const status = !scorable ? 'UNSCORED' : horizonReached ? 'COMPLETED' : endedOn ? 'ENDED' : 'IN_PROGRESS';
  // Positive forecast error is overprediction.
  const forecastError = scorable && horizonReached ? expectedBottles - actualBottles : null;
  const baselineError = scorable && horizonReached ? baselineBottles - actualBottles : null;
  return {
    status,
    eligibleStockedDays,
    eligibleDates,
    conflictingDates,
    actualBottles,
    firstCountedOn: eligibleDates[0] ?? null,
    lastCountedOn,
    gradedOn: status === 'COMPLETED' ? lastCountedOn : null,
    horizonReached,
    forecastError,
    forecastAbsoluteError: forecastError === null ? null : Math.abs(forecastError),
    baselineError,
    baselineAbsoluteError: baselineError === null ? null : Math.abs(baselineError),
  };
}
