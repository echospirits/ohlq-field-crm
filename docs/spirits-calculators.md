# Spirits calculators

Open **Production → Calculators** on desktop or **More → Production → Calculators** on a phone. The default tool is Cut to proof. Choose the calculator name on a phone to change tools. A link such as `/production-calculators?tool=bottling` selects a tool without sharing any batch measurements.

Enter each measurement in the unit shown beside it. Input units describe the number entered. Result units convert the answer. Each tool updates as you type and keeps its own draft while you switch tools. Reset clears just that tool. Reload clears all drafts. Calculations run locally in the page. They do not save a batch, post a transaction, or sync with Ollie or DX5.

## Using the estimates

Use net liquid weight, excluding the tank or other container. Use US wine gallons at 60°F for spirit volumes. The barrel option is **31 US gallons**. For a whiskey barrel, enter the measured fill in gallons. US proof is twice percent ABV.

- **Cut to proof** starts from measured volume. **Cut to proof by weight** starts from the scale reading. **Target volume** works backward from the desired finished amount. All three account for contraction. Measure water by weight, add gradually, mix thoroughly and check proof before the final addition. A small difference in strength can be below the precision of the weight factors.
- **Proof temperature correction** expects readings after thermometer and hydrometer calibration corrections. Use an instrument referenced to 60°F. Both corrected proof to the nearest tenth and the intermediate value are shown. Sugar, extracts and other dissolved solids can obscure proof. These tools do not determine obscuration.
- **Mingle spirits** estimates two lots by adding their volumes, as in DX5. Actual volume can change. Verify the blend. Use a cut calculator for water.
- **Fermentation ABV** estimates alcohol from a start and end reading on the same scale. Correct final refractometer readings for alcohol first. Use a separate measurement to confirm actual strength.
- **Bottling batch estimator** defaults to 750 mL and six bottles per case. Both are editable. It assumes no overfill or process loss. Full bottles and full cases use the unrounded fill count.
- **Spirit volume by weight**, **Spirit weight by volume**, **Proof gallons** and **Volume conversion** handle gauge and unit conversions. Weight ounces and US fluid ounces are separate units.

These are planning estimates. Verify actual measurements before making a batch adjustment or using results in official records.

## Reference checks

The following synthetic inputs were checked in all eleven standalone DX5 calculators on December 14, 2026. The [calculator tests](../tests/spirits-calculators.test.ts) cover the observed examples, validation and unit changes. Observations establish the behavior of those examples only.

| Tool | Input | Check |
| --- | --- | --- |
| Cut to proof | 100 US gal, 120 → 80 proof | 428.313 lb water, 150 US gal finished |
| Cut to proof by weight | 1,000 lb, 120 → 80 proof | 563.103 lb water, 197.205 US gal finished |
| Target volume | 100 US gal at 80 proof from 120 proof | 66.667 US gal spirit and about 34.238 US gal water |
| Mingle spirits | 50 US gal each at 190 and 40 proof | 100 US gal at 115 proof, additive estimate |
| Proof temperature correction | 80.32 proof at 68.36°F | 76.576 before rounding, 76.6 proof |
| Spirit volume by weight | 1,000 lb at 120 proof | 131.47 US gal and 157.76 PG |
| Spirit weight by volume | 100 US gal at 120 proof | 760.630 lb |
| Proof gallons | 100 US gal at 120 proof | 120 PG |
| Volume conversion | 1 US gal | Neat uses exactly 3.785411784 L. DX5 showed about 3.785412534 L |
| Fermentation ABV | 1.060 → 1.010 SG or 20 → 5 °Brix | 6.77% or 8.94%, respectively |
| Bottling batch estimator | 100 US gal at 120 proof to 750 mL at 80 proof | 757.08 bottle equivalents, 757 full bottles |

## Calculation sources and limits

- [TTB Table 1](https://www.ttb.gov/system/files/images/pdfs/foia_Gauging_Manual_Tables/Table_1.pdf) and the [TTB interpolation example](https://www.ttb.gov/regulated-commodities/beverage-alcohol/distilled-spirits/proofing-page-interpolation-table) supply the 60°F correction. Neat uses two differences from the same whole-number cell. The supported range is 1–100°F, subject to the actual cells available. Three disputed cells (126 proof at 5°F, 130 at 21°F and 95 at 27°F) and interpolations needing those cells return no result.
- [Table 4](https://www.ttb.gov/system/files/images/pdfs/foia_Gauging_Manual_Tables/Table_4.pdf) and the [federal worked examples](https://www.law.cornell.edu/cfr/text/27/30.64) supply the net weight factors. Federal numeric tables were digitized by [UC Davis](https://miller.engineering.ucdavis.edu/resources). Neat interpolates between tenths for planning. Below 1 proof the estimate interpolates from water to the first row. The [gauging tests](../tests/spirits-gauging.test.ts) cover published examples and the usable table ranges.
- As described by [FIVE x 5](https://support.distillx5.com/hc/en-us/articles/115005177405-Definitions-Hygroscopic-Exchange-Read-Time-30-secs), the cuts use Table 4. From measured volume, multiply gallons by proof divided by 100. From measured weight, first derive volume with the wine gallon factor. Divide the resulting PG by the target PG per pound and subtract starting pounds. The inferred water conversion is approximately 8.34 lb/US gal. The standalone weight gauge uses the separately rounded PG factor directly, so its 157.76 PG can differ slightly from the cut calculation's 157.764 PG for the same sample.
- Both [Brix readings convert to gravity](https://www.brewersfriend.com/plato-to-sg-conversion-chart/) before applying the [alternate ABV equation](https://www.brewersfriend.com/abv-calculator/). This combination matched all nine observed examples. See [refractometer correction](https://www.brewersfriend.com/refractometer-calculator/) for the instrument limitation.
- Neat uses [US liquid units](https://www.nist.gov/system/files/documents/2026/12/08/appc-27-HB44-20261202.pdf#page=25) and the exact 231 cubic inches per gallon. It keeps full precision until display.

## Access and verification

The page checks the active organization and existing core CRM access server-side. The standard non-taster rule applies. No additional pilot enrollment, migration, new dependency, credential or provider connection is needed. The calculator list is in the Production navigation group on desktop and mobile.

There was no prior Neat calculator surface. The reference is the original DX5 panel. In Neat the default cut takes three entries and no submit step. The water weight and volume appear together. Inputs persist across tool switches and browser Back within this page. Browser verification uses local synthetic sessions and the built application. It cannot verify live batch outcomes or actual operator acceptance.

December 14 validation passed 63 focused checks, all 1,760 tests, strict type checking and the Next build. Headless Chrome exercised all eleven tools at 390 × 844 and 1440 × 900 in both themes, plus 320-pixel reflow. Checks included unit selection, keyboard navigation, focus return, reset, draft retention, errors and the empty state. At 390 pixels the default cut shows the water amount, final weight and finished volume in the first viewport. Synthetic signed-out, inactive, foreign, taster and missing-feature requests did not receive calculator content.
