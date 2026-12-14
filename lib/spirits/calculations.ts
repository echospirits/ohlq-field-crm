import { poundsPerWineGallon, proofGallonsPerPound, wineGallonsPerPound } from './gauging';

// Internal units are US wine gallons at 60°F, pounds and US proof.
// The 31 gallon unit is DX5's bbl. It is not a nominal whiskey cask fill.
export const litersPerGallon = 3.785411784;
export const gallonFactors = {
  'US gal': 1, L: 1 / litersPerGallon, mL: 0.001 / litersPerGallon,
  'US fl oz': 1 / 128, '31 gal bbl': 31, hL: 100 / litersPerGallon, dL: 0.1 / litersPerGallon,
};
export const volumeFactors = {
  ...gallonFactors,
  'US qt': 1 / 4, 'US pt': 1 / 8, 'US cup': 1 / 16, 'US tbsp': 1 / 256,
  'US tsp': 1 / 768, 'US fl dr': 1 / 1024, 'in³': 1 / 231, 'ft³': 1728 / 231,
  'yd³': 46656 / 231, 'µL': 1e-6 / litersPerGallon, 'cm³': 0.001 / litersPerGallon,
  'm³': 1000 / litersPerGallon,
};
export const poundFactors = { lb: 1, kg: 1 / 0.45359237, g: 1 / 453.59237, oz: 1 / 16, t: 1000 / 0.45359237 };
export const proofFactors = { proof: 1, '% ABV': 2 };

export function proofGallons(gallons: number, proof: number) {
  return gallons * proof / 100;
}

// Match the observed DX5 cut results: derive PG from volume (even when
// starting on a scale), then use the separately rounded Table 4 PG/lb
// factor for the final weight per 27 CFR §30.64. Use weight for dosing.
// DX5's inferred water volume conversion is approximate, 8.34 lb/US gal.
export function planCut(basis: 'gallons' | 'pounds' | 'targetGallons' | 'targetPounds',
  amount: number, current: number, target: number) {
  if (!(amount > 0 && current > 0 && target > 0 && target <= current && current <= 200)) {
    throw new RangeError('Use a positive amount and a target between zero and the current strength.');
  }
  const sourceFactor = wineGallonsPerPound(current);
  const finalFactor = proofGallonsPerPound(target);
  const unchanged = target === current;
  let startGallons: number;
  switch (basis) {
    case 'gallons': startGallons = amount; break;
    case 'pounds': startGallons = amount * sourceFactor; break;
    case 'targetGallons': startGallons = amount * target / current; break;
    case 'targetPounds': startGallons = unchanged ? amount * sourceFactor : amount * finalFactor * 100 / current; break;
  }
  const startPounds = basis === 'pounds' ? amount : startGallons / sourceFactor;
  const pg = proofGallons(startGallons, current);
  const finalGallons = basis === 'targetGallons' ? amount : startGallons * current / target;
  const finalPounds = unchanged ? startPounds : basis === 'targetPounds' ? amount : pg / finalFactor;
  const waterPounds = finalPounds - startPounds;
  // Both table columns are rounded to 0.00001 gal/lb. A tiny apparent dose
  // can be entirely due to their independent rounding, even when positive.
  const factorUncertainty = 0.000005 * (startPounds / sourceFactor + finalPounds / finalFactor);
  if (!unchanged && waterPounds <= factorUncertainty) {
    throw new RangeError('This change is too small for the published weight factors. Recheck both strengths.');
  }
  return { startGallons, startPounds, waterPounds, waterGallons: waterPounds / 8.34, finalGallons, finalPounds, pg };
}

// DX5's two-spirit estimate adds volumes and conserves proof gallons.
// Do not use it for water additions, where contraction matters.
export function mingle(a: number, proofA: number, b: number, proofB: number) {
  const gallons = a + b;
  const proof = (a * proofA + b * proofB) / gallons;
  return { gallons, proof, pg: proofGallons(gallons, proof) };
}

export function bottleYield(gallons: number, current: number, target: number, bottleGallons: number, caseSize: number) {
  const finished = gallons * current / target;
  const yieldCount = finished / bottleGallons;
  // Snap to a whole bottle only within floating-point noise of an exact fill.
  const nearest = Math.round(yieldCount);
  const exactFill = Math.abs(yieldCount - nearest) <= 4 * Number.EPSILON * yieldCount;
  const whole = exactFill ? nearest : Math.floor(yieldCount);
  if (!Number.isSafeInteger(whole)) throw new RangeError('Check the batch volume and bottle size.');
  return { finished, yieldCount, whole, cases: Math.floor(whole / caseSize), loose: whole % caseSize,
    remaining: exactFill ? 0 : (yieldCount - whole) * bottleGallons };
}

// Brewer's Friend alternate ABV equation, with the SG approximation applied
// separately to both Brix readings. Alcohol correction for refractometers
// is an instrument step, not part of this estimate.
export function fermentationABV(start: number, end: number, brix: boolean) {
  const gravity = (reading: number) => brix ? 1 + reading / (258.6 - reading * 227.1 / 258.2) : reading;
  const og = gravity(start);
  const fg = gravity(end);
  return (76.08 * (og - fg) / (1.775 - og)) * (fg / 0.794);
}

export function spiritWeight(gallons: number, proof: number) {
  return gallons * poundsPerWineGallon(proof);
}
