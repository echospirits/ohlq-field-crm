import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calculators, evaluateCalculator, type CalculatorId, type Draft } from '../lib/spirits/calculators';

// Compare in each result's default display unit without rounding intermediate values.
function calculate(id: CalculatorId, draft: Draft) {
  const { results, error, missing } = evaluateCalculator(id, draft);
  assert.ok(results, error ?? missing);
  return Object.fromEntries(results.map(({ label, value, units, unit }) => [label, value / (units?.[unit] ?? 1)] as const));
}

function near(actual: number, expected: number, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected} ± ${tolerance}, got ${actual}`);
}

const cut = { current: '120', target: '80' };

describe('Spirit calculator reference cases', () => {
  it('matches DX5 cuts including contraction and fractional final gallons', () => {
    const batch = calculate('cut', { ...cut, volume: '100' });
    near(batch['Water to add'], 428.313, 0.0005);
    near(batch['Water volume'], 51.36, 0.005);
    near(batch['Final net weight'], 1188.943, 0.0005);
    near(batch['Final volume'], 150);
    near(batch['Proof gallons'], 120);

    const barrel = calculate('cut', { volume: '53', current: '125', target: '94' });
    near(barrel['Water to add'], 151.035, 0.0005);
    near(barrel['Water volume'], 18.11, 0.005);
    near(barrel['Final net weight'], 551.670, 0.0005);
    near(barrel['Final volume'], 70.479, 0.0005);
  });

  it('agrees on the water dose when starting by weight, volume or desired batch size', () => {
    const scale = calculate('cut-by-weight', { ...cut, weight: '453.59237', weightUnit: 'kg' });
    near(scale['Water to add'], 563.103, 0.0005);
    near(scale['Water volume'], 67.518, 0.0005);
    near(scale['Final net weight'], 1563.103, 0.0005);
    near(scale['Final volume'], 197.205);
    const volume = calculate('cut', { ...cut, volume: '131.47' });
    const byWeight = calculate('target', { ...cut, amount: String(scale['Final net weight']), amountUnit: 'lb' });
    const byVolume = calculate('target', { ...cut, amount: '197.205' });
    for (const plan of [volume, byWeight, byVolume]) {
      near(plan['Water to add'], scale['Water to add']);
      near(plan['Proof gallons'], 157.764);
    }
    near(byWeight['Spirit weight'], 1000);
    const target = calculate('target', { ...cut, amount: '100' });
    near(target['Spirit required'], 66.667, 0.0005);
    near(target['Water volume'], 34.238, 0.0005);
    const high = calculate('cut-by-weight', { weight: '1000', current: '200', target: '190' });
    near(high['Water to add'], 82.034, 0.0005);
  });

  it('requires exactly zero water for equal strengths even across units', () => {
    const equal = { current: '120', target: '60', targetUnit: '% ABV' };
    const scale = calculate('cut-by-weight', { ...equal, weight: '1000' });
    assert.equal(scale['Final net weight'], 1000);
    assert.equal(scale['Water to add'], 0);
    assert.equal(calculate('target', { ...equal, amount: '100' })['Water volume'], 0);
  });

  it('withholds doses below the precision of the published factors', () => {
    const tiny = evaluateCalculator('cut-by-weight', { weight: '1000', current: '94', target: '93.99999' });
    assert.match(tiny.error ?? '', /too small/);
    assert.equal(tiny.results, undefined);
  });

  it('preserves the default bottle fill across mL and L', () => {
    const batch = { volume: '9', volumeUnit: 'L', current: '80', target: '80' };
    assert.equal(calculate('bottling', batch)['Full bottles'], 12);
    const liters = calculate('bottling', { ...batch, sizeUnit: 'L' });
    assert.equal(liters['Full bottles'], 12);
    assert.equal(liters['Liquid left over'], 0);
  });

  it('converts net weight, volume and proof gallons at 60°F', () => {
    const gauge = calculate('volume-by-weight', { weight: '1000', proof: '120' });
    near(gauge['Spirit volume'], 131.47);
    near(gauge['Proof gallons'], 157.76);
    const tank = calculate('weight-by-volume', { volume: '100', proof: '120' });
    near(tank['Net spirit weight'], 760.6298014756218);
    const barrel = calculate('weight-by-volume', { volume: '1', volumeUnit: '31 gal bbl', proof: '120' });
    near(barrel['Net spirit weight'], 235.795238457);
    const metric = calculate('proof-gallons', { volume: '378.5411784', volumeUnit: 'L', proof: '60', proofUnit: '% ABV' });
    near(metric['Proof gallons'], 120);
    near(metric.Strength, 120);
    near(metric['Alcohol by volume'], 60);
  });

  it('uses exact US liquid measures for conversion', () => {
    for (const [amount, amountUnit] of [['1', 'US gal'], ['231', 'in³'], ['128', 'US fl oz'], ['3785.411784', 'mL']]) {
      near(calculate('convert', { amount, amountUnit })['Converted volume'], 3.785411784, 1e-12);
    }
  });

  it('converts temperature and strength before correction and rounds only the final reading', () => {
    const readings: Draft[] = [
      { observed: '80.32', temperature: '68.36' },
      { observed: '40.16', observedUnit: '% ABV', temperature: '20.2', temperatureUnit: '°C' },
    ];
    for (const draft of readings) {
      const sample = calculate('proof-temperature', draft);
      near(sample['Before rounding'], 76.576);
      near(sample['Proof at 60°F'], 76.6);
      near(sample['Alcohol by volume'], 38.3);
    }
    const unavailable = evaluateCalculator('proof-temperature', { observed: '206', temperature: '97' });
    assert.ok(unavailable.error);
    assert.equal(unavailable.results, undefined);
  });

  it('mingles by volume and conserves both lots’ proof gallons', () => {
    const lots = { a: '50', proofA: '190', b: '50', proofB: '40' };
    const blend = calculate('mingle', lots);
    near(blend['Combined volume'], 100);
    near(blend['Estimated strength'], 115);
    near(blend['Proof gallons'], 115);
    const uneven = calculate('mingle', { ...lots, b: '25' });
    near(uneven['Estimated strength'], 140);
    near(uneven['Proof gallons'], 105);
  });

  it('matches the observed SG and Brix estimates without rounding gravity first', () => {
    for (const [scale, samples] of [
      ['SG', [[1.06, 1.01, 6.77], [1.1, 1, 14.20]]],
      ['Brix', [[20, 5, 8.94], [10, 0, 5.22], [20, 0, 11.49], [15, 1, 7.71],
        [25, 8, 10.91], [12, 3, 4.89], [18, 2, 9.14]]],
    ] as const) {
      for (const [start, end, expected] of samples) {
        const sample = calculate('abv', { scale, start: String(start), end: String(end) });
        near(sample['Estimated alcohol'], expected, 0.005);
      }
    }
  });

  it('counts full bottles and cases before rounding, retaining the unused liquid', () => {
    const batch = calculate('bottling', { ...cut, volume: '100' });
    near(batch['Bottle equivalents'], 757.08, 0.005);
    assert.equal(batch['Full bottles'], 757);
    assert.equal(batch['Full cases'], 126);
    assert.equal(batch['Loose bottles'], 1);
    near(batch['Liquid left over'], 61.7676);

    const fill = { current: '80', target: '80', volumeUnit: 'L', size: '.75', sizeUnit: 'L', caseSize: '12' };
    const exact = calculate('bottling', { ...fill, volume: '9' });
    assert.equal(exact['Full cases'], 1);
    near(exact['Liquid left over'], 0);
    const short = calculate('bottling', { ...fill, volume: '8.999' });
    assert.equal(short['Full bottles'], 11);
    assert.equal(short['Full cases'], 0);
    near(short['Liquid left over'], 749);
  });
});

describe('Spirit calculator draft validation', () => {
  it('withholds incomplete results and distinguishes a cleared field from a real zero', () => {
    for (const id of Object.keys(calculators) as CalculatorId[]) {
      const blank = evaluateCalculator(id, {});
      assert.ok(blank.missing, id);
      assert.equal(blank.results, undefined);
    }
    const draft = { ...cut, volume: '100' };
    assert.ok(evaluateCalculator('bottling', draft).results);
    const cleared = evaluateCalculator('bottling', { ...draft, size: ' ' });
    assert.ok(cleared.missing);
    assert.equal(cleared.results, undefined);
    assert.equal(calculate('convert', { amount: '0' })['Converted volume'], 0);
    assert.equal(calculate('proof-gallons', { volume: '20', proof: '0' })['Proof gallons'], 0);
    assert.equal(calculate('abv', { start: '1', end: '1' })['Estimated alcohol'], 0);
  });

  it('identifies invalid edits and never serves a previous answer', () => {
    const draft = { ...cut, volume: '100' };
    const invalid: [CalculatorId, Draft, string][] = [
      ['cut', { ...draft, target: '121' }, 'target'],
      ['cut', { ...draft, target: '0' }, 'target'],
      ['cut', { ...draft, current: '101', currentUnit: '% ABV' }, 'current'],
      ['cut', { ...draft, volume: '-1' }, 'volume'],
      ['cut', { ...draft, volume: '1.2.3' }, 'volume'],
      ['cut', { ...draft, volumeUnit: 'constructor' }, 'volume'],
      ['bottling', { ...draft, caseSize: '1.5' }, 'caseSize'],
      ['bottling', { ...draft, size: '0' }, 'size'],
      ['abv', { start: '1.01', end: '1.05' }, 'end'],
      ['proof-temperature', { observed: '120', temperature: '40', temperatureUnit: '°C' }, 'temperature'],
    ];
    for (const [id, input, field] of invalid) {
      const outcome = evaluateCalculator(id, input);
      assert.equal(outcome.field, field);
      assert.ok(outcome.error);
      assert.equal(outcome.results, undefined);
    }
  });
});
