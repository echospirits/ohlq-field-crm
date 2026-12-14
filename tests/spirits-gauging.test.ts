import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  correctProof, interpolatedProof, poundsPerWineGallon, proofGallonsPerPound, wineGallonsPerPound,
} from '../lib/spirits/gauging';
import { correctedProofRows } from '../lib/spirits/table1';
import { wineFactors } from '../lib/spirits/table4';

describe('TTB Table 1 hydrometer corrections', () => {
  it('matches TTB and 27 CFR §§ 30.23, 30.61 and 30.64 worked examples', () => {
    assert.equal(interpolatedProof(80.32, 68.36), 76.576);
    assert.equal(interpolatedProof(192.82, 72.15), 189.972);
    assert.equal(correctProof(80.32, 68.36), 76.6);
    assert.equal(correctProof(192.82, 72.15), 190);
    assert.equal(correctProof(193, 75), 189.5);
    assert.equal(correctProof(92, 75), 85.5);
  });

  it('uses two independent differences and rounds half tenths up only at the end', () => {
    // 73.3 + 0.7 × 1.0 − 0.76 × 0.5 = 73.62. Using a fourth cell would give 73.7.
    assert.equal(correctProof(80.7, 75.76), 73.6);
    assert.equal(correctProof(80.05, 60), 80.1);
    assert.equal(correctProof(80.049, 60), 80);
    assert.equal(correctProof(80, 69.5), 75.8);
    assert.equal(correctProof(76, 1), 101.9);
    assert.equal(correctProof(206, 100), 199.6);
    assert.equal(correctProof(0, 60), 0);
  });

  it('keeps whole readings aligned and preserves every tenth at 60°F', () => {
    for (let n = 0; n <= 2000; n++) assert.equal(correctProof(n / 10, 60), n / 10);
    let readings = 0;
    for (const [proof, [firstF, values]] of correctedProofRows.entries()) {
      for (const [offset, tenths] of values.entries()) {
        if (tenths == null) continue;
        const temperature = firstF + offset;
        const corrected = correctProof(proof, temperature);
        assert.ok(corrected >= 0 && corrected <= 200);
        assert.equal(corrected, tenths / 10);
        readings++;
      }
    }
    assert.equal(readings, 17_365);
  });

  it('rejects missing or disputed cells even when needed only for interpolation', () => {
    for (const [proof, temp] of [[75, 30], [206, 97], [205.5, 97], [0, 60.1],
      [95, 27], [126, 5], [130, 21], [94.5, 27], [126, 4.5]]) {
      assert.throws(() => correctProof(proof, temp), /Table 1/);
    }
    for (const invalid of [NaN, -Infinity, Infinity, -1, 207]) {
      assert.throws(() => correctProof(invalid, 60), RangeError);
      assert.throws(() => correctProof(80, invalid), RangeError);
    }
    assert.throws(() => correctProof(80, 0), RangeError);
    assert.throws(() => correctProof(80, 100.01), RangeError);
  });
});

describe('TTB Table 4 at 60°F', () => {
  it('matches 27 CFR § 30.64 tank and dilution examples', () => {
    assert.equal((81_000 * wineGallonsPerPound(190)).toFixed(1), '11921.6');
    assert.equal((81_000 * proofGallonsPerPound(190)).toFixed(1), '22650.8');
    const finalWeight = 1000 * proofGallonsPerPound(200) / proofGallonsPerPound(190);
    assert.equal((finalWeight - 1000).toFixed(2), '82.03');
    assert.equal(wineGallonsPerPound(85.5), 0.12676);
    assert.equal(proofGallonsPerPound(85.9), 0.10892);
    assert.equal(proofGallonsPerPound(85), 0.10770);
  });

  it('preserves water, interpolates between entries and never extrapolates', () => {
    assert.equal(poundsPerWineGallon(0), 8.32823);
    assert.equal(proofGallonsPerPound(0), 0);
    assert.equal(proofGallonsPerPound(0.5), 0.00060);
    assert.ok(Math.abs(wineGallonsPerPound(85.55) - 0.126765) < 1e-12);
    for (const factor of [wineGallonsPerPound, proofGallonsPerPound, poundsPerWineGallon]) {
      for (const invalid of [NaN, -Infinity, Infinity, -0.01, 200.01]) {
        assert.throws(() => factor(invalid), RangeError);
      }
    }
  });

  it('keeps wine and proof factors monotone and weight reversible for all 1,991 entries', () => {
    assert.equal(wineFactors.length, 1991);
    let wine = 0;
    let pg = 0;
    for (let n = 10; n <= 2000; n++) {
      const proof = n / 10;
      const nextWine = wineGallonsPerPound(proof);
      const nextPg = proofGallonsPerPound(proof);
      assert.ok(nextWine >= wine && nextPg > pg);
      assert.ok(Math.abs(nextWine * poundsPerWineGallon(proof) - 1) < 1e-12);
      wine = nextWine;
      pg = nextPg;
    }
    assert.equal(wine, 0.15129);
    assert.equal(pg, 0.30258);
  });
});
