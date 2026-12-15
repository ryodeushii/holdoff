# SwitchLab: compare measured switches and simulate debounce

**Proposal, not a deployed service.** Which debounce policy adds the least delay without producing extra or missed key events on the recorded taps? Show the waveform behind each answer. A visitor should be able to compare switches without owning an oscilloscope.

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

## 3. Comparison site

Show specimen and actuation counts, test conditions, press/release distributions, typical and worst waveforms and downloadable evidence. Compare selected runs with identical simulation settings. Flag differences in wiring, sample resolution and methodology. Link each outlier to the waveform. Share public dataset versions and settings in a URL, never private traces.

Load summaries first and fetch traces on demand. Run large sweeps in a cancellable worker with bounded memory. Check offline imports without network access, responsive navigation and repeatable URL replay. Before accepting community contributions, require provenance, permission to redistribute, schema validation and a review of the test conditions.
