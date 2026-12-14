import { correctedProofRows } from './table1';
import { wineFactors } from './table4';

// 27 CFR § 30.66, weight in air at 60°F. Table 4 starts at 1.0 proof.
const WATER_LB_PER_GALLON = 8.32823;

function proofTenthsAt(proof: number, temperatureF: number): number {
  const [firstF, tenths] = correctedProofRows[proof];
  const value = tenths[temperatureF - firstF];
  if (value == null) {
    throw new RangeError('No reliable Table 1 value for this combination. Take a new reading closer to 60°F.');
  }
  return value;
}

/**
 * Apply instrument calibration corrections before calling. Dissolved solids
 * can obscure true proof, in which case this returns apparent proof only.
 * 27 CFR §§ 30.23, 30.61 use two differences measured from the same cell.
 * https://www.ttb.gov/regulated-commodities/beverage-alcohol/distilled-spirits/proofing-page-interpolation-table
 */
export function interpolatedProof(observedProof: number, temperatureF: number): number {
  if (!Number.isFinite(observedProof) || observedProof < 0 || observedProof > 206) {
    throw new RangeError('Enter a hydrometer reading from 0 to 206 proof.');
  }
  if (!Number.isFinite(temperatureF) || temperatureF < 1 || temperatureF > 100) {
    throw new RangeError('Enter a temperature from 1°F to 100°F.');
  }

  const proof = Math.floor(observedProof);
  const temp = Math.floor(temperatureF);
  const base = proofTenthsAt(proof, temp);
  const proofStep = proofTenthsAt(Math.ceil(observedProof), temp) - base;
  const tempStep = proofTenthsAt(proof, Math.ceil(temperatureF)) - base;
  const tenths = base + (observedProof - proof) * proofStep + (temperatureF - temp) * tempStep;
  return Number((tenths / 10).toFixed(11));
}

// Round only the final proof to the nearest tenth per 27 CFR § 30.23.
export function correctProof(observedProof: number, temperatureF: number): number {
  const tenths = interpolatedProof(observedProof, temperatureF) * 10;
  // Remove binary floating-point noise at exact half-tenths before rounding up.
  return Math.round(Number(tenths.toFixed(10))) / 10;
}

function factorAt(tenths: number, unit: 'wine' | 'proof'): number {
  const wine = wineFactors[tenths - 10];
  // Table 4 rounds each proof gallon factor separately to five places.
  const scaled = unit === 'wine' ? wine : Math.round(wine * tenths / 1000);
  return scaled / 100_000;
}

// Preserve published factors at every tenth. Between entries interpolate
// for planning estimates, including the interval between water and 1 proof.
function gallonsPerPound(proof: number, unit: 'wine' | 'proof'): number {
  if (!Number.isFinite(proof) || proof < 0 || proof > 200) {
    throw new RangeError('Enter a proof from 0 to 200.');
  }
  if (proof < 1) {
    const water = unit === 'wine' ? 1 / WATER_LB_PER_GALLON : 0;
    return water + proof * (factorAt(10, unit) - water);
  }
  const tenths = proof * 10;
  const lo = Math.floor(tenths);
  const lower = factorAt(lo, unit);
  const upper = factorAt(Math.ceil(tenths), unit);
  return lower + (tenths - lo) * (upper - lower);
}

export function wineGallonsPerPound(proof: number): number {
  return gallonsPerPound(proof, 'wine');
}

export function proofGallonsPerPound(proof: number): number {
  return gallonsPerPound(proof, 'proof');
}

export function poundsPerWineGallon(proof: number): number {
  return 1 / wineGallonsPerPound(proof);
}
