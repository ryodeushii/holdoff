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

The CH4 compensation step above was **2.131–2.154 V** after applying the current estimated scale. This comparison checks consistency on one waveform. It is not a reading against a known 2.000 V standard. At 1 kHz the shared-source split gave **+0.1411 to +0.1444 dB** CH4/CH3 across A/B/A′, or about **1.64–1.68%** higher CH4 amplitude. That is a relative result at one range. It does not identify which input is closer to the source voltage.

After subtracting the last direct-split gain at each frequency, the nominal 1 kΩ / 1 kΩ divider gave **0.49916–0.50056** from 1 to 100 kHz. This agrees with the nominal ratio within 0.17%, but neither resistor nor loading was measured independently. It is not an absolute gain reference. The [probe checks](../web/src/probe.ts) recognize offset/gain markers, and [acquisition](../web/src/acquire.ts) applies stored trims. Markers do not establish trim validity. The [recording format](../web/src/record.ts) identifies converted values as estimated volts.

**Disposition:** Keep the existing estimated voltage and nominal timing labels. None of these records justifies changing factory trims, fixed scale coefficients or timebase calibration.

**Equipment still needed:** A traceable DC voltage calibrator or precision source verified with a calibrated DMM, and characterized probe attenuation and terminations. Measure offset and both-polarity gain across ranges, channels and applicable ADC modes. Check AC response separately with a calibrated source. Use an independent oscillator and counter for the sample timebase. Record reference uncertainties and repeatability before reporting accuracy.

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
