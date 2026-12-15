# SwitchLab: compare measured switches and simulate debounce

**[Available in the private workstation](../README.md#switchlab). The standalone service remains a proposal.** Which debounce policy adds the least delay without producing extra or missed key events on the recorded taps? Show the waveform behind each answer. A visitor should be able to compare switches without owning an oscilloscope.

## Two applications, one calculation

- **Open Hantek** remains private. Acquire contacts, inspect the raw traces, label trials, run the analysis offline and export selected datasets. Keep contact and analog settling measurements useful for relays, buttons and other components.
- **SwitchLab** would be a separate static site and repository. Browse published runs, compare specimens and replay debounce policies locally. [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) is a candidate. No USB access, account, upload or application server is required. Load a private dataset locally without publishing it.
- **Shared analysis engine:** use the same versioned calculations in both applications. Keep USB, browser storage and rendering outside the engine. A dataset and identical parameters must produce identical event indices, exclusions and verdicts in both applications.

Public repository creation, code licensing, dataset publication and deployment each require separate approval. Never publish the scope repository, its complete capture directory or a private file through a comparison URL.

## 1. Portable runs and automatic characterization

Import a group of sessions or a recording as a run. Distinguish **model → physical specimen → run → actuation**. Fifty taps on one switch are not fifty independent specimens.

- Version the manifest. Record maker, model, switch type, specimen ID, actuation method, wiring polarity, supply, measured pull-up, probe factor, sample interval, trigger, voltage conversion and uncertainty. Mark unknown values explicitly. Give each trace a stable ID and checksum. Keep sample arrays, gaps and timing separate from annotations and calculated results.
- Preserve the original voltage samples and available ADC codes locally. Export only reviewed traces and metadata. Strip device identifiers, private paths, unrelated channels, absolute timestamps and free-text notes by default. Retain relative times within each record. Reject unsupported versions, mismatched lengths and corrupt data before analysis.
- Suggest rails and thresholds from stable plateaus. Show the evidence, allow manual overrides and flag clipping or ambiguous levels. Keep the unfiltered result. Report threshold crossings, reversals, interruptions and analog settling separately for presses and releases. An excursion can matter electrically without crossing a digital threshold.
- Review intended press/release pairs independently of the algorithm under test. Mark truncated events, ambiguous labels, missing baselines and insufficient confirmation windows as unresolved. Never infer a continuous keyboard stream from separate triggered frames.

**First acceptance check:** round-trip the local Nuphy Pink 50-tap dataset and reproduce the measured [CH4 results](hardware.md#nuphy-pink-switch) and all 100 event boundaries. Use synthetic traces for exact thresholds, missing samples, short taps and longer bounce. The reported Yellow behavior (about 5 ms on press and several milliseconds on release) is a test hypothesis, not a measured comparison.

## 2. Debounce simulator

Replay each labeled trial through voltage hysteresis, matrix sampling and a debounce state machine. Sweep scan rate, scan phase within one period, thresholds and separate press/release settings. Start with immediate lockout, deferred stability, asymmetric policies, consecutive samples and an integrator. Document state initialization, timer rounding and what happens at exact boundaries. Do not equate matrix scan rate with USB polling rate.

Show the voltage, digitized state, scan instants and reported key transitions on one time axis. Link an error to its source sample, algorithm state and settings. Report missed and duplicate transitions, wrong final state and latency from the first qualifying electrical edge to accepted output, separately by direction. Report unresolved trials and tested phase coverage. Do not invent sub-sample pulses or carry state across gaps.

Rank configurations by measured latency subject to an explicit error budget. Show the fastest configuration with no observed errors **on the tested trials and phases**, not a guaranteed safe setting. Distinguish tuning data from independent validation runs. Verify named QMK, ZMK or KMK policies against specific upstream versions and test vectors before claiming equivalence. A single contact cannot validate interactions with other keys or end-to-end host latency.

### Replay rules

- Each reviewed record starts released. Low and high thresholds are inclusive; in between, retain the previous state. No glitch filter. A tap requires a confirmed press and release with no additional events. Traces with gaps or more than 32,768 contact edges are not scored. A missing tap is not proof of inactivity. Changing thresholds can change eligibility; compare denominators before comparing settings.
- For analog estimates, divide each trace into blocks of at least four samples, roughly 128 blocks per trace. Retain complete blocks spanning at most 150 mV. Estimate rails from the 5th and 95th percentiles of block means when at least four blocks qualify and the separation is at least 300 mV. Suggestions use median rails across eligible, unclipped traces. A short plateau may not be represented. Clipping is unknown without ADC evidence. Analog time starts at the same electrical edge as digital bounce and stops at first entry within the band sustained for the stable interval.
- For N phases, scan at offsets 0, 1/N, …, (N−1)/N periods from record start. Each scan sees the most recent hysteretic state, including edges exactly at the scan. Timers round up to whole scan intervals. A zero timer acts immediately. Never scan faster than capture or exceed 100,000 scans per trial and phase.
- **Immediate lockout** accepts a change immediately and ignores further changes until that direction’s timer expires. **Deferred stability** starts the timer at the first differing scan and resets on return. **Immediate / deferred** accepts a press immediately and defers release. **Consecutive** counts differing scans and resets on agreement. **Integrator** subtracts one on agreement down to zero. Both count policies reset on acceptance. The displayed post-scan state is remaining intervals or accumulated counts, respectively.
- Match the first reported press from press onset up to, but not including, release onset; match the first reported release from release onset onward. Other transitions are extras. A resolved case with any miss or extra fails once. Latencies include matched edges even in erroneous cases. Unseen final transitions or pending releases at the end are unresolved, not passes. Wrong-end counts include those tails. A candidate with any unresolved phase is ineligible for ranking. Ties favor fewer failed cases, then the smaller combined window. Runs are scored independently, not pooled.
- V1 `.switchlab` contains a `SWLAB001` signature, little-endian 32-bit manifest length, SHA-256 of the UTF-8 JSON manifest, then the manifest and little-endian float64 voltage arrays. NaN marks a gap. Per-trace SHA-256 checksums detect corruption, not authenticity. Relative sample timing, probe, trigger index/status, nominal conversion scale and clipping are retained when available. Absolute calibration uncertainty is unknown. Results are derived separately, never trusted from an imported run.

### Threshold tuning

Choose the policy, phase count, error budget and reference detector before inspecting B. A’s accepted taps define the quiet rails. Test the reference pair first, then all combinations of low 30, 20, 40, 10% and high 70, 80, 60, 90% of the rail span above the low rail. Skip a repeated reference. Minimize the larger press/release P95 subject to the budget, then fewer failures, then first pair tested. The debounce policy stays fixed.

All accepted taps remain in the denominator. The reference detector supplies onsets once, or import an array of `{id, press, release}` objects matching every accepted trace exactly once. Use integer sample indices with `0 < press < release < sample count`. External onsets can label a tap the detector missed. A file does not establish independent measurement. A missing reference, sample gap, known clipping, invalid idle level or edge overflow makes a trial unresolved. Failing to cross either threshold is a miss, not a discarded tap. Early outputs can count as extras.

Only the A winner is evaluated on B. Incompatible polarity or identical voltage payloads across accepted A/B taps block validation, even if a copy is renamed. This cannot identify cropped or resampled copies. Verify provenance and conditions; another run of the same switch tests repeatability, not specimen variation. A budget is an absolute count per run, not a failure rate. If you use B to choose different settings, reserve a fresh validation run.

**Nuphy Pink replay check.** Split the [50 CH4 records](hardware.md#nuphy-pink-switch) in tap order: 1–35 for tuning, 36–50 for evaluation. Active low, detected references at 0.6 / 1.6 V with 5 ms stability, 1 kHz scan, 16 phases, immediate lockout 5 ms each way, zero allowed failures. Of 17 pairs, the reference pair won. Tuning: 0 failures or unresolved cases in 560, P95 press/release 953 / 980.53 µs. Evaluation: 0 failures or unresolved cases in 240, P95 949 / 994.15 µs. These are simulated latencies, not USB timing. The records come from one previously studied switch; this is a replay check, not a blind experiment.

### Shortest windows by policy

With thresholds and scan rate fixed, test each policy separately. Search increasing combined press and release intervals, evaluating every split at the first qualifying total. Timers use 0–16 whole scan intervals (at most 1 s); count policies use 1–17 observations, including the first scan. Immediate / deferred always presses immediately. For equal totals prefer the lower worst-direction P95, then fewer errors, then the lower press setting. A larger lockout can suppress an intended short tap. Passing one setting says nothing about untested longer windows.

The search uses the same fixed labels, eligibility rules, absolute error budget and B overlap checks as threshold tuning. The worker stops without ranking partial results if estimated A work exceeds 250 million scan steps. Export includes every tested A pair and only the selected configurations on B.

**Pink window check.** Using the same 35/15 split, reference thresholds, 16 phases and zero-error budget, every selected setting passed all 560 A and 240 B cases at 1, 2, 4 and 8 kHz. At 1 kHz, the unfiltered scan passed. At 8 kHz it produced extra press/release pairs in 28 of 560 A cases, first at tap 2, phase 2/16. The following are the shortest qualifying pairs by combined setting, not a guarantee of reliability.

| Policy at 8 kHz | Press / release | B press / release P95 (µs) |
| --- | --- | --- |
| Immediate lockout | 1.5 / 0.75 ms | 124.69 / 317.37 |
| Deferred stability | 0.125 / 0.125 ms | 249.70 / 442.37 |
| Immediate / deferred | 0 / 0.25 ms | 124.69 / 567.37 |
| Consecutive | 2 / 2 scans | 249.70 / 442.37 |
| Integrator | 2 / 2 scans | 249.70 / 442.37 |

Immediate lockout reports first, then ignores changes. These taps do not establish its shortest detectable intentional press or repeat interval. Scan phases on one tap are not independent physical trials. For Yellow, collect a separate labeled series under matched conditions and repeat the split within Yellow. Do not use the reported bounce duration as data. A cross-switch transfer check can then use Pink as A and Yellow as B without retuning on Yellow.

Remaining validation: Yellow captures, independent switch specimens, external timing equipment and upstream firmware parity. Generic simulations are not firmware predictions.

## 3. Comparison site

Show specimen and actuation counts, test conditions, press/release distributions, typical and worst waveforms and downloadable evidence. Compare selected runs with identical simulation settings. Flag differences in wiring, sample resolution and methodology. Link each outlier to the waveform. Share public dataset versions and settings in a URL, never private traces.

Load summaries first and fetch traces on demand. Run large sweeps in a cancellable worker with bounded memory. Check offline imports without network access, responsive navigation and repeatable URL replay. Before accepting community contributions, require provenance, permission to redistribute, schema validation and a review of the test conditions.
