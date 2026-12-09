import assert from 'node:assert/strict';
import test from 'node:test';
import { detectRetailPlacementShadowPeriods, type ShadowInventoryDay } from '../lib/retailPlacementShadow';

const date = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);

function inventory(offset: number, values: Partial<Omit<ShadowInventoryDay, 'date'>> = {}): ShadowInventoryDay {
  return { date: date(offset), inventoryCertified: true, itemInScope: true, listed: true, onHand: 4, ...values };
}

function absence(from: number, days: number): ShadowInventoryDay[] {
  return Array.from({ length: days }, (_, index) => inventory(from + index, { listed: false, onHand: null }));
}

test('initial positive inventory and an initial zero-stock listing do not launch a tracked placement', () => {
  for (const onHand of [4, 0]) {
    const days = [
      inventory(0, { onHand }),
      inventory(1, { onHand: 0 }),
      inventory(2),
      inventory(3, { onHand: 0 }),
      inventory(4),
    ];
    const periods = detectRetailPlacementShadowPeriods(days, date(0), null);
    assert.equal(periods.length, 1);
    assert.equal(periods[0].startedOn, date(onHand > 0 ? 0 : 2));
    assert.equal(periods[0].track, false);
    assert.equal(periods[0].endedOn, null);
  }
});

test('a newly observed listing starts on its first certified positive stock date', () => {
  const days = [
    ...absence(0, 2),
    inventory(2, { onHand: 0 }),
    inventory(3, { onHand: null }),
    inventory(4),
    inventory(5),
  ];
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), date(4)), [{
    startedOn: date(4), endedOn: null, priorHistory: 'FIRST_OBSERVED', track: true,
  }]);
});

test('an extended stockout with the listing still present and a short delisting gap do not start a new placement', () => {
  const zeroStock = Array.from({ length: 35 }, (_, index) => inventory(index + 1, { onHand: 0 }));
  const days = [
    inventory(0),
    ...zeroStock,
    inventory(36),
    ...absence(37, 27),
    inventory(64),
  ];
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(-1), null), [{
    startedOn: date(0), endedOn: null, priorHistory: 'PRIOR_HISTORY_UNKNOWN', track: true,
  }]);
});

test('a full verified absence ends the previous placement and a later positive listing is a known replacement', () => {
  const days = [
    inventory(0),
    inventory(1, { onHand: 0 }),
    ...absence(2, 28),
    inventory(30, { onHand: 0 }),
    inventory(31),
  ];
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), null), [
    { startedOn: date(0), endedOn: date(1), priorHistory: 'PRIOR_HISTORY_UNKNOWN', track: false },
    { startedOn: date(31), endedOn: null, priorHistory: 'KNOWN_REPLACEMENT', track: true },
  ]);
});

test('a confirmed absence is still evidence of replacement after an unknown reporting gap', () => {
  const days = [
    inventory(0),
    ...absence(1, 28),
    inventory(29, { inventoryCertified: false, listed: false, onHand: null }),
    inventory(31),
  ];
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), null), [
    { startedOn: date(0), endedOn: date(0), priorHistory: 'PRIOR_HISTORY_UNKNOWN', track: false },
    { startedOn: date(31), endedOn: null, priorHistory: 'KNOWN_REPLACEMENT', track: true },
  ]);
});

test('an uncertified observation, out-of-scope SKU or missing report interrupts an absence streak', () => {
  for (const gap of [
    [],
    [inventory(21, { inventoryCertified: false, listed: false, onHand: null })],
    [inventory(21, { itemInScope: false, listed: false, onHand: null })],
  ]) {
    const days = [inventory(0), ...absence(1, 20), ...gap, ...absence(22, 20), inventory(42)];
    assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), null), [{
      startedOn: date(0), endedOn: null, priorHistory: 'PRIOR_HISTORY_UNKNOWN', track: false,
    }]);
  }
});

test('the first positive date does not establish prior history by itself', () => {
  const days = [
    ...absence(0, 1),
    inventory(1, { inventoryCertified: false }),
    inventory(2, { itemInScope: false }),
    inventory(3),
  ];
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), null), [{
    startedOn: date(3), endedOn: null, priorHistory: 'PRIOR_HISTORY_UNKNOWN', track: true,
  }]);
});

test('preserved historic sales can establish prior placement outside the inventory ledger', () => {
  const days = [...absence(0, 28), inventory(28)];
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), date(-3)), [{
    startedOn: date(28), endedOn: null, priorHistory: 'KNOWN_REPLACEMENT', track: true,
  }]);
  assert.deepEqual(detectRetailPlacementShadowPeriods(days, date(0), date(28)), [{
    startedOn: date(28), endedOn: null, priorHistory: 'FIRST_OBSERVED', track: true,
  }]);
});
