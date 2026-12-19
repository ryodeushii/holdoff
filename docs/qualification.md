# Hantek 6204BD qualification from saved captures

Scope: one PCB V1.00 / FPGA E005 unit. All analysis here uses saved ADC bytes. The local recordings under `captures/` are not published with the app. See [hardware observations](hardware.md) for the acquisition setups.

## ADC interleaving

Three CH4 compensation captures per rate, 16,384 samples each, DC ×1, 0.5 V/div. The two plateau windows were `[992,6992)` and `[9392,15392)`, using zero-based sample indices. Spread is the largest minus smallest mean over index classes `i mod 4`. These classes are observable; they are not a physical ADC lane map.

| Nominal rate | CH4 low spread (ADC codes) | CH4 high spread (ADC codes) | CH4 high minus low (ADC codes) |
| --- | ---: | ---: | ---: |
| 250 MS/s | 0.003–0.006 | 0.002–0.011 | 102.992–102.996 |
| 500 MS/s | 0.961–0.992 | 1.287–1.795 | 103.914–104.059 |
| 1 GS/s | 0.016–0.039 | 0.111–0.212 | 102.945–102.984 |

None of these plateau samples were within one code of either rail. At 500 MS/s, the high plateau spread corresponds to **26.7–37.2 mV** using the estimated 20.704 mV/code scale. At 1 GS/s it corresponds to **2.3–4.4 mV**. The CH4 high-minus-low step at 500 MS/s was about **0.9–1.0% larger** than at 250 MS/s, on this source and range.

Six CH3 loopback records used a 100 kHz square at 0.2 V/div. The plateau windows were 3–1 µs before T and 1–3 µs after T. At 500 MS/s, the low/high spreads were **0.428/0.668 codes** at 0.4 Vpp requested and **1.060/0.732 codes** at 1 Vpp requested. At the other two rates, all CH3 spreads were below 0.4 codes. The CH4 pattern is not a correction for CH3. The [fast acquisition observations](hardware.md#fast-acquisition-on-v100e005) also tested CH3 and CH4 with two inputs enabled; the table above is single-input only.

### CH3 near three levels of a slow sine

The `captures/ch3-interleave/manifest.json` sessions use CH3 alone at 0.2 V/div, ×1 DC, with a reported 1 kHz, approximately 1 Vpp sine. Each configuration has three rising-trigger frames of 16,384 raw slots. The trigger levels label neighborhoods on a changing signal, not independently established DC voltages. All frames triggered and had zero near-rail samples.

Each frame has 4,096 complete groups of four. Subtract the group mean before averaging the residual in each class. Each class sees every group mean once, so this is equivalent to subtracting the full-frame mean from its raw class mean. It leaves the within-frame spread unchanged. A 1 kHz, 1 Vpp sine moves at most about 0.0023 codes across three sample intervals at 500 MS/s, using the estimated conversion. That is small relative to the measured spreads, so no sine fit or slope correction is needed.

Vectors below list classes 0 through 3 in ADC codes, averaged over the three repeats. Spread is the range of the three per-frame peak-to-peak spreads, not the spread of the averaged vector.

| Rate | Trigger level | Raw class means | Mean residuals after group centering | Per-frame spread |
| --- | ---: | --- | --- | ---: |
| 500 MS/s | −0.3 V | 90.199, 90.638, 90.507, 90.758 | −0.326, +0.113, −0.019, +0.232 | 0.507–0.585 |
| 500 MS/s | 0 V | 126.145, 126.167, 126.234, 126.281 | −0.062, −0.040, +0.027, +0.075 | 0.117–0.198 |
| 500 MS/s | +0.3 V | 163.001, 162.510, 162.933, 162.824 | +0.184, −0.307, +0.116, +0.007 | 0.487–0.595 |
| 1 GS/s | −0.3 V | 90.933, 91.026, 91.008, 90.983 | −0.055, +0.039, +0.021, −0.005 | 0.036–0.130 |
| 1 GS/s | 0 V | 126.030, 126.190, 126.159, 126.173 | −0.108, +0.052, +0.021, +0.035 | 0.139–0.206 |
| 1 GS/s | +0.3 V | 162.590, 162.705, 162.687, 162.806 | −0.107, +0.008, −0.010, +0.109 | 0.197–0.251 |

At 500 MS/s, class 0 was lowest in all three negative-level records and class 1 was lowest in all three positive-level records. The largest spreads at 500 MS/s and 1 GS/s were 0.595 and 0.251 codes (about 4.9 and 2.1 mV estimated). A single class correction would not match all levels.

**Disposition:** Keep fast interleaving experimental. These records show configuration- and level-dependent bias. They cannot separate DC offset mismatch, gain mismatch and sample-time mismatch. Do not apply a fixed lane or trigger-position correction.

**Equipment still needed:** A stable precision DC source and DMM for zero and both polarities across ranges. A low-distortion external RF source with a characterized reference clock and matched 50 Ω path for frequency-dependent spurs and lane timing. Repeat on each input and supported input count after warm-up.

## Generator fidelity

The 15 [periodic waveform captures](hardware.md#periodic-waveform-spectra) used direct OUT-to-CH3 loopback, 1 Vpp requested, zero offset. Repeating the analysis on raw codes put the best matching period 2–3 samples below nominal. The nominal acquisition intervals convert those integer lags to 1,000.24 Hz, 5,001.00 Hz and 10,001.60–10,002.40 Hz. These are ratios against the scope's sample clock, not independent oscillator measurements.

| Recipe | Observed across 1, 5 and 10 kHz table rates |
| --- | --- |
| Multitone | Third/first amplitude: 0.3011–0.3023 (requested 0.3000) |
| 50% AM | First sideband/carrier: 0.2540–0.2551 on both sides (ideal 0.2500) |
| FM, two cycles peak deviation | First sideband/carrier: 0.5737–0.5763 on both sides |
| Linear 2–24 cycle chirp | Magnitude cosine similarity: 0.999981–0.999994 over bins 1–30 |
| Seed-1 noise | Magnitude cosine similarity: 0.999741–0.999916 over bins 1–90 |

For the last two rows, compare unwindowed magnitudes over four observed periods to the matching 4,096-point recipe, excluding DC. The earlier FFT of the noise returns measured 83–114 mV RMS between 2,048 and 4,096 times the repetition rate. That is above the table's nominal Nyquist frequency. Low-bin agreement does not rule out generator images, ADC aliasing, or high-frequency roll-off.

The [amplitude tests](hardware.md#expanded-generator-range) measured 0.787 Vpp at 25 MHz for a 1 Vpp request, and 7.288 Vpp at 1 kHz for a 7 Vpp request. The latter reached −3.717 V and +3.571 V in estimated volts. Neither result isolates generator error from the analog input path or its voltage conversion. The [burst captures](hardware.md#finite-bursts) do not cover the full burst and cannot verify cycle count.

**Disposition:** Loopback supports the tested low-frequency waveform shapes. It does not qualify output amplitude, offset, phase, frequency, burst count or spectral purity under load.

**Equipment still needed:** A calibrated oscilloscope or digitizer independent of the 6204BD, a frequency counter with a known reference, and characterized high-impedance and 50 Ω loads. Use a spectrum analyzer or independent digitizer with enough bandwidth to separate harmonics and images from acquisition aliasing. Record the full burst on the independent instrument to check cycle count and shutdown timing.

## Channel skew and relative response

Re-fitting raw CH3/CH4 bytes with the same sine-fit algorithm reproduced all 60 saved points from the branch-reversal, return and divider runs. Largest numerical changes from saved values were below `3e-15` dB and `2e-13` degrees. This checks replay, not measurement accuracy.

A is the original DIY split orientation. B reverses the branches. A′ returns to the original orientation. Phase describes CH4 relative to CH3. A phase-equivalent delay is `−phase / (360 × frequency)`, not a constant time shift.

| Frequency | A gain | A′ gain | A phase | B phase | A′ phase | A → A′ apparent delay change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 kHz | +0.2090 dB | +0.2058 dB | +0.294° | +0.172° | +0.190° | +2.89 ns |
| 1 MHz | +0.2606 dB | +0.2291 dB | +1.267° | +0.032° | +0.206° | +2.95 ns |
| 10 MHz | +1.3101 dB | +0.6270 dB | +3.602° | −0.053° | +0.664° | +0.82 ns |

The largest A-to-A′ gain change through 100 kHz was 0.0063 dB. At 10 MHz the restored orientation changed by −0.6831 dB and −2.938°. This failure to repeat invalidates a high-frequency skew estimate based on separating fixed branch and channel terms. The [original branch-reversal notes](hardware.md#branch-reversal) describe that model and its assumptions.

**Disposition:** Do not deskew or equalize channels with these data. Agreement at low frequencies does not validate the high-frequency setup or any other channel pair.

**Equipment still needed:** A characterized two-way splitter, matched coax, appropriate terminations, and a common external sine or fast edge. Repeat A/B/A with unchanged settings, then test all pairs. Verify residual path mismatch with an independent calibrated reference before deriving a correction or uncertainty.

## Voltage and time calibration

The CH4 compensation step above was **2.131–2.154 V** after applying the original 24.15 counts/div estimate. This comparison checks consistency on one waveform. It is not a reading against a known 2.000 V standard. At 1 kHz the shared-source split gave **+0.1411 to +0.1444 dB** CH4/CH3 across A/B/A′, or about **1.64–1.68%** higher CH4 amplitude. That is a relative result at one range. It does not identify which input is closer to the source voltage.

After subtracting the last direct-split gain at each frequency, the nominal 1 kΩ / 1 kΩ divider gave **0.49916–0.50056** from 1 to 100 kHz. This agrees with the nominal ratio within 0.17%, but neither resistor nor loading was measured independently. It is not an absolute gain reference. The [probe checks](../web/src/probe.ts) recognize offset/gain markers, and [acquisition](../web/src/acquire.ts) applies stored trims. Markers do not establish trim validity. The [recording format](../web/src/record.ts) identifies converted values as estimated volts.

**Disposition:** Keep estimated voltage and nominal timing labels. Relative measurements alone do not justify changing stored trims or timebase calibration. The v2 nominal conversion below comes from the vendor read path, not a fit to this unit.

**Equipment still needed:** A traceable DC voltage calibrator or precision source verified with a calibrated DMM, and characterized probe attenuation and terminations. Measure offset and both-polarity gain across ranges, channels and applicable ADC modes. Check AC response separately with a calibrated source. Use an independent oscillator and counter for the sample timebase. Record reference uncertainties and repeatability before reporting accuracy.

### Shorted probes and positive DC sweep

CH3 and CH4, DC ×1, hardware position 128, limiter off, 250 kS/s, 32,768 samples per input. The positive sweep used a power-bank-fed PSU, a series resistor and a Mastech MY68 measuring the same node as both probe tips. After disconnecting the circuit, each tip was shorted to its own ground clip. Two passes covered all 12 ranges in opposite orders. Local `captures/dc-1797438906360` contains 40 positive records (`positive-sweep.json` indexes the setpoints and readings separately) and 24 shorted records (48–71, `zero-sweep.json`). Invalid acquisition margins were excluded.

| V/div | CH3 zero (mV) | CH4 zero (mV) | CH3 AC RMS (mV) | CH4 AC RMS (mV) |
| ---: | ---: | ---: | ---: | ---: |
| 0.002 | 0.638 | 0.374 | 0.283 | 0.247 |
| 0.005 | 0.482 | 0.280 | 0.304 | 0.268 |
| 0.010 | 0.457 | 0.184 | 0.318 | 0.292 |
| 0.020 | 0.379 | 0.139 | 0.414 | 0.289 |
| 0.050 | 0.700 | 0.679 | 0.311 | 0.419 |
| 0.100 | 0.503 | 0.503 | unresolved | unresolved |
| 0.200 | 0.925 | 1.073 | 0.768 | 1.476 |
| 0.500 | 7.130 | 6.925 | 1.405 | 2.475 |
| 1 | 5.034 | 5.034 | unresolved | unresolved |
| 2 | 9.232 | 9.092 | 8.143 | 8.936 |
| 5 | 70.137 | 70.219 | 20.288 | 20.267 |
| 10 | 50.339 | 50.339 | unresolved | unresolved |

Zero is the average indicated voltage across the two passes. AC RMS averages the two within-record standard deviations. A constant ADC code does not establish a noiseless input. At 1 V/div, code 128 itself displays +5.034 mV. Do not interpret that entire reading as analog offset.

At 1 V/div, subtracting the shorted reading and fitting through zero against the eight distinct meter readings from 0.2468 to 3.271 V gave slopes of 1.0312 (CH3) and 1.0395 (CH4). Repeats at a given voltage were averaged before fitting. At the 3.300 V setpoint, the meter indicated 3.271 V and both inputs indicated 3.400 V. The [MY68 manual, §3.1](https://www.atel.com.pl/doc/02933i_Multimetr_cyfrowy_Mastech_MY-68_v_1_2_www.pdf#page=4) specifies ±(0.7% + 2 counts) on the 4 V range, about ±25 mV here under its stated conditions. The meter's calibration status and PSU accuracy were not verified. Zero subtraction alone does not explain the disagreement. These are relative, positive-polarity results, not calibration coefficients.

### Windows conversion audit

The 24.15 counts/div in the web profile came from a **6254BC**, not this 6204BD. The bundled Windows application gives a different nominal slope. These addresses refer to the installed x86 payloads in Hantek 6000 v2.2.7 (20220325), not the separate SDK examples. The three extracted streams passed their installer CRC checks. No Windows program or calibration command was run.

- `HTHardDll.dll` (`c8045d9da953` SHA-256 prefix): `dsoHTGetData` calls `0x10004230`. At `0x100043a2` it loads a raw byte, subtracts 28, multiplies by 1.28, adds 0.5, clamps to 0–255 and truncates. Raw code 128 maps to 128.
- `Scope.exe` (`b18f36eb2579`): `0x440fc0` passes 255 to `CalMean`. `MeasDll.dll` (`252b221c1b03`) at `0x10001ad0` multiplies the mean by V/div × 8 and divides by that argument. The implied linear slope before rounding and clipping is **255 / (8 × 1.28) = 24.90234375 raw counts/div**. This does not imply that the browser should discard samples outside the vendor display span or round them to another byte.
- `Scope.exe` at `0x431870` checks both markers and replaces individual gain words outside 1024 ± 180 with 1024. The web driver checks the markers but uses the selected word directly. `HTHardDll.dll` at `0x10002500` selects the same gain rows (5, 7, 9) and shared versus per-input trims as the web driver. The gain-word difference is a validation gap, not evidence that the unit has corrupt trims.
- The manual (§1.7) specifies 20 minutes of warm-up and **all probes and cables removed from the inputs**. A shorted-tip measurement is not this procedure. The application has a completion branch at `0x430ea0` that calls `0x431820` → `dsoHTWriteCalibrationData` with the offset table. Treat self-calibration as a potential persistent write. It is not a substitute for checking gain against a reference.

To compare slopes, average valid raw bytes at each meter reading, subtract the mean shorted code for that input and range, and fit through zero with equal weight per distinct meter reading. Multiply the slope in counts/V by V/div. Only ranges with at least three readings are shown. The last two columns compare these fits with the Windows linear scale, not a calibrated source.

| V/div | CH3 counts/div | CH4 counts/div | CH3 vs MY68 | CH4 vs MY68 |
| ---: | ---: | ---: | ---: | ---: |
| 0.1 | 24.760 | 24.859 | −0.57% | −0.18% |
| 0.2 | 25.065 | 25.192 | +0.65% | +1.16% |
| 0.5 | 24.936 | 25.039 | +0.14% | +0.55% |
| 1 | 24.904 | 25.104 | +0.01% | +0.81% |
| 2 | 24.978 | 24.927 | +0.30% | +0.10% |

At 1 V/div and the 3.271 V meter reading, using raw center 128 and this slope gives 3.293 V on both channels. This is an offline estimate, not a new measurement. The test covers centered, positive DC in four-lane mode. It does not establish off-center zero, trigger thresholds, or absolute accuracy. New acquisitions use this linear scale. The browser preserves raw headroom and does not apply the vendor's display clipping or integer rounding.

### Shorted-input hardware position

Local records 72–109 in `captures/dc-1797438906360` used 4,096 samples, Auto, zero trigger level, DC ×1, no bandwidth limit and CH3/CH4 shorted to their own grounds. Count the raw mean after excluding stale slots. At 0.2 V/div the four-lane means at positions 0, 64, 128, 192 and 255 were approximately 28, 78, 128, 178 and 227. At 0.5 V/div they were approximately 87–88, 107–108, 128, 147–148 and 166–167. A position-64 pass over all twelve ranges also showed reduced travel at 50 mV/div and 5 V/div.

| ADC mode | CH3/CH4 raw means at 64 → 192, 0.2 V/div | At 64 → 192, 0.5 V/div |
| --- | --- | --- |
| Four lanes | 78.0–78.1 → 177.9–178.0 | 107.0–108.0 → 147.0–148.0 |
| Two lanes | 78.9–79.3 → 177.9–178.6 | 109.0 → 146.0 |
| One lane | 79.6–79.9 → 179.0–179.2 | 111.2–111.3 → 144.0 |

The v2 model uses center 128 and 50 codes per 64 position steps, except 50 mV/div, 0.5 and 5 V/div (20, 18.5 or 16.5 codes for four, two or one lane). Only the 0.5 V/div narrow range was checked in fast modes. These are approximate slopes, not per-input zero adjustments. At 2 mV/div and position 64, CH3 averaged 86.75 rather than 78. A centered short also had a positive offset. Validate the actual range before making small DC measurements. Trigger programming uses the inverse of the same model; this does not verify comparator accuracy.

### Conversion v2 replay and hardware checks

In headed Chrome, records 110–121 used the production build. With both probes shorted, a temporary CH3 test fit (gain 0.75, offset +125 mV) gave a mean of +124.98 mV. Disabling it returned CH3 to −0.01 mV. This tests the software path, not physical accuracy. No correction was left active. At 2 mV/div, CH4 noise triggered at +0.4 mV and Auto returned an untriggered frame at +6 mV. This is a threshold sanity check, not a calibrated crossing test.

All four inputs returned 4,096 samples together at 1.25 MS/s, in pairs at 500 MS/s and individually at 1 GS/s. Only CH3 and CH4 had shorted probes. CH1 and CH2 had no known reference, so this checks acquisition, not their zero or gain. A fresh Node process loaded and re-decoded 110 historical and 12 v2 session exports. All 5,070,848 sample slots, including gaps, matched the saved values. Applying nominal v2 conversion offline to both original 3.271 V endpoint captures gave 3.293 V on both channels.

### Four-input zero comparison on v2

The same shorted ×1 probes moved to CH1 and CH2 with the PSU off. Local records 122–145 repeat the two opposite-order passes from records 48–71, at 250 kS/s and 32,768 slots per input. `all-zero-v2.json` compares both pairs from raw bytes using `(code − 128) × V/div / 24.90234375` on valid slots only. These were separate runs, not simultaneous readings. Each cell gives mean offset / within-record AC RMS, in mV, averaged across passes.

| V/div | CH1 | CH2 | CH3 | CH4 |
| ---: | ---: | ---: | ---: | ---: |
| 0.002 | +0.401 / 0.280 | −0.078 / 0.329 | +0.609 / 0.274 | +0.353 / 0.239 |
| 0.005 | +0.384 / 0.297 | −0.155 / 0.369 | +0.443 / 0.294 | +0.248 / 0.260 |
| 0.010 | +0.277 / 0.315 | −0.286 / 0.459 | +0.394 / 0.308 | +0.130 / 0.283 |
| 0.020 | +0.118 / 0.364 | −0.333 / 0.675 | +0.270 / 0.402 | +0.038 / 0.281 |
| 0.050 | −0.023 / 0.324 | −0.863 / 1.649 | −0.022 / 0.302 | −0.042 / 0.407 |
| 0.100 | −0.001 / 0.100 | −0.012 / 0.309 | constant | constant |
| 0.200 | +2.461 / 3.609 | −4.611 / 7.265 | −0.079 / 0.745 | +0.064 / 1.432 |
| 0.500 | −0.061 / 1.413 | −10.210 / 16.862 | −0.093 / 1.363 | −0.292 / 2.401 |
| 1 | constant | constant | constant | constant |
| 2 | −0.064 / 2.252 | −16.538 / 32.317 | −0.811 / 7.897 | −0.947 / 8.666 |
| 5 | −0.156 / 5.600 | −28.066 / 69.161 | −2.060 / 19.675 | −1.980 / 19.654 |
| 10 | constant | constant | constant | constant |

Constant means only code 128 was observed. At 0.5 V/div, CH2 returned only codes 126 and 128. Code 126 accounted for 11,585 of 32,748 valid samples going up and 5,068 of 32,748 going down. This is a change in code occupancy, not proof of analog noise or a defective input. Do not apply a fixed correction from these readings. The shorted-input test does not measure gain.

### Native self-calibration and reversible zero trials

The Windows program and installed DLLs are the same payloads identified in the [conversion audit](#windows-conversion-audit). The manual, §1.7, specifies a 20-minute warm-up, no input cables, and recalibration after a 5 °C ambient change. This is separate from adjusting a ×10 probe on the compensation output. The software does not know the power-on time or measure ambient temperature.

- In `Scope.exe`, `0x430c10` saves the current selection, requests 4,096 samples, enables one input, selects row 5 and timebase index 6 and starts at DAC word 60,000. `0x454e35` dispatches between two algorithms. The `0x430650` path matches this unit's 12-row table and markers. The other path (`0x430020`) must not be assumed equivalent.
- The loop checks ready bit 1, sleeping 6 ms between polls, with a timeout after 1,000 retries. It reads a frame and adds `255 − position` to the signed `CalAverage` result. A jump greater than 250 after integer truncation skips that update. It treats values below 0.5 as 0 and above 254.6 as 255. The low search subtracts from the DAC word until it reaches 0. The high search starts at that low endpoint and adds until it reaches 255.
- For rows 5, 8 and 11 (0.1, 1 and 10 V/div), `0x4305c0` returns 72. Truncate 72 times the distance to the target, reduce the step to 20% rounded to nearest within seven codes of the target and use at least one DAC count. The loop advances through those rows for timebase indices 6, 7 and 8 (1 GS/s, 500 MS/s and 250 MS/s) before moving to the next selected input. Endpoint pairs start at byte `24 × (12 × channel + row) + 4 × slot`, using zero-based indices.
- Completion sets `0xfbcf`. `0x430ea0` can write the 577-word table or discard and reread it, then restores acquisition settings. The temporary gain bypass at `0x437300` uses unity words. This is offset feedback from the input path. No independent known-voltage stimulus was identified. The separate gain table is not a measured gain reference.

The basic zero trial models the vendor search offline against a linear response between saved endpoints. This checks convergence, **not** physical endpoint accuracy. It does not send the 60,000 seed, drive the input to either rail, bypass stored gain or issue a persistent write. The live comparison omits stale samples and tests each group at its most sensitive range. At 2 and 5 mV/div the zero trial and center preview compare four non-overlapping blocks of 16 frames each. Other ranges use four individual frame means. The spread limit is one raw code across the four measurements. Every individual frame mean must remain within ±24 codes of center, even when averaging would hide an excursion. This does not change the separate endpoint search. It shifts both endpoint words together by at most 256 DAC counts in a private copy. It compares all ranges in that group, then reacquires the sensitive range with original coefficients. A trial requires stable readings, a repeatable reduction of more than half a code and no other range worsening by more than half a code. A check result is not traceable calibration. Recheck with the intended wiring, position and input combination before relying on it.

#### Bare-input validation

**Provenance:** The owner ran self-calibration roughly two years before these checks. The offset table is that previous user calibration, not a known factory baseline. Matching the pre-repair image establishes preservation, not manufacturing origin or accuracy. The gain table's origin is unknown. Restoring the backup restores the previous state only.

V1.00/E005, 2026-12-16. USB powered, all four BNC inputs bare, DC coupling, ×1, position 128. No external voltage source. The browser downloaded 1,154 offset and 578 gain bytes. The concatenated SHA-256 matched the corresponding slices of the pre-repair image before testing and on a fresh USB read after rollback. The backup and individual reports are private.

The first attempt stopped on CH2 at 1 GS/s. Two subsequent runs measured +24.71 and +24.80 raw codes at 2 mV/div. The browser excludes the entire group if any baseline frame mean exceeds ±24 codes or the four means span more than one code. It continues measuring other groups. A sample farther than 64 codes from center or a frame standard deviation above eight codes stops the scan. A deliberate Stop during a temporary shift returned without activating a profile.

Each complete pass covered 144 settings: four inputs, three converter speeds and twelve ranges. Pass one accepted 11 of 36 shared DAC groups and excluded 11. Pass two accepted 12 and excluded 12. The same 11 groups improved in both runs. At the most sensitive range in each of those groups, absolute mean errors went from 0.74–1.85 codes to at most 0.10 codes across both passes.

| Input | MS/s | V/div | Stored → trial, pass 1 (codes) | Stored → trial, pass 2 (codes) |
| --- | ---: | ---: | ---: | ---: |
| CH1 | 1000 | 0.2 | +1.28 → −0.03 | +1.30 → −0.02 |
| CH1 | 1000 | 2 | +1.24 → −0.03 | +1.27 → −0.02 |
| CH2 | 1000 | 0.2 | +1.14 → −0.01 | +1.25 → −0.03 |
| CH2 | 1000 | 2 | +1.28 → −0.04 | +1.34 → −0.08 |
| CH2 | 500 | 0.2 | +0.82 → −0.04 | +0.82 → −0.07 |
| CH3 | 1000 | 0.2 | +1.43 → −0.03 | +1.53 → −0.05 |
| CH3 | 1000 | 2 | +1.83 → −0.08 | +1.85 → −0.10 |
| CH4 | 1000 | 0.2 | +1.08 → +0.03 | +1.23 → −0.01 |
| CH4 | 1000 | 2 | +1.53 → −0.07 | +1.60 → −0.10 |
| CH4 | 500 | 0.2 | +0.74 → −0.03 | +0.81 → −0.08 |
| CH4 | 500 | 2 | +0.97 → −0.04 | +0.93 → −0.01 |

A separate **Single** acquisition on CH3 at 1 GS/s, 0.2 V/div measured −0.4862 mV with pass two enabled and +11.56 mV after switching back to the stored calibration. These are nominal voltages, not a gain check. The checks do not establish temperature stability, long-term repeatability, other hardware positions or simultaneous-channel performance.

### Persistent scope offsets

**Status: center correction passed RAM retesting, physical save and immediate readback. Both calibration tables persisted after power cycling. Physical rollback remains unverified. Independent endpoint search produced no candidate.** The previous bare-input measurements are center shifts, not endpoint-search or write results. Never use a probe-zero measurement, two-point voltage fit or a different device’s table as scope self-calibration data.

The hosted page omits **Review save** and **Review restore** and cannot write the EEPROM. Read-only checks, backup download and RAM previews remain. Use a local build to save or restore offsets.

The installer and SDK are not interchangeable. `Scope.exe` passes 577 words at `0x430f13` and requests a reread at `0x430f2e`. Installed 2.2.7 `HTHardDll.dll` (SHA-256 prefix `c8045d9da953`) reads at `0x10005850` and writes at `0x100058d0` without adjusting the words. Its position path `0x10006320 → 0x10006240` interpolates and sends the DAC word directly, with 20 ms settling. The x86 SDK copy at `0x10005a60` instead adds five to the first 576 words on write. Do not apply that bias.

**Averaging and ties.** The installed x86 `MeasDll.dll` (SHA-256 prefix `252b221c1b03`) exports `CalAverage` at `0x10001040`. Above 500 samples it skips 16 signed words on each end, sums the remaining words in a 64-bit accumulator and divides by their count. `Scope.exe` calls it once per acquired frame at `0x4306ca`. After the position adjustment it compares the result with 0.5 at `0x430738` and 254.6 at `0x43077a`. Both rail tests are strict. Equality is not a rail. The Windows path does not require independent repeated agreement around a threshold.

The browser endpoint preview uses the same middle 4,064 samples of each 4,096-sample record. Four frames screen each DAC setting. If any normalized mean lies within 0.25 code of a threshold, the batch grows to 16. The median guides the next bounded step. The fourth and thirteenth sorted values must both lie strictly on the same side of the threshold (at least 13 of 16 agreeing). A spread over one code, a tie or a straddling interval cannot establish a boundary. This observed interval is not a calibrated confidence interval: successive records may be correlated. The search can probe neighbors four DAC counts away but must resolve each bracket within eight counts. Both sides must independently repeat after visiting the opposite rail. The center comparison remains mandatory.

The installed DLL splits 1,154 bytes into 1,024 and 130. The running FX2 firmware handles vendor/device OUT `A2` at `0x02b5`, with the absolute EEPROM byte address in `wValue`, index zero. It consumes up to 64 bytes per control packet and programs bytes individually with I²C acknowledgement polling (`0x108b → 0x0ee5 → 0x1055`). A successful USB transfer or intact marker does not prove a complete write. This is not the generic FX2 loader or Vend_Ax.

**Preview** measures a stable baseline, then brackets low and high transitions with unity gain, no more than 256 DAC counts either side of the stored endpoints. It repeats the boundaries, checks improvement at center with the stored gain across the affected ranges, and rechecks the old setting. It attempts to restore normal settings even on Stop. This bounded method is not identical to the vendor sweep. No accepted changes means no save. Reconnect if volatile restoration fails.

**Review** requires the original 1,732-byte backup. It checks V1.00, E005, the supported C2 header and program records, two full matching 8 KiB reads and the current table identity. A typed confirmation is tied to the proposed full image. The app repeats the checks in a new USB session before committing. Only changed four-byte endpoint pairs in the 36 base groups are eligible. It never writes either marker, the gain table, other rows, firmware or boot header. It checks each pair immediately and compares the entire image twice afterward.

**Recovery** requires the previous backup and the same browser origin’s latest receipt. The receipt records the intended pairs and pre/post image hashes before writing. Keep both; clearing site data can remove rollback evidence. On interruption, keep USB power connected, stop other clients and do not retry. Read stored tables, select the pre-change backup and use **Review restore**. Each affected byte must be either the old or intended value and the rest of EEPROM must match. Unknown damage requires independent inspection. Restoration also needs typed confirmation. Neither operation is atomic.

#### Span-preserving center preview

The center preview checks all 144 single-input settings per pass. Both words move by the same signed amount, at most 256 DAC counts. The first pass fits a correction. The next two retest that exact shift after cycling through the other groups. Compare every pair of passes: a change greater than one raw code in any baseline or corrected mean disqualifies the group. Reject a changed direction, unstable baseline or failed improvement or restoration check. A later pass cannot reinstate a rejected group. Each pass restores the original position after each shifted group.

Only groups passing all three visits can enter a save review. Selection starts empty. Each selection change discards the old review and builds the proposed offset table from the original stored words. Verify the changed pairs match the selected set before review. Clearing bare-input confirmation discards the center selection. The following initial qualification used the earlier two-pass procedure.

On the warm bare V1.00/E005 unit, 11 of 36 pairs passed, affecting 33 settings. All four inputs had corrections at 1 GS/s; CH2 and CH4 also had corrections at 500 MS/s. None qualified at 250 MS/s. Across the 33 settings, approximate mean absolute error in raw ADC codes fell from 0.418 to 0.033 on the first pass and 0.416 to 0.036 on repeat (from displayed means rounded to hundredths). The repeat maximum fell from 1.83 to 0.14. Eleven shared settings got slightly worse on repeat, by at most 0.14 code. This is a tradeoff between ranges sharing a pair, not evidence that every range improved.

Read-only review matched the backup and both full EEPROM reads. The proposed image digest prefix was `51880e368060` versus `1e169e51027b` stored. After separate authorization, the browser wrote the 11 reviewed pairs, checked each pair immediately and verified two complete 8,192-byte readbacks against the proposed image. A fresh 1,732-byte table download (`3ff5b430759d…`) compared with the backup (`332ce5dd0429…`) confirmed exactly 11 equal shifts, unchanged spans, unchanged marker and identical gain bytes. Keep the original backup and browser receipt for recovery. Independent gain checks and Windows compatibility are still outstanding. Equal digital spans do not prove analog gain accuracy.

After a USB power cycle the scope enumerated as `04b5:6cde`. The SHA-256 of the entire 1,732-byte table download matched the post-write download. This was a table check, not another full firmware read. With bare inputs and no overrides, a fresh scan measured all 144 single-input settings. Across the 33 corrected settings, mean absolute zero error was approximately 0.035 raw code and the maximum was 0.16 (CH2, 500 MS/s, 0.5 V/div). No group qualified for a further shift.

All 12 groups sharing the 2–100 mV/div ranges were excluded by the drift or offset limits. This excludes 72 settings as groups; it does not mean every individual setting failed. CH2 at 1 GS/s and 2 mV/div read +24.77 codes with a 1.59-code spread. The warm-up interval after reconnect was not established. 

Two subsequent warm scans each covered all 144 settings with stored offsets, after the tab had observed the device for 163 minutes. Mean absolute error across the 33 corrected settings was 0.028 and 0.031 raw code, with a maximum of 0.10 on each pass. The only additional group passing ordinary single-pass checks was CH2 at 500 MS/s, 2–10 V/div (trial shifts −20 and −19). Neither was retained.

At 2 mV/div and 1 GS/s the warm signed means were +14.64/+14.56 (CH1), +24.06/+24.33 (CH2), +17.42/+17.02 (CH3) and +23.03/+22.17 (CH4). In each warm scan ten sensitive groups failed baseline limits and the other two failed correction verification. Warm-up alone did not resolve this. Compare bare and shorted inputs at the same rates with longer records of frame means before changing the stability limits or proposing another correction.

#### Grounded probe comparison

With CH3 and CH4 each connected to a ×1 probe shorted to its own ground clip and CH1/CH2 still bare, normal acquisition used stored offsets, not the bare-input calibration wizard. A 12-frame sweep covered 2–100 mV/div at all three rates. A second sweep reversed channel order and collected 96 separate 4,096-sample frames per input and rate at 2 mV/div. The following values are signed raw codes relative to 128. Bare values average the two earlier warm scans; the later measurements were sequential, not simultaneous.

| Input | Earlier bare, 1 GS/s | Later, 1 GS/s | Later, 500 MS/s | Later, 250 MS/s |
| --- | ---: | ---: | ---: | ---: |
| CH1 bare control | 14.60 | 14.95 | 8.06 | 5.90 |
| CH2 bare control | 24.20 | 24.37 | 8.03 | 0.35 |
| CH3 shorted probe | 17.22 | 17.34 | 6.52 | 7.36 |
| CH4 shorted probe | 22.60 | 23.41 | 16.32 | 4.95 |

Grounding did not remove the large rate-dependent offsets. At 250 MS/s all four means moved upward relative to the earlier scans, including both bare controls. These readings cannot isolate the probe contribution from changes over time. Within each 96-frame sequence (2.3–7.6 seconds), the peak-to-peak spread of frame means was 1.85–4.86 codes. Six consecutive non-overlapping 16-frame block means per sequence had spreads of 0.27–0.75 code. This supports testing longer averaging, not relaxing absolute offset limits: a stable mean can still be far from zero. No shifts were applied or saved.

#### Block-averaged bare-input trials

With both probes disconnected, two new scans each measured 144 settings. Seven of the twelve sensitive groups improved in the first scan, six in the second. Six improved in both: CH1 at all three rates, CH3 at 500 and 250 MS/s and CH4 at 250 MS/s. At 2 mV/div, mean absolute error across these six fell from 6.86 to 0.82 codes and from 6.83 to 0.59 codes respectively. The independently fitted shifts differed by one or two DAC counts in every one of these groups. These scans do not verify a single fixed correction.

At 1 GS/s the second CH2 reading averaged +24.81 codes with just 0.74 code of block spread but a single-frame peak of +27.36. CH4 averaged +22.96 but reached +24.71. Both failed the individual-frame limit. CH4 at 500 MS/s exceeded the one-code block spread limit on both scans (1.29 and 1.53). Averaging reduces the effect of short-term fluctuations without making these groups eligible.

A separate two-pass RAM preview repeated identical shifts rather than refitting. Seven sensitive groups passed both visits: CH1 and CH3 at 1 GS/s and 500 MS/s, CH2 at 500 MS/s and CH4 at 500 and 250 MS/s. At 2 mV/div the repeat mean absolute error across these seven fell from 10.71 to 0.62 codes. Across their 42 shared settings it fell from 2.89 to 0.27 codes, with a worst increase of 0.25 code. These approximations use displayed means. CH2 at 500 MS/s, 2–10 V/div also passed. Read-only review matched the backup and both full EEPROM reads (`51880e368060` stored, `5fe048d0ccc7` proposed). No write was performed.

Only four sensitive groups passed both independently fitted scans and the fixed-shift preview: CH1 at 1 GS/s and 500 MS/s, CH3 at 500 MS/s and CH4 at 250 MS/s. In particular, CH4 at 500 MS/s passed the preview after failing both earlier drift checks. Do not equate one successful two-pass preview with long-term stability.

#### Three-pass stability and selective review

The warm bare-input run took approximately 550 seconds. Eight sensitive groups passed all three visits. Four had also passed both independent block trials and the earlier fixed-shift preview. Only these four were selected for read-only review: CH1 at 1 GS/s (−48 DAC counts) and 500 MS/s (−27), CH3 at 500 MS/s (−20) and CH4 at 250 MS/s (−8). These are unit-specific observations, not recommended settings for another device.

Across all three visits, the four groups' mean absolute error at 2 mV/div fell from 8.09 to 0.53 raw code. Across their 24 settings (72 comparisons) it fell from 2.18 to 0.19 code. The worst single increase was 0.26 code. Figures use displayed readings rounded to hundredths. This tests zero, not gain or long-term temperature stability.

Chrome started with no selected pairs and disabled review. Adding a second group invalidated the one-pair review. Reviewing the four selected groups matched the stored backup and proposed `51880e368060 → 5bb83e90ca4c`. After separate authorization, the save passed both complete EEPROM readbacks. An independent comparison of the freshly downloaded 1,732 bytes (`0e82135fe837…`) against the previous backup (`3ff5b430759d…`) with just the four approved deltas applied matched exactly. All spans, earlier corrections, markers and gain bytes were preserved. After a USB power cycle the new download matched the post-write SHA-256 exactly.

#### Second restart measurements

Normal acquisition used stored offsets without overrides or trial shifts. All 144 single-input settings were measured with bare inputs, 64 frames each at 2 and 5 mV/div and four elsewhere. Mean absolute zero error was 0.034 raw code across the original 33 corrected settings, 0.517 across the additional 24 and 0.237 across all 57. No new offsets were written.

At 2 mV/div, signed errors on the four newly corrected groups changed between the initial scan and a 64-frame repeat in reverse channel order:

| Input | MS/s | First (codes) | Repeat (codes) |
| --- | ---: | ---: | ---: |
| CH1 | 1000 | −3.12 | −1.35 |
| CH1 | 500 | −1.11 | −0.82 |
| CH3 | 500 | +1.29 | +0.13 |
| CH4 | 250 | +1.69 | +1.64 |

Mean absolute error fell from 1.80 to 0.99 codes between these scans, still above the 0.53-code warm preview. The tab had observed the device for only two minutes by the repeat. This establishes persistence, not thermal stability. Time and channel order changed together; repeat after warm-up before attributing the difference to temperature.

#### Timed warm repeat after the second restart

At 24 minutes of observed connection, a fresh download matched the post-write digest for both tables. Using stored offsets only, the same 144-setting sweep and reverse-order 2 mV/div check finished by minute 27. Mean absolute error across the first 33 corrected settings was 0.027 raw code and across the additional 24 was 0.201, for 0.100 across all 57 (0.237 shortly after restart).

| Corrected input at 2 mV/div | MS/s | Forward (codes) | Reverse (codes) |
| --- | ---: | ---: | ---: |
| CH1 | 1000 | +0.116 | −0.100 |
| CH1 | 500 | +0.712 | +0.662 |
| CH3 | 500 | +0.224 | −0.356 |
| CH4 | 250 | +1.290 | +1.283 |

Across these four settings the warm mean absolute errors were 0.586 and 0.600 codes, close to the 0.53-code RAM preview. This is a short repeatability check, not a temperature sweep or gain validation. Uncorrected settings still show substantial offsets: CH2 at 1 GS/s and 2 mV/div measured +24.97 and +25.19 codes. No new shifts were applied or saved.

#### CH2 position and interleaving diagnostics

With bare inputs, stored gain and normal acquisition, a CH2 sweep used position 128 → 120 → 136 → 128, 32 frames per step. At 1 GS/s the initial mean errors at 2, 5 and 10 mV/div were +25.14, +9.82 and +4.51 raw codes. At 2 mV/div the four sample-index classes modulo four averaged +23.74, +25.96, +26.76 and +24.09 codes. Reversing the step order and scanning all channels still gave +24.34 and +24.82 at CH2 center. One interleaved class cannot explain the common displacement.

The three modes select different stored pairs and gain trims. The 2 mV/div response between positions 120 and 136 measured 0.301, 0.316 and 0.337 codes per DAC count at 1 GS/s, 500 MS/s and 250 MS/s respectively. A second CH2 experiment used normal vertical positions that produce the same DAC words across modes. Each visit used 64 frames, repeating in reverse order. Entries are mean ADC code minus 128, **not** voltage errors relative to a moved trace.

| Rate | Center word | At center | Word 28798 (position) | Word 28840 (position) |
| --- | ---: | ---: | ---: | ---: |
| 1 GS/s | 28881 | +24.92 | +1.03 (96) | +12.33 (112) |
| 500 MS/s | 28830 | +8.68 | −0.61 (115) | +11.98 (132) |
| 250 MS/s | 28810 | +0.78 | −2.29 (123) | +10.64 (141) |

The cross-mode spread fell from 24.14 codes at the stored centers to 3.31 and 1.69 codes at matched words (computed before rounding). This implicates the mode-specific center mapping, but changing position also changes the FPGA correction term. At 1 GS/s, position 96 expects −25 codes relative to 128, so the apparent +1.03 is still about +26 codes from that position's expected zero. Moving the trace does not calibrate it. Do not copy words between modes, infer an absolute voltage from this test or relax the individual-frame limit. Position returned to 128 and a fresh calibration download matched the post-write digest.

Repeating the matched-word sequence with the three CH2 gain trims set to unity (1024) in a private RAM copy removed the position-dependent digital correction. In descending rate order, mean center readings were +22.77, +8.59 and +0.91 codes. At word 28798 they were −1.40, −0.50 and −2.15; at 28840 they were +9.88, +11.80 and +11.18. With unity trim the cross-mode spread was therefore 21.86 codes at the stored centers but under two codes at each matched word. Restoring stored gain and normal center at 1 GS/s returned +24.93 codes. Both stored tables still matched.

The installed `HTHardDll.dll` 2.2.7 function at `0x10006320` selects word offsets 0, 2 and 4 for converter modes 1, 2 and 4. The 2 mV/div branch at `0x10006793` reads row 5 and calculates `center = trunc((lo + hi + 1) / 2)` and `delta = trunc((hi - center) × 0.02 + 0.5)`. The common tail at `0x10006637` interpolates `trunc(center - delta + 2 × delta × position / 255)`. With this unit's CH2 pairs at position 128 the results are 28881, 28830 and 28810, matching the browser. This is a static calculation, not a Windows USB trace.

The CH2 displacement is largely associated with the selected center word, not the FPGA trim alone. The interpolation matches the installed driver; the measurements cannot distinguish a prior calibration error from a change in analog response.

#### Large-offset diagnostic

This is a RAM-only experiment, not a way to override the normal ±24-code save limit. The stored 2 mV/div reading screens for offsets of at least 20 codes in magnitude. It must have at most one code of block spread and agree with 2.5 times the 5 mV/div error to within three codes. The fitted data come only from the 5 mV/div range. That range and all other reference ranges must pass the normal stability limits.

Shift both DAC words together toward zero in steps of 32 counts, at most 128 counts from stored. Stop on an unstable reading, a slope outside 0.075–0.18 code per count or a missing crossing. Interpolate only between measurements straddling zero. Test the estimate at 5 mV/div before 2 mV/div and require residuals within one and two codes respectively. Check all six ranges for regressions, restore the original words and require the baseline to repeat within one code. Later visits test the identical shift, not a new fit. Baseline and trial means must each agree within one code across all three visits. No result can enter the normal shift or EEPROM review workflow.

Three independent runs on the warm bare scope identified only CH2 and CH4 at 1 GS/s above the screening threshold. CH2 estimates were −72, −72 and −71 DAC counts. Its 2 mV/div error fell from roughly +25 codes to +0.68…+1.20 across the measured visits. Runs one and three passed all three visits. Run two rejected the 2 mV/div trial on visit two despite a +0.84 mean; the original report did not distinguish excessive spread from an individual-frame excursion. The diagnostic now reports the failed trial range and limit.

CH4 estimates were −68, −69 and −69 counts. Its 2 mV/div error fell from roughly +23 to +0.28…+1.24 codes. Runs one and two passed. On the final visit of run three, restoration returned +22.91 versus +23.14 before the shift, within one code, but the restored block spread failed the stability check. Neither input passed every independent run. These estimates are not qualified for permanent calibration. Save controls stayed disabled and a fresh download matched the pre-test tables.

#### Frame variation, settling and interference

With bare inputs, DC ×1 and stored calibration, two 512-frame sequences per input at 1 GS/s and 2 mV/div used 4,096 samples per record. One sequence used normal rearming, the other added 0–16 ms of varying delay. Each lasted 23–30 seconds. The last 64 frame means differed from the first 64 by −0.56 to +0.02 code. This is short-term evidence only. Host arm and completion times are not ADC sample timestamps; do not concatenate these records for spectral analysis.

After twelve separate 5 → 2 mV/div transitions per input, the first four frame means averaged +0.05 code on CH2 and +0.34 on CH4 relative to the final sixteen of 32. For the first sixteen versus the last sixteen, differences were +0.10 and +0.05. The sign varied between transitions. This does not support a fixed settling correction.

Six separate continuous 65,536-sample captures per input at 50 kS/s (1.31 seconds each, different ADC mode) were averaged in non-overlapping 25-sample bins. After subtracting each record mean, the strongest mean sinusoidal projection on a 1–500 Hz integer grid was 50 Hz: 0.108 code peak on CH2 and 0.149 on CH4. This is consistent with mains pickup, not proof of its source or its amplitude in 1 GS/s mode.

In 512 full-depth frames per input at 1 GS/s, compare the first 4,080 valid samples with 16 contiguous windows of that size from the **same** frame. Using 65,280 samples reduced the standard deviation of frame means from 0.998 to 0.600 code on CH2 and 0.938 to 0.592 on CH4. Mean offsets changed by less than 0.04 code. Across eight non-overlapping 64-frame checks per input, the worst spread of four 16-frame block means fell from 1.066 to 0.496 on CH2 and 0.977 to 0.317 on CH4. Longer integration improves repeatability but does not remove a DC offset.

#### Full-depth diagnostic verification

Only **Diagnose large offsets** now requests the single-input maximum of 65,536 samples throughout its baseline, sweep, trial and restoration. Three independent warm runs each completed three visits on CH2 and CH4 at 1 GS/s; the other ten groups were below the diagnostic threshold. All six channel runs passed, compared with four of six at 4,096 samples. This is a small comparison, not a measured failure probability.

CH2 fitted −70 DAC counts in all runs. CH4 fitted −68, −67 and −67. Across nine visits per input, mean error at 2 mV/div fell from +25.22 to +0.90 codes on CH2 and +23.20 to +0.57 on CH4. The estimates are based on rounded displayed readings. Save controls stayed disabled. Stored settings were restored and a fresh table download matched the pre-test digest. The test does not qualify a permanent change or prove stability across temperatures and power cycles.

#### Large-offset repeat after power cycling

The first available post-reconnect download matched both stored tables. At the first successful table read Chrome reported 104 minutes of observed connection. No cold-start measurement was obtained; this experiment compares warm runs across a power cycle, not temperature dependence. The first independent full-depth sweep estimated −69 counts on CH2 and −68 on CH4. Both passed three visits at 1 GS/s.

A separate test held the previous cycle’s CH2 −70 and CH4 −67 estimates fixed. Each visit used 65,536 samples per frame, tested the shift at 5 mV/div before 2 mV/div, checked all six shared ranges and reacquired the original center. Times are relative to the first baseline download, not power-on. Values are signed errors at 2 mV/div in raw codes.

| Input | First fixed check | Minute 10 | Minute 20 |
| --- | ---: | ---: | ---: |
| CH2 | 24.17 → 0.77 | 25.03 → 0.82 | 24.79 → 0.90 |
| CH4 | 22.47 → 0.75 | 23.08 → 0.70 | 23.05 → 0.73 |

All six fixed checks passed. Across the six shared ranges, no absolute mean error increased and the largest between-visit spread of corrected means was 0.135 code or less. A fresh independent sweep after minute 20 fitted −69 and −67 respectively; both passed all three visits. Both stored tables still matched after restoration. No EEPROM write was performed. To test startup drift, arrange USB access before power cycling and timestamp the first acquisition against reconnection.

#### First minutes after reconnect

On the next restart the first WebUSB frame was armed 26.6 seconds after Linux created the USB device node. That timestamps host access, not power-on. All inputs were bare. With stored settings, the first 64-frame means at 2 mV/div were +23.35 codes on CH2 and +23.75 on CH4. After 20 minutes they were +25.10 and +22.63. Neither time off power nor internal temperature was measured, so this is not a controlled cold soak.

The fixed RAM checks used the same shifts, shared ranges and full-depth records as the previous experiment. Visits began after the initial baseline and at 5, 10 and 20 minutes from its start. Each cell shows signed error before and after the shift at 2 mV/div.

| Input | First visit | Minute 5 | Minute 10 | Minute 20 |
| --- | ---: | ---: | ---: | ---: |
| CH2 −70 | 24.94 → 1.08 | 24.82 → 1.14 | 24.98 → 0.83 | 24.75 → 0.89 |
| CH4 −67 | 23.55 → 0.64 | 22.90 → 0.36 | 23.45 → 0.54 | 22.78 → 0.06 |

All eight checks passed, including restoration. Both stored tables matched after the final visit. The corrections remained useful during this restart. They do not establish gain accuracy or justify writing the shifts to EEPROM.

The [Linux startup recorder](manual.md#record-startup-drift-on-linux) removes the browser permission delay for future baseline tests. Its separate warm `--now` run captured 256 frames and reproduced the last browser means within 0.12 code on both inputs at both ranges, with matching tables. The Rust driver limits records to 16,384 samples; these are not full-depth correction trials.

#### Cold start after several hours off

On 2026-12-18 the operator reported several hours without power. The [Linux recorder](manual.md#record-startup-drift-on-linux) ran five separate `--now` visits with stored settings. The first CH2 frame started 11.4 seconds after the USB device node appeared, CH4 at 17.1 seconds. Each visit took about 12 seconds, in column order. Each value is the mean of 64 frame means minus ADC code 128 at 1 GS/s. All 1,280 frames had the expected length and both tables matched before and after each visit.

| Visit | CH2 2 mV/div | CH2 5 mV/div | CH4 2 mV/div | CH4 5 mV/div |
| --- | ---: | ---: | ---: | ---: |
| First | 22.581 | 9.746 | 24.726 | 9.836 |
| 1 min | 24.857 | 9.668 | 23.745 | 9.421 |
| 5 min | 24.390 | 9.642 | 23.843 | 9.360 |
| 10 min | 23.975 | 9.527 | 23.220 | 9.247 |
| 20 min | 24.644 | 9.763 | 22.851 | 9.348 |

At 2 mV/div the first-to-last changes were +2.06 codes on CH2 and −1.88 on CH4. Neither input drifted monotonically. Warm-up did not remove the large offset. One start without temperature measurements cannot establish a thermal correction. No shifts were applied. A separate cold run must measure the fixed shifts directly rather than subtracting warm results from this baseline.

#### Endpoint preview results

Three initial RAM-only previews with warm, bare inputs produced no eligible changes. The first detailed run found twelve low transitions where four frame means disagreed on which side of 0.5 they lay. For example, CH1 at 1 GS/s on the 1 V/div base row gave 0.500, 0.499, 0.499 and 0.500 at DAC 12121. Those are means of normalized ADC codes, not voltage noise measurements.

The third run checked neighboring words four counts to either side of an ambiguous point. Both sides must be unambiguous within the same eight-count bracket, then repeat. Of 36 groups, 13 were already within half a code, 12 failed baseline limits, nine had unresolved low transitions and two had ambiguous high transitions. CH3 at 1 GS/s on the 1 V/div base row gave 254.556, 254.649, 254.576 and 254.550 at DAC 45557, straddling 254.6. A fresh download of both tables matched the previous 1,732 bytes exactly. The result does not establish that the previous calibration is ideal.

Two more bare-input previews used the installed DLL's averaging window and the rank test. Both covered all 36 groups. The first collected 72 sixteen-frame batches, the second 74. Neither qualified a change. CH1 at 1 GS/s, 1 V/div base, DAC 12128 gave a median of 0.50000 twice. The fourth to thirteenth readings spanned 0.49951–0.50025 and 0.49975–0.50025 respectively. This is a threshold ambiguity even with more frames.

On the first pass, CH2 at 1 GS/s on the 10 V/div base row resolved both transitions (12464–12472 and 45211–45219) and repeated them, but the center test did not show stable improvement across ranges. On the second pass the low transition was unresolved. Save remained disabled and the full stored offset and gain backup still matched byte for byte. The earlier **temporary center shifts** remain independent evidence, not a basis for replacing endpoint pairs.

The browser checked the firmware and two full reads during restore review, then refused restoration without a matching receipt. Save, incomplete transfer, lost write and rollback were exercised against a simulated device using a private copy of the recovered image, not the physical EEPROM.

**Remaining release gates:** resolve the threshold ambiguity without assuming a single noisy crossing is a valid endpoint. Require repeatable improvement, separate authorization for a specific write, two complete readbacks, cold boot, offset and gain checks and Windows compatibility. Test restoration separately with approval. Probe zero requires grounded tips, not open BNC inputs.

## Reproduce the offline analysis

Use Node 24 or newer. The script uses the project's generated `web/src/profile.json`. If it is absent, use `pnpm run profile` from `web/`; the `--profile` branch emits static tables without opening USB. Run the analysis from the repository root. It opens only local files and does not request USB access.

```sh
bench=captures/bench-1797349524821
node scripts/qualify.mjs plateau "$bench/timing-3.json" 4 9392 15392
node scripts/qualify.mjs plateau captures/ch3-interleave/ch3-500MS-0mV-1.json 3 0 16384
node scripts/qualify.mjs periodic "$bench/synthesis-1.json" 3 1000 12 10 14
node scripts/qualify.mjs sweep \
  captures/hantek-sweep-1797341072739.json \
  captures/hantek-sweep-1797341186467.json \
  captures/hantek-sweep-1797341621307.json \
  captures/hantek-sweep-1797341897422.json
```

- **Plateau:** Use a flat or slowly changing segment. End indices are exclusive. `timing-0` through `timing-8` are CH4 captures in groups of three at 1 GS/s, 500 MS/s, and 250 MS/s. `lane-0` through `lane-5` use those rates in groups of three for the two CH3 amplitudes. The tool preserves the original sample indices. It reports `meanResidualCode` for windows containing only complete four-sample groups. For the slow-sine records, use the whole `[0,16384)` window.
- **Periodic:** Use a record with at least five periods at the requested rate. The tool searches for the best integer lag near the nominal period and reports its correlation. A weak correlation does not verify periodicity. Bin numbers count cycles per observed period. For the AM example, divide bin 10 and bin 14 peaks by bin 12. The capture order and requested rates are in `synthesis-settings.json` beside the frames. For low-bin similarity, use bins 1–30 or 1–90 and compare with `chirp(2, 24, false)` or `noise(1)` in [the recipe source](../web/src/recipes.ts).
- **Sweep:** Files above are A, B, A′ and the divider, in that order. The tool refits the raw evidence rather than trusting saved gain and phase. Compare A′ with A at matching frequencies. For the divider ratio use `10^((divider gain − A′ gain)/20)`.

The CLI regressions use synthetic values only to check arithmetic and channel handling. The report's hardware values come from the captured ADC bytes.
