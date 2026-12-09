import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRetailPlacementShadowForecast,
  gradeRetailPlacementShadowEpisode,
  pickRetailPlacementShadowForecast,
  RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS,
  RETAIL_PLACEMENT_SHADOW_PRIOR_DAYS,
  type RetailPlacementShadowObservation,
} from '../lib/retailPlacementShadowModel';

const day = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
const forecast = { expectedBottles: 70, baselineBottles: 52 };

function stockedDay(offset: number, retailBottles: number | null = 1): RetailPlacementShadowObservation {
  return { date: day(offset), inventoryCertified: true, retailCertified: true, onHand: 3, retailBottles };
}

test('uses the exact-SKU benchmark and gives same-store evidence increasing weight', () => {
  const statewide = { bottles: 300, stockedDays: 600 };
  const first = buildRetailPlacementShadowForecast({ statewide });
  assert.deepEqual(first, {
    expectedBottles: 30, baselineBottles: 30, storeWeight: 0, status: 'STATEWIDE_ONLY',
    evidence: { statewide, store: null, priorStockedDays: RETAIL_PLACEMENT_SHADOW_PRIOR_DAYS },
  });
  const sparse = buildRetailPlacementShadowForecast({ statewide, store: { bottles: 4, stockedDays: 4 } });
  assert.equal(sparse.expectedBottles, 31.875);
  assert.equal(sparse.storeWeight, 0.0625);
  const established = buildRetailPlacementShadowForecast({ statewide, store: { bottles: 60, stockedDays: 60 } });
  assert.equal(established.expectedBottles, 45);
  assert.equal(established.baselineBottles, 30);
  assert.equal(established.storeWeight, 0.5);
  assert.equal(established.status, 'STORE_AND_STATEWIDE');
  const longHistory = buildRetailPlacementShadowForecast({ statewide, store: { bottles: 180, stockedDays: 180 } });
  assert.equal(longHistory.expectedBottles, 52.5);
  assert.equal(longHistory.storeWeight, 0.75);
});

test('keeps unknown exposure separate from verified zero and preserves signed input units', () => {
  const noBaseline = buildRetailPlacementShadowForecast({
    statewide: { bottles: 0, stockedDays: 0 }, store: { bottles: 0, stockedDays: 60 },
  });
  assert.equal(noBaseline.status, 'INSUFFICIENT_DATA');
  assert.equal(noBaseline.expectedBottles, null);
  assert.equal(noBaseline.baselineBottles, null);
  assert.deepEqual(noBaseline.evidence.store, { bottles: 0, stockedDays: 60 });
  const observedZero = buildRetailPlacementShadowForecast({
    statewide: { bottles: 0, stockedDays: 700 }, store: { bottles: 0, stockedDays: 0 },
  });
  assert.equal(observedZero.expectedBottles, 0);
  assert.equal(observedZero.status, 'STATEWIDE_ONLY');
  const storeOnlyZeros = buildRetailPlacementShadowForecast({
    statewide: { bottles: 10, stockedDays: 60 }, store: { bottles: 0, stockedDays: 60 },
  });
  assert.equal(storeOnlyZeros.expectedBottles, 5);
  const returns = buildRetailPlacementShadowForecast({ statewide: { bottles: -1, stockedDays: 60 } });
  assert.equal(returns.baselineBottles, -1);
});

test('selects the latest forecast genuinely saved before the start on both UTC dates', () => {
  const older = { id: 'older', madeAt: day(6), dataCutoff: day(5) };
  const chosen = { id: 'chosen', madeAt: '2026-01-10T23:59:59Z', dataCutoff: day(9) };
  const disqualified = [
    { id: 'same-day-UTC', madeAt: '2026-01-10T23:01:00-05:00', dataCutoff: day(9) },
    { id: 'same-day-cutoff', madeAt: day(9), dataCutoff: day(10) },
    { id: 'cutoff-after-made', madeAt: day(8), dataCutoff: day(9) },
    { id: 'backfill-saved-later', madeAt: day(15), dataCutoff: day(5) },
    { id: 'ambiguous-local-time', madeAt: '2026-01-10T23:59:50', dataCutoff: day(9) },
  ];
  const rows = [older, ...disqualified, chosen];
  assert.equal(pickRetailPlacementShadowForecast(rows, day(10)), chosen);
  assert.equal(pickRetailPlacementShadowForecast([...rows].reverse(), day(10)), chosen);
  assert.equal(pickRetailPlacementShadowForecast(disqualified, day(10)), null);
  const tied = { ...chosen, id: 'other-cutoff', dataCutoff: day(8) };
  assert.equal(pickRetailPlacementShadowForecast([chosen, tied], day(10)), chosen);
});

test('grades exactly the first 60 covered stocked dates, keeping zeros and signed retail adjustments', () => {
  const first = Array.from({ length: 59 }, (_, index) => stockedDay(index * 2));
  first[0].retailBottles = null;
  first[1].retailBottles = -2;
  const excluded = [
    stockedDay(-1, 500),
    { ...stockedDay(1, 500), onHand: 0 },
    { ...stockedDay(3, 500), inventoryCertified: false },
    { ...stockedDay(5, 500), retailCertified: false },
    { ...stockedDay(7, 500), onHand: null },
  ];
  const input = { startedOn: day(0), forecast, observations: [...excluded, ...[...first].reverse(), first[0]] };
  const partial = gradeRetailPlacementShadowEpisode(input);
  assert.equal(partial.status, 'IN_PROGRESS');
  assert.equal(partial.eligibleStockedDays, 59);
  assert.equal(partial.actualBottles, 55);
  assert.equal(partial.forecastError, null);
  assert.equal(partial.gradedOn, null);
  assert.equal(partial.firstCountedOn, day(0));
  const withWholesale = { ...stockedDay(118, null), wholesaleBottles: 500 };
  const result = gradeRetailPlacementShadowEpisode({
    ...input, observations: [stockedDay(120, 500), withWholesale, ...input.observations],
  });
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.eligibleStockedDays, RETAIL_PLACEMENT_SHADOW_HORIZON_DAYS);
  assert.equal(result.gradedOn, day(118));
  assert.equal(result.lastCountedOn, day(118));
  assert.equal(result.actualBottles, 55);
  assert.equal(result.forecastError, 15);
  assert.equal(result.forecastAbsoluteError, 15);
  assert.equal(result.baselineError, -3);
  assert.equal(result.baselineAbsoluteError, 3);
});

test('scores late arrivals and authoritative corrections against the original frozen forecast', () => {
  const store = { bottles: 24, stockedDays: 60 };
  const statewide = { bottles: 12, stockedDays: 60 };
  const prediction = Object.freeze(buildRetailPlacementShadowForecast({ statewide, store }));
  assert.equal(prediction.expectedBottles, 18);
  store.bottles = 600;
  statewide.bottles = 600;
  const first = Array.from({ length: 61 }, (_, index) => stockedDay(index + 1));
  const before = gradeRetailPlacementShadowEpisode({ startedOn: day(0), observations: first, forecast: prediction });
  assert.equal(before.gradedOn, day(60));
  const newDay = stockedDay(0, 5);
  const correction = { ...stockedDay(1, -1), revision: 1 };
  const withCorrections = [...first, correction, newDay, correction];
  const after = gradeRetailPlacementShadowEpisode({
    startedOn: day(0), observations: withCorrections, forecast: prediction,
  });
  assert.deepEqual(after, gradeRetailPlacementShadowEpisode({
    startedOn: day(0), observations: [...withCorrections].reverse(), forecast: prediction,
  }));
  assert.equal(after.gradedOn, day(59));
  assert.equal(after.actualBottles, 62);
  assert.equal(after.forecastError, -44);
  assert.equal(after.baselineError, -50);
  assert.deepEqual(prediction.evidence.store, { bottles: 24, stockedDays: 60 });
  const revoked = gradeRetailPlacementShadowEpisode({
    startedOn: day(0), forecast: prediction, observations: [...withCorrections, { ...correction, retailCertified: false, revision: 2 }],
  });
  assert.equal(revoked.gradedOn, day(60));
  assert.equal(revoked.actualBottles, 64);
});

test('does not guess which conflicting duplicate is correct when a revision is missing', () => {
  const base = stockedDay(0);
  const duplicate = { ...base, retailBottles: 2 };
  const forward = gradeRetailPlacementShadowEpisode({ startedOn: day(0), forecast, observations: [base, duplicate] });
  assert.deepEqual(forward, gradeRetailPlacementShadowEpisode({
    startedOn: day(0), forecast, observations: [duplicate, base],
  }));
  assert.equal(forward.actualBottles, 0);
  assert.equal(forward.eligibleStockedDays, 0);
  assert.deepEqual(forward.conflictingDates, [day(0)]);
});

test('preserves ended episodes, unscored episodes, and measured zero predictions', () => {
  const ended = gradeRetailPlacementShadowEpisode({
    startedOn: day(0), endedOn: day(3), observations: [stockedDay(0), stockedDay(3), stockedDay(4)], forecast,
  });
  assert.equal(ended.status, 'ENDED');
  assert.equal(ended.eligibleStockedDays, 2);
  assert.equal(ended.actualBottles, 2);
  const full = Array.from({ length: 60 }, (_, index) => stockedDay(index, 0));
  for (const frozen of [null, { expectedBottles: null, baselineBottles: null }]) {
    const outcome = gradeRetailPlacementShadowEpisode({ startedOn: day(0), observations: full, forecast: frozen });
    assert.equal(outcome.status, 'UNSCORED');
    assert.equal(outcome.eligibleStockedDays, 60);
    assert.equal(outcome.lastCountedOn, day(59));
    assert.equal(outcome.horizonReached, true);
    assert.equal(outcome.gradedOn, null);
    assert.equal(outcome.forecastError, null);
  }
  const observedZero = gradeRetailPlacementShadowEpisode({
    startedOn: day(0), observations: full, forecast: { expectedBottles: 0, baselineBottles: 0 },
  });
  assert.equal(observedZero.status, 'COMPLETED');
  assert.equal(observedZero.forecastError, 0);
});
