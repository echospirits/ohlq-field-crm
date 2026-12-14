import { z } from 'zod';
import { correctProof, interpolatedProof, proofGallonsPerPound, wineGallonsPerPound } from './gauging';
import {
  bottleYield, fermentationABV, gallonFactors, litersPerGallon, mingle, planCut,
  poundFactors, proofFactors, proofGallons, spiritWeight, volumeFactors,
} from './calculations';

type Units = Readonly<Record<string, number>>;
type Field = {
  id: string;
  label: string;
  example: string;
  units?: Units;
  initial?: string;
  rule?: 'strength' | 'observed' | 'temperature' | 'count' | 'reading' | 'nonnegative';
};
type Result = { label: string; value: number; unit: string; digits: number; units?: Units };
type Tool = {
  name: string;
  note: string;
  method: string;
  fields: Field[];
  calculate: (values: Record<string, number>, units: Record<string, string>) => Result[];
};

const measurement = (id: string, label: string, example: string, units: Units = gallonFactors): Field =>
  ({ id, label, example, units });
const strength = (id: string, label: string, example: string): Field =>
  ({ id, label, example, units: proofFactors, rule: 'strength' });
const current = strength('current', 'Current strength', '120');
const desired = strength('target', 'Target strength', '80');
const volume = measurement('volume', 'Spirit volume', '100');
const weight = measurement('weight', 'Net spirit weight', '1000', poundFactors);
const strengthField = strength('proof', 'Spirit strength', '120');
const result = (label: string, value: number, unit: string, digits = 3, units?: Units): Result =>
  ({ label, value, unit, digits, units });
const gal = (label: string, value: number) => result(label, value, 'US gal', 3, gallonFactors);
const lb = (label: string, value: number) => result(label, value, 'lb', 3, poundFactors);
const pg = (value: number) => result('Proof gallons', value, 'PG', 3);
const proof = (label: string, value: number, digits = 2) => result(label, value, 'proof', digits);
const abv = (value: number) => result('Alcohol by volume', value / 2, '% ABV', 2);

const cutNote = 'Use 60°F values for unsweetened spirits. Add water gradually by weight and recheck proof.';
const cutMethod = 'TTB Table 4 accounts for contraction. Divide proof gallons by the target proof gallons per pound, then subtract the starting weight. Water volume uses approximately 8.34 lb per US gal.';
const gaugeNote = 'Use net liquid measurements and strength at 60°F. Dissolved solids can affect this estimate.';
const gaugeMethod = 'TTB Table 4 gives US wine gallons and proof gallons per pound at 60°F. Intermediate strengths use linear interpolation.';
function cutResults(plan: ReturnType<typeof planCut>, showSpirit = false) {
  return [
    ...(showSpirit ? [gal('Spirit required', plan.startGallons), lb('Spirit weight', plan.startPounds)] : []),
    lb('Water to add', plan.waterPounds), gal('Water volume', plan.waterGallons),
    lb('Final net weight', plan.finalPounds), gal('Final volume', plan.finalGallons), pg(plan.pg),
  ];
}

export const calculators = {
  cut: {
    name: 'Cut to proof', note: cutNote, method: cutMethod,
    fields: [volume, current, desired],
    calculate: v => cutResults(planCut('gallons', v.volume, v.current, v.target)),
  },
  'cut-by-weight': {
    name: 'Cut to proof by weight', note: cutNote, method: cutMethod,
    fields: [weight, current, desired],
    calculate: v => cutResults(planCut('pounds', v.weight, v.current, v.target)),
  },
  target: {
    name: 'Target volume', note: cutNote, method: cutMethod,
    fields: [measurement('amount', 'Finished amount', '100', { ...gallonFactors, ...poundFactors }),
      desired, { ...current, label: 'Source strength' }],
    calculate: (v, u) => cutResults(planCut(Object.hasOwn(poundFactors, u.amount) ? 'targetPounds' : 'targetGallons',
      v.amount, v.current, v.target), true),
  },
  mingle: {
    name: 'Mingle spirits',
    note: 'This estimate adds volumes without contraction. Use Cut to proof for water additions.',
    method: 'The two lots contribute their combined proof gallons. Divide by total US gallons and multiply by 100 for estimated proof. Verify the finished blend.',
    fields: [measurement('a', 'First volume', '50'), strength('proofA', 'First strength', '120'),
      measurement('b', 'Second volume', '25'), strength('proofB', 'Second strength', '80')],
    calculate: v => {
      const blend = mingle(v.a, v.proofA, v.b, v.proofB);
      return [proof('Estimated strength', blend.proof), abv(blend.proof), gal('Combined volume', blend.gallons), pg(blend.pg)];
    },
  },
  'proof-temperature': {
    name: 'Proof temperature correction',
    note: 'Use calibrated readings from 1 to 100°F. Sugar or other solids can obscure true proof.',
    method: 'TTB Table 1 adjusts hydrometer readings to 60°F. Apply instrument corrections first. The first result rounds to 0.1 proof. The interpolated reading is shown for comparison.',
    fields: [{ ...strength('observed', 'Hydrometer reading', '80.32'), rule: 'observed' },
      { ...measurement('temperature', 'Temperature', '68.36', { '°F': 1, '°C': 1 }), rule: 'temperature' }],
    calculate: v => {
      const rounded = correctProof(v.observed, v.temperature);
      return [proof('Proof at 60°F', rounded, 1), abv(rounded),
        proof('Before rounding', interpolatedProof(v.observed, v.temperature), 4)];
    },
  },
  'volume-by-weight': {
    name: 'Spirit volume by weight', note: gaugeNote, method: gaugeMethod,
    fields: [weight, strengthField],
    calculate: v => [gal('Spirit volume', v.weight * wineGallonsPerPound(v.proof)), pg(v.weight * proofGallonsPerPound(v.proof))],
  },
  'weight-by-volume': {
    name: 'Spirit weight by volume', note: gaugeNote, method: gaugeMethod,
    fields: [volume, strengthField],
    calculate: v => [lb('Net spirit weight', spiritWeight(v.volume, v.proof)), pg(proofGallons(v.volume, v.proof))],
  },
  'proof-gallons': {
    name: 'Proof gallons', note: 'Use US wine gallons or the equivalent volume at 60°F.',
    method: 'Multiply US gallons by US proof and divide by 100. US proof is twice the percentage of alcohol by volume.',
    fields: [volume, strengthField],
    calculate: v => [pg(proofGallons(v.volume, v.proof)), proof('Strength', v.proof, 3), abv(v.proof)],
  },
  convert: {
    name: 'Volume conversion', note: 'US liquid measures. One bbl is 31 US gallons.',
    method: 'One US gallon is exactly 3.785411784 L or 231 cubic inches. No temperature adjustment is applied.',
    fields: [{ ...measurement('amount', 'Original volume', '1', volumeFactors), rule: 'nonnegative' }],
    calculate: v => [result('Converted volume', v.amount, 'L', 9, volumeFactors)],
  },
  bottling: {
    name: 'Bottling batch estimator',
    note: 'Assumes no losses or overfill. Only full bottles count toward cases.',
    method: 'Conserve proof gallons at the bottle strength and divide finished volume by fill size. Cases use the whole bottle count before display rounding.',
    fields: [{ ...volume, label: 'Bulk volume' }, { ...current, label: 'Bulk strength' },
      { ...measurement('size', 'Bottle size', '750', { mL: 0.001 / litersPerGallon, L: 1 / litersPerGallon }), initial: '750' },
      { ...desired, label: 'Bottle strength' }, { id: 'caseSize', label: 'Bottles per case', example: '6', initial: '6', rule: 'count' }],
    calculate: v => {
      const batch = bottleYield(v.volume, v.current, v.target, v.size, v.caseSize);
      return [result('Full bottles', batch.whole, '', 0), result('Full cases', batch.cases, '', 0),
        result('Loose bottles', batch.loose, '', 0), result('Bottle equivalents', batch.yieldCount, '', 2),
        result('Liquid left over', batch.remaining, 'mL', 2, gallonFactors), gal('Finished volume', batch.finished)];
    },
  },
  abv: {
    name: 'Fermentation ABV',
    note: 'Use specific gravity or °Brix. Correct final refractometer readings for alcohol first.',
    method: 'Estimate from original and final gravity with the alternate ABV equation. Brix readings are converted to gravity before calculation. This is a fermentation estimate only.',
    fields: [{ id: 'start', label: 'Starting reading', example: '1.060', rule: 'reading' },
      { id: 'end', label: 'Ending reading', example: '1.010', rule: 'reading' }],
    calculate: (v, u) => [result('Estimated alcohol', fermentationABV(v.start, v.end, u.scale === 'Brix'), '% ABV', 2)],
  },
} satisfies Record<string, Tool>;

export type CalculatorId = keyof typeof calculators;
export const groups: { title: string; tools: CalculatorId[] }[] = [
  { title: 'Proofing & blending', tools: ['cut', 'cut-by-weight', 'target', 'mingle'] },
  { title: 'Gauging & conversion', tools: ['proof-temperature', 'volume-by-weight', 'weight-by-volume', 'proof-gallons', 'convert'] },
  { title: 'Fermentation & bottling', tools: ['abv', 'bottling'] },
];

export function calculatorId(value: string | null): CalculatorId {
  return value && Object.hasOwn(calculators, value) ? value as CalculatorId : 'cut';
}

export type Draft = Record<string, string>;
export function defaultUnit(field: Field) {
  return Object.keys(field.units ?? {})[0];
}

export function valueOf(field: Field, draft: Draft) {
  if (field.id === 'size' && draft.sizeUnit === 'L') return draft.size ?? '0.75';
  return draft[field.id] ?? field.initial ?? '';
}

const decimal = z.string().trim().max(24).regex(/^[+-]?(?:\d+\.?\d*|\.\d+)$/).transform(Number).pipe(z.number().finite());
type Outcome = { results?: Result[]; field?: string; error?: string; missing?: string };
export function evaluateCalculator(id: CalculatorId, draft: Draft): Outcome {
  const tool: Tool = calculators[id];
  const values: Record<string, number> = {};
  const units: Record<string, string> = { scale: draft.scale ?? 'SG' };
  if (id === 'abv' && !['Brix', 'SG'].includes(units.scale)) return { error: 'Choose specific gravity or Brix.' };
  let missing: string | undefined;
  for (const field of tool.fields) {
    const key = field.id;
    const raw = valueOf(field, draft);
    if (!raw.trim()) {
      missing ??= field.label;
      continue;
    }
    const invalid = (error: string) => ({ field: key, error });
    const parsed = decimal.safeParse(raw);
    if (!parsed.success) return invalid('Enter a number using a decimal point.');
    const unit = draft[key + 'Unit'] ?? defaultUnit(field);
    if (field.units && !Object.hasOwn(field.units, unit)) return invalid('Choose a valid unit.');
    units[key] = unit;
    const input = parsed.data;
    let value = input * (field.units?.[unit] ?? 1);
    switch (field.rule) {
      case 'strength':
      case 'observed': {
        const limit = field.rule === 'observed' ? 206 : 200;
        if (value < 0 || value > limit) return invalid('Enter 0 to ' + (unit === 'proof' ? limit : limit / 2) + ' ' + unit + '.');
        if (!value && ['current', 'target', 'proofA', 'proofB'].includes(key)) return invalid('Enter a strength above zero.');
        break;
      }
      case 'temperature':
        if (unit === '°C') value = Number((input * 1.8 + 32).toFixed(10));
        if (value < 1 || value > 100) return invalid('Use a temperature from 1 to 100°F (about −17.22 to 37.77°C).');
        break;
      case 'count':
        if (!Number.isSafeInteger(input) || input <= 0) return invalid('Enter a positive whole number.');
        break;
      case 'reading':
        if (units.scale === 'Brix') {
          if (input < -10 || input > 50) return invalid('Use a reading from −10 to 50 °Brix.');
        } else if (input < 0.9 || input > 1.25) return invalid('Use a specific gravity from 0.900 to 1.250.');
        break;
      case 'nonnegative':
        if (value < 0) return invalid('Enter zero or more.');
        break;
      default:
        if (value <= 0) return invalid('Enter an amount above zero.');
    }
    values[key] = value;
  }
  if (values.target > values.current) return { field: 'target', error: 'Water cannot raise strength. Enter a target at or below the starting strength.' };
  if (values.end > values.start) return { field: 'end', error: 'The ending reading must be at or below the start.' };
  if (missing) return { missing };
  try {
    const results = tool.calculate(values, units);
    if (results.some(r => !Number.isFinite(r.value))) return { error: 'Check the amounts and units.' };
    return { results };
  } catch (e) {
    if (e instanceof RangeError) return { error: e.message };
    throw e;
  }
}

export function fieldsFor(id: CalculatorId): Field[] {
  return calculators[id].fields;
}
