# Holdoff measurement workstation

**Product roadmap.** The first target is a Hantek 6204BD on Linux. See the [web oscilloscope](docs/manual.md#web-oscilloscope) for the implemented controls, the [hardware notes](docs/hardware.md) for bench evidence and [field research](docs/feature-research.md) for priorities. The capabilities below are goals, not a release checklist.

## What the user should be able to do

Connect a scope, see a trustworthy trace, catch an intermittent fault, and send a colleague a capture they can inspect without the hardware. No account, server or cloud processing should be necessary. Someone without a scope should be able to open the same workspace with recorded data.

Design for a person with one hand on a probe. Keep the waveform central, make routine adjustments immediate, and keep measurements readable while controls change. Give advanced analysis room when requested rather than covering the trace with permanent controls.

## Web release priorities

**Release priority: [bench qualification](#remaining-qualification-boundaries).** [Repeated sine trials](docs/manual.md#repeatability-at-one-frequency) quantify scatter, not absolute accuracy. Verify with matched cables, a known RC filter and an independent instrument before tightening claims. [Pinned measurements](docs/manual.md#pinned-measurements) compare independent ranges and locate individual cycles. The [shared decoder timeline](docs/manual.md#shared-decoder-timeline) correlates two decoders within a record. [Reusable tests](docs/manual.md#automated-passfail-tests) cover live acquisition and replay. [SwitchLab dataset replay](#switchlab-companion-project) uses [one Nuphy Pink specimen](docs/hardware.md#nuphy-pink-switch) as its first real dataset. Neither project depends on public hosting.

1. **Verify acquisition on the 6204BD.** [Depth by input count](docs/hardware.md#webusb-capture-depth), [fast modes](docs/hardware.md#fast-acquisition-on-v100e005), [pulse width and analog controls](docs/hardware.md#pulse-width-and-analog-controls-on-v100e005), [alternating sources](docs/hardware.md#alternating-source-attribution) and [pre-trigger placement](docs/hardware.md#pre-trigger-placement) have bench evidence. Verify video sync with a known source and interleaving across additional levels and inputs.
2. **Make routine adjustments direct.** [Direct input ranges, a draggable trigger and engineering-unit entry](docs/manual.md#acquisition-controls) are available. Bench remembers the readings pane layout. Continue checking touch controls and layout stability during live updates.
3. **Validate generator and response measurements.** [Returning to the original splitter orientation](docs/hardware.md#return-to-the-original-branches) reproduced low-frequency gain but not the high-frequency response. [Sweep normalization and frequency cursors](docs/manual.md#stepped-sine-sweeps) were checked against a [resistive divider](docs/hardware.md#resistive-divider) at 1–100 kHz. Repeat the reversal with matched coax and check the −3 dB estimate against a known RC filter when available. Check burst duration and output under known loads before relying on phase measurements.
4. **Extend analysis.** [Workstation controls](docs/manual.md#workstation-controls) include UART, SPI and I²C byte searches, live software matching, frame trends, FFT markers, harmonics and batch pass/fail reports. [Automated test replay](docs/hardware.md#automated-test-replay) reproduced live verdicts despite skipped paints. Test additional protocol conditions against independently captured bus traffic.
5. **Qualify the web release.** [Recording and interruption checks](docs/hardware.md#browser-recording-checks) cover disk limits, memory, latency, display skips, chooser cancellation, USB reconnection, background throttling and offline startup. No current evidence justifies a renderer rewrite for the measured two-input workload.

Keep acquisition, analysis and display code separate. [Setups](docs/manual.md#setups) preserve acquisition, generator and sweep drafts, optional analysis definitions and a frozen test without arming hardware. [PC817 regression tests](web/tests/pc817.test.mjs) exercise twelve recorded ADC frames. The [automated bench check](docs/hardware.md#automated-pc817-sweep) reproduced the logic and optional-limit verdicts at all twelve frequencies.

### Ordered software work without additional equipment

Work in this order. A software match is not a hardware trigger. Preserve original samples, label exclusions and test each workflow in shared Chrome with offline replay before bench qualification.

1. **Protocol analysis, starting with Classic CAN.** Estimate likely bit rates from captured traffic and validate against complete frames. Group standard and extended IDs separately, highlight changed payload bytes and report observed intervals. Flag late or missing expected messages only inside uninterrupted observations. Search by ID, payload and fault in Analyze, history and live software matching. Link frame errors and sampled bits to the waveform. Use public bus captures and deterministic faulty fixtures. Do not imply CAN FD support.
2. **Advanced triggering.** Extend two-event sequences to ordered chains, compound conditions and configurable holdoff. Test exact boundaries, reversed events, timeouts and gaps. Explain what armed, what matched and why.
3. **Fault detection.** Generate arbitrary tolerance envelopes from reference traces, allow edits, and combine them with additional pass/fail conditions. Retain the first violation and distinguish incomplete coverage from a pass.
4. **Measurements.** Expand independent gates beyond period, duty and RMS. Support derived traces with correct units and separate raw, processed, per-cycle and per-frame statistics. Link anomalous results to their samples.
5. **Signal processing.** Extend digital filters, spectral measurements and noise characterization. Report bandwidth, window, sample coverage and units. Check against known synthetic tones, noise and gaps.
6. **Automation.** Package acquisition settings, analysis definitions and acceptance criteria as reusable experiments. Compare replay and live outcomes. Import must never arm acquisition or start output.
7. **Recording reliability — implemented.** One frame write in flight, slow-write warning, committed counts on interruption, longest write and USB interval, freeze/pagehide stop. [Recovery checks](docs/hardware.md#recording-pressure-and-recovery) cover simulated storage faults and a physical mid-run reload. Real OS suspension and full-volume tests remain unverified.
8. **Daily interaction — checked.** [Tool search and keyboard navigation](docs/manual.md#workstation-controls) include time and voltage cursors. [Live layout checks](docs/hardware.md#live-layout-and-touch) cover Bench, Measurements, selections and Compare. Physical Android testing remains open.

**Bench status:** [Acquisition matrix](docs/hardware.md#channel-count-and-depth-matrix), edge repeatability, limiter reversal, four-channel history eviction and [finite CH3 loopback](docs/hardware.md#pattern-loopback) checked. Generator includes pulse faults and UART 8N1, with idle synchronization in Analyze. Longer endurance and independent calibration remain open. Obtain approval before further output runs.

**Voltage conversion:** [v2 nominal scale and hardware zero](docs/qualification.md#windows-conversion-audit), reversible two-point fits, inverse trigger conversion and historical replay. Check physical threshold crossings against a controlled ramp and verify nonzero levels across ADC modes and all inputs. Keep estimated-voltage labels. Voltage conversion and probe zero never write calibration memory.

**PSU bench:** [CH3/CH4 positive DC comparison](docs/qualification.md#shorted-probes-and-positive-dc-sweep) covers ten voltage points. [Shorted-probe checks](docs/qualification.md#four-input-zero-comparison-on-v2) cover all twelve ranges on all four inputs. CH1/CH2 gain, negative polarity, resistor ratios, diode I–V and optocoupler delay under different pull-ups remain open. Record source limits and measured resistance. Do not treat a bench supply or an uncalibrated meter as a traceable standard.

**Deferred:** independent gain and time calibration, matched-cable skew, a characterized filter, known generator loads and independent shutdown observation, physical video and bus qualification require equipment or fixtures. Keep native application work and deployment out of scope until separately authorized.

### Calibration Center and daily use

- Track the manufacturer’s self-calibration separately from probe compensation and external gain correction. Preserve the original offset and gain tables before trials. Validate identity, geometry, markers and integrity; never use another unit's calibration.
- Display a conservative warm-up estimate, last successful check, local history, before/after residuals and optional due reminders. Require bare inputs, 20 minutes powered and stable temperature. Recheck after a 5 °C change. Never imply a temperature sensor or a required calendar interval.
- Investigate the Windows DAC feedback loop, converter modes, ranges and signal source. Run a bounded temporary comparison, reject unstable or worse candidates and verify restoration. Keep stored self-calibration, temporary scope zero, probe zero and independent two-point correction separate. Never write firmware. Permanent offset changes require a qualified endpoint preview, verified rollback and separate explicit authorization.
- Explain clipping, effective resolution, noise and unresolved measurements. Show sample distributions, noise density and evidence for periodic pickup or converter artifacts without treating them as diagnoses.
- Preview level and hysteresis, explain waiting and add multi-input software logic. Distinguish sampled conditions from a physical trigger.
- Audit recording, comparison, analysis, contextual help and responsive layout in shared Chrome. Keep the external checks above separate from offline verification.

### Release checks

- [Calibration Center](docs/qualification.md#bare-input-validation) passed two full bare-input comparisons and an interrupted trial on V1.00/E005. Eleven groups improved in both passes. Only current-session results can drive volatile shifts. Five [endpoint previews](docs/qualification.md#endpoint-preview-results), including two with the installed averaging window and repeated rank tests, yielded no repeatable save candidate. The separate [span-preserving center preview](docs/qualification.md#span-preserving-center-preview) repeated 11 corrections and passed read-only review. The authorized 11-pair save passed two full EEPROM readbacks. Both tables matched after power cycling. Mean absolute zero error across the 33 corrected settings was 0.035 raw code. Two warm scans still rejected all 2–100 mV/div groups. [Grounded probes](docs/qualification.md#grounded-probe-comparison) did not eliminate the rate-dependent offset. [Block averaging](docs/qualification.md#block-averaged-bare-input-trials) produced seven sensitive groups with repeatable fixed shifts in RAM, but only four also passed both independent scans. [Three-pass qualification](docs/qualification.md#three-pass-stability-and-selective-review) confirmed the same four groups across all experiments. The authorized four-pair subset passed two full EEPROM readbacks and independent table comparison. Both tables matched after the second restart. Across the 57 corrected settings mean absolute error was 0.237 raw code. The [timed warm repeat](docs/qualification.md#timed-warm-repeat-after-the-second-restart) measured 0.100 raw code across those 57 settings. [CH2 diagnostics](docs/qualification.md#ch2-position-and-interleaving-diagnostics) show a shared displacement across interleaved samples and a strong dependence on the selected center word. The discrepancy persisted with unity trim in RAM. All three CH2 center words match the installed Windows calculation. The [RAM-only large-offset diagnostic](docs/qualification.md#large-offset-diagnostic) estimated consistent shifts from 5 mV/div for CH2 and CH4 at 1 GS/s. Each failed one of three short-record runs. [Full-depth diagnostics](docs/qualification.md#full-depth-diagnostic-verification) reduced scatter and passed three independent runs per input. [Fixed estimates repeated after power cycling](docs/qualification.md#large-offset-repeat-after-power-cycling) on a warm unit. [Startup checks](docs/qualification.md#first-minutes-after-reconnect) now cover the first minute and warm-up on one unit. The [cold-start baseline](docs/qualification.md#cold-start-after-several-hours-off) shows different early drift on CH2 and CH4. Check the fixed shifts directly from cold before considering a permanent change. Keep the diagnostic RAM-only. Verify gain independently. Physical rollback remains untested. Any further write requires separate authorization. Do not equate center-only results with endpoint or persistence tests. Leave excluded groups at stored offsets; multi-input accuracy and gain still require external checks.
- [Trigger and measurement controls](docs/manual.md#acquisition-controls) show comparator bands, gate quality and missing-value explanations. [Logic events](docs/manual.md#events) combine two to four sampled inputs with hysteresis. Noise analysis distinguishes density estimates from candidate interference.
- Chrome replay covered archive import, exact seek and resume, Analyze, a hysteretic OR match, unresolved frequency, recorded overlays and XY at desktop and 390 px widths.

- [Classic CAN](docs/manual.md#classic-can-traffic) uses CRC-checked rate detection, grouped traffic and sampled bit inspection. Chrome replay covered indexed byte and CRC matches; physical bus capture remains unqualified.
- [Software events](web/src/events.ts) support two- and three-edge chains. Guard levels, holdoff and measured delays apply to samples within a record, not the hardware trigger.
- [Reference envelopes](docs/manual.md#automated-passfail-tests) use up to 64 points to vary upper and lower margins around a recorded trace. Sessions and frozen tests preserve the margins. An observed violation outranks incomplete coverage.
- [Pinned gates](docs/manual.md#pinned-measurements) distinguish original samples, displayed channels and math slots. Timing uses resolved cycles, not frame cadence.
- [Analyze](docs/manual.md#workstation-controls) reports FFT noise density and retained bandwidth with optional harmonic exclusion. The digital filters operate on captured data, not the analog front end.

- [Live input changes](docs/hardware.md#live-channel-changes-while-armed) were verified with the scope waiting for a trigger. [Normal diagnostics](docs/manual.md#acquisition-controls) distinguish the last observed range from the current request.
- [Four-input native recording](docs/hardware.md#four-input-native-recording) reached 128 MiB of raw data and matched the browser recovery copy. Use a disposable volume for real storage exhaustion; do not fill the workstation disk.
- Keep exact cursor entry visible on small screens. Repeat geometry checks when changing the toolbars, dock or measurement columns.
- [Bench evidence](docs/qualification.md) separates converter mismatch, loopback and cable effects from independent calibration. Do not apply a global lane or delay correction.
- [Real bus traces](docs/protocol-validation.md) cover UART, SPI, I²C and Classic CAN software decoding. CH3 now has physical UART loopback evidence. External bus levels, wiring and conformance remain separate checks.

### Offline workstation capabilities

[Workstation controls](docs/manual.md#workstation-controls) include decoder session replay, whole-recording trends with source navigation, SPI setup and clock evidence, and I²C sample inspection. [Disk recording](docs/manual.md#history-and-recording) supports elapsed and raw-byte limits. Missing-pulse and bursty SPI lessons use synthetic inputs alongside the recorded compensation exercise. Simulation and file replay do not substitute for independent bench measurements.

### Remaining qualification boundaries

[Timing](docs/manual.md#acquisition-controls) distinguishes the recorded threshold crossing from nominal T. [CH4 measurements](docs/hardware.md#pre-trigger-placement) rule out a single timing correction across modes. Check lane bias across signal levels before considering any per-lane correction.

- **Measurement accuracy:** reported volts use a board-profile estimate. Use a calibrated voltage source, a shared timing source on multiple inputs and known loads to characterize absolute gain, channel skew, trigger delay, bandwidth and generator response. The compensation output is not an independent standard.
- **Triggering and decoding:** video sync requires a known composite source. Validate decoder thresholds and sample timing against known bus traffic before relying on them for conformance testing. Software search cannot cover gaps between acquisitions.
- **Generator:** a split common source and a characterized filter are required to validate gain and phase. A second instrument must observe output during burst termination, disconnect and host failure. Do not equate an acknowledged stop command with measured shutdown.
- **Platforms:** test sustained recording on the intended machine, including background suspension, quota and storage pressure. Touch emulation does not qualify Android WebUSB. No unattended-operation guarantee.

## Static hosting

The browser runs the instrument locally. A static HTTPS host only serves the files in `web/dist/`. The app needs no backend, database or local USB daemon. Captures and recordings stay in the browser or in files the user exports.

The source is released under the MIT license and the app is hosted on [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages). GitHub Actions runs the Rust and web checks, builds the app and publishes only `web/dist/` from a passing revision of `main`. The first deployment at <https://ryodeushii.github.io/holdoff/> loaded under the project subpath, ran the examples and reloaded offline in Chromium. The USB permission prompt from that origin and the update behavior still need a check with a scope connected. An update must not interrupt a running acquisition or generator.

The hosted build omits saving offsets to the scope and restoring them: restoring from a backup has not been exercised on hardware. A local build provides both. The project may move to GPL-3.0-or-later if supporting another device requires GPL code.

## Browser architecture

- **Web application.** The TypeScript interface uses pnpm, Vite and Biome. Offer an installable offline PWA. Use [WebUSB](https://developer.chrome.com/docs/capabilities/usb) from a secure origin with explicit device selection. Check [browser support](https://developer.mozilla.org/en-US/docs/Web/API/WebUSB_API) and Linux permissions before offering connection. Always offer offline replay.
- **Native application deferred.** Desktop packaging, Tauri and a native transport for the UI are out of scope until a separate decision. Keep the existing Rust CLI for automation and hardware regression checks.
- **Shared Rust core.** Reuse the protocol and calibration work from [hantek6xx4-lib](https://github.com/DKrepsky/hantek6xx4-lib). Separate packet encoding, acquisition state, sample conversion and measurements from synchronous USB calls. Compile portable logic to WebAssembly. Let browser code await WebUSB transfers rather than assuming a native blocking driver will compile unchanged. Replay supplies recorded frames through the same analysis path.
- **Rendering.** Evaluate WebGPU with a WebGL2 fallback. Keep USB acquisition, processing and painting independent. Pass bounded batches of binary samples, not JSON per point. Preserve extrema when reducing samples to screen pixels. Measure on the target hardware before choosing a renderer.

One transport owns the scope at a time. Each frame carries raw ADC codes, applied settings, probe scaling, calibration provenance, sample interval, trigger position, sequence and timing quality. Preserve recorded settings when live controls change. Stop or mark recording gaps when queues fill. A display may skip stale frames; a recording must never silently discard them.

No firmware programming, arbitrary EEPROM writes or raw vendor command console. The only permitted persistent operation is a separately confirmed, verified self-calibration offset change or rollback on the supported board and firmware. Narrow operations to tested hardware profiles. Never identify a model from a shared USB ID alone. Require an explicit action to enable generator output. Stop on cancellation and report unknown output state if shutdown fails. Never resume output on reconnect or session restore.

Use `requestDevice` and `claimInterface`, then `controlTransferIn`/`controlTransferOut` and `transferIn`/`transferOut` for approved operations. Check capabilities at runtime. Offer replay when WebUSB is unavailable.

## Interaction direction

Warm graphite surfaces, quiet graticule, high-contrast traces and stable tabular numbers. Use Geist for controls and Geist Mono for measurements. Give each channel an enduring color plus a number and label. Keep Run, Stop, Single, Autoset, timebase, channel scales, trigger and generator state visible. Let users resize or hide the analysis panes. Avoid imitation rotary knobs, unnecessary animation and modal dialogs during measurement.

| Gesture or shortcut | Behavior |
| --- | --- |
| Wheel over trace | Zoom around the pointer without changing acquisition settings |
| Drag canvas or channel marker | Pan time or move that channel's zero reference |
| Drag trigger marker | Adjust threshold with a precise numeric readout |
| Double-click a value | Enter an exact value with engineering units |
| Drag a selection | Zoom, measure or export that interval |
| Space / S / A | Run or stop / single capture / autoset |
| `[` / `]` / G | Decrease or increase time per division / focus the waveform |
| Ctrl+K / Ctrl+Z | Find a command / undo a configuration change, including autoset |

Keyboard alternatives, visible focus, HiDPI support and reduced motion are baseline requirements. Never intercept measurement shortcuts while editing a value. Show disconnected, armed, triggered, timed-out, stopped and replay states distinctly.

**Devices.** Design for a desktop with a mouse and for a touch tablet in either orientation. On tablets keep a fixed frame, stable control positions and targets of at least 40 px. Phones are the lowest priority: the tablet layout only degrades to a phone screen. A phone needs a separate design before it counts as supported, and iPhones cannot connect because Safari has no WebUSB.

Study PicoScope for measurement workflows, Saleae Logic for trace navigation, Tektronix and Keysight for direct manipulation, WaveForms for combining instruments, and Linear and Raycast for command access. Compare two or three original layouts against the same real capture before committing to one.

Offer automatic signal detection and an explicit autoset preview. Keep the unprocessed data available when applying interpolation, averaging or filters. Label derived traces and never draw continuity across missing data. The [pulse lesson](docs/manual.md#web-oscilloscope) uses an approved recording of the scope’s own compensation output.

## Capability roadmap

| Area | Intended capabilities |
| --- | --- |
| Acquisition | Four independent channels, range, offset, coupling, probe factors, bandwidth limits, Auto/Normal/Single, trigger position and delay, roll view, averaging, envelope, peak preservation, intensity grading and persistence |
| Finding events | [Trigger modes and multi-channel conditions](#trigger-roadmap), plus history search by pulse width, anomaly or decoded transaction. |
| Views | Overview plus synchronized zoom, overlays, reference traces, XY/Lissajous, rewind, compare, annotations, configurable workspaces and a capture history with visible gaps |
| Measurements | Cursors, frequency, period, amplitude, RMS, duty, rise/fall, overshoot, pulse width, slew, phase and propagation delay. Statistics, histograms, trends and pass/fail masks. |
| Signal processing | Math expressions, filters, integration and differentiation. Windowed FFT, spectrogram/waterfall, harmonics and THD. Keep original samples accessible. |
| Protocols | Start with UART, SPI and I²C. Add CAN, LIN, 1-Wire, PWM and Manchester. Link decoded rows and waveform regions in both directions. Respect analog bandwidth, channel count and sample-rate limits. |
| Generator | [Standalone function and arbitrary waveform generator](#generator-roadmap) with optional synchronized acquisition and frequency-response measurements. |
| Reproducibility | Local session files, recording and playback, real-data demo, automation, CSV and binary data, PNG/SVG plots and measurement reports. Save reference data and processing settings, not just pixels. |

## Trigger roadmap

One input triggers a capture of all enabled channels on a shared time axis. Keep this as the default for measuring delay and phase between channels. The [web controls](docs/manual.md#acquisition-controls) offer alternating edge acquisitions and software event matching. [Bench checks](docs/hardware.md#pulse-width-and-analog-controls-on-v100e005) cover pulse widths, bandwidth limiting and hardware zero on selected inputs. Verify video sync with an appropriate source and characterize pre-trigger positioning separately. The list below defines acceptance criteria, not verified hardware capabilities.

1. **Alternate triggering.** Give two unrelated signals independent trigger sources, levels and slopes. Label which source triggered each record. Never measure relative phase or delay between separately triggered records.
2. **Pulse width and video.** Add pulse polarity, width and comparison controls, then video sync selection. [Hantek lists both modes and alternate triggering](https://www.hantek.com/products/detail/10164). Verify which conditions the 6204BD evaluates on the device before labeling them hardware triggers.
3. **Logic conditions.** Combine channel thresholds and edges with AND or OR. For example, find a CH1 rising edge while CH2 is high, or a rising edge on either input. Show the threshold and polarity for each input.
4. **Sequences.** Match two or three ordered edges with independent inclusive delay windows. Allow an extra level condition at completion and a holdoff before the next start. Preserve the measured intervals and selected samples in replay and event recordings. Test reversed order, expired candidates, exact boundaries and gaps.
5. **Signal faults.** Events supports window, runt, timeout and periods outside an allowed range on live and recorded samples. [CH4 checks](docs/hardware.md#period-fault-and-statistics-checks) cover period search, live stopping and frame statistics. Use independent timing equipment before interpreting measured jitter as source jitter.

Show a plain-language summary of the active condition and distinguish **hardware trigger**, **live software match** and **history search**. Start with software matching for logic and sequences unless device support is verified. Software can miss events between acquisitions. Never match across a gap or treat missing samples as evidence that a timeout elapsed.

## Transient and settling analysis

[Contact bounce and Analog settling](docs/manual.md#events) support live search, history characterization, comparison summaries and per-event CSV. [CH4 checks](docs/hardware.md#transient-analysis-checks) verify edge handling and stopping, not a physical switch. Estimate the target from each step’s final interval or use a selected stable plateau as a fixed target.

Answer two questions: **How long did the signal take to settle? What did it do before it settled?** Use the same analysis on live captures and saved records. Start with a digital contact preset and an analog step preset. Keep threshold choices, units and direction visible. Never alter the original samples.

### 1. Digital contact bounce

- Select an input, rising, falling or both directions, active-high or active-low wiring, low and high thresholds, and a required stable duration. Label press and release according to the wiring. Use hysteresis so noise between thresholds does not count as a reversal.
- Require an observed starting state. Start timing at the first qualifying transition to the new state. Each reversal restarts the stability check. End bounce time at the **last entry** into the new state that satisfies the stable duration, not at the later confirmation time. A clean edge has zero observed bounce. Report electrical contact timing, not travel time from physical actuation.
- Show first contact, last bounce and confirmation on the waveform. Report bounce duration, unwanted reversals, longest temporary return to the old state and shortest resolved glitch. Define the count explicitly so a return and a re-entry cannot be mistaken for one edge.
- Offer an optional minimum glitch width, off by default. Show excluded events and let the user compare filtered and unfiltered results. Never imply detection of pulses shorter than the available sample resolution.
- Use cases include keyboard switches, push buttons, relays and rotary encoder contacts. Treat invalid quadrature sequences as a separate protocol check, not as ordinary bounce.

### 2. Analog step response

- Choose a start event on the measured input or a simultaneous reference channel. Accept a fixed final target or estimate it from a marked, stable tail. Show the estimate and reject an unstable or insufficient tail. Support absolute voltage tolerance and a percentage of the step amplitude.
- Measure from the start event to the first entry that remains inside the tolerance band for the required duration. Restart the check on each excursion. Mark confirmation separately and flag later excursions within the observation interval. Allow a stricter requirement to remain in band through the end of the gate.
- Show the target, tolerance band and excursions. Report overshoot, undershoot, ringing, recovery time and residual noise over a labeled stable interval (AC RMS about the mean and peak-to-peak). Distinguish noise from DC error. Use this for supply startup, load steps, amplifier settling, ringing on digital lines and sensor stabilization.

### 3. Repeated characterization and acceptance checks

- Collect multiple transitions per capture. Keep press and release distributions separate. Report resolved, incomplete and failing counts, median, P95, worst duration, maximum reversal count and failures against a user-defined time limit. Link each result to the original waveform and interval.
- Compare switches or test runs. Offer an optional debounce suggestion based on a stated observed statistic plus a user-selected margin. Show sample size and exclusions. Do not present an observed maximum as a guaranteed safe firmware setting.
- Integrate with **Events** for live stopping and history search. Support limits on settling time, reversals and interruptions. Export settings, per-event measurements, timestamps and evidence references. A missing baseline, truncated confirmation window or acquisition gap cannot establish a pass. Do not join separate captures or count unobserved time as stable.
- Verify clean edges, multiple reversals, press/release inversion, threshold chatter, filtered glitches, exact duration boundaries, late excursions, missing samples and truncated records. For example, a final return 3 ms after first contact followed by 5 ms of stability reports **3 ms bounce**, confirmed at **8 ms**. Cross-check generated fixtures against cursor measurements, then qualify on real switch and analog recordings. Keep source-specific limitations explicit.

## General fault capture and workstation improvements

1. **Capture the next N events.** [Events](docs/manual.md#capture-multiple-events-with-context) collects any configured software match with bounded context, distinguishing matches from matching frames. Local recordings and `.ohrec` archives preserve the timeline, raw captures, measurements, settings and omission counts. [CH4 checks](docs/hardware.md#multi-event-capture-checks) cover shared frames, overlapping windows, interrupted collection, sparse replay and archive import. Acquisitions are not gapless.
2. **Analysis across traces and ranges.** [Math](docs/manual.md#math-and-power-measurements) plots three independent formulas, including shunt current, instantaneous power and integrated energy. Measurements trends include frequency and duty. Notes pins named ranges and exports results. Decoded exports retain record timestamps and flag transactions cut by either boundary. [CH4 checks](docs/hardware.md#math-and-range-checks) cover a modeled load and adjacent ranges, not electrical calibration.
3. **Display layouts.** [Named layouts](docs/manual.md#layouts) store side panel width, the active view and tool, channel labels and colors, and favorite readings locally. Analog, digital and power presets change only the display. Hardware settings and output control remain separate.
4. **Bench qualification.** Continue the [remaining qualification checks](#remaining-qualification-boundaries), including matched-cable skew, a known RC filter, independent voltage and generator timing references, and real UART, SPI, I²C and CAN traffic.

## SwitchLab companion project

The [SwitchLab tool](docs/manual.md#switchlab) extends the contact analyzer. It supports portable runs, two-slot comparison and debounce replay. Keep the [standalone site proposal](docs/switchlab.md) separate from the original oscilloscope release criteria.

1. **Offline first.** Import multiple sessions as one labeled run. Export a versioned dataset and reproduce all 100 observed Nuphy Pink transitions from the original samples. Keep digital bounce separate from analog settling.
2. **Simulate debounce.** [Threshold tuning](docs/switchlab.md#threshold-tuning) and [per-policy window search](docs/switchlab.md#shortest-windows-by-policy) freeze reference edges, rank pairs on A and test winners on B. Pink replay covers five policies at 1–8 kHz with failures linked to samples. Collect matched Yellow captures, independent specimens and externally timed labels for bench validation.
3. **Compare runs.** Use the same engine for the workstation and a proposed standalone static comparison site. Verify local-only import and reproducible comparisons. Publishing datasets and deploying that site remain separate decisions.

## Generator roadmap

Treat the generator as an instrument in its own right. A user can drive another device without connecting any scope input. Keep loopback optional. Opening a preset, editing a waveform or reconnecting USB must never start output.

**Daily operation:** [Generator](docs/manual.md#generator) is workspace 5, after Analyze. Its remote uses the same draft and active settings. Let users drag, dock or collapse the remote and use a bottom sheet on narrow screens. Keep the active waveform and an independent output stop control in the header. A draft must never masquerade as the active output. Continuous is the default mode, not the power-on state. Start explicitly. Keep finite bursts and optional loopback available. Reserve triggered bursts for a confirmed hardware trigger source.

**Comparison:** preserve the generator request with loopback sessions. Show the measured return, an optional edge-aligned ideal trace and their voltage difference. Report amplitude and frequency errors, residual RMS, phase drift and sine harmonic distortion. Do not equate drift with absolute propagation delay. [Loopback measurements](docs/hardware.md#generator-waveform-checks) cover four shapes, not exact burst length or levels under an external load.

**Implementation and remaining bench checks:**

1. **Reliable output control.** Verify standalone operation, cycle count, start and stop timing, and output levels under known loads. Investigate the early end of the square-wave capture. Characterize usable frequency and amplitude ranges by waveform. Test Stop, disconnect and host failure independently. Never assume that closing the browser turns the hardware off.
2. **Pulse and waveform controls.** The editor links pulse width to duty and frequency, and supports both ramp directions, adjustable triangle symmetry, staircase levels and phase advance. [Range checks](docs/hardware.md#expanded-generator-range) cover selected unloaded settings. Characterize pulse fidelity near the DAC update limit.
3. **Arbitrary waveforms.** [The editor](docs/manual.md#arbitrary-waveforms) converts formulas, CSV and captured regions to normalized periodic tables. [CH3 checks](docs/hardware.md#arbitrary-playback-and-stepped-sweeps) cover an asymmetric formula, captured-period replay, sweep levels and cancellation.
4. **Noise, tones and modulation.** [CH3 loopback](docs/hardware.md#periodic-waveform-spectra) checked seeded noise, multitone, AM, FM and chirps at 1, 5 and 10 kHz table repetition. These are not streaming modulation or nonrepeating noise. Use an independent analyzer to distinguish output images from acquisition aliasing.
5. **Sweeps and response measurements.** [Stepped sweeps](docs/manual.md#stepped-sine-sweeps) support both directions, linear and logarithmic spacing, optional two-channel response plots, independent dwell and capture length, saved ADC evidence, point repeats and CSV. [An unrelated return was rejected](docs/hardware.md#arbitrary-playback-and-stepped-sweeps). The common-source check covered 1 kHz–10 MHz. Characterize dwell jitter and channel skew and verify a known filter before relying on phase or gain.
   [Square switching](docs/manual.md#switching-measurements-and-square-sweeps) adds independent voltage or percentage thresholds, edge-pair delays, rise/fall, high duty and VIL/VIH checks. [Hardware checks](docs/hardware.md#automated-pc817-sweep) covered normal completion, active-output cancellation, idle voltage and partial replay. Cancellation through **Stop output** does not establish shutdown after a host failure.

For each feature, distinguish requested settings from measured output. Document the tested board revision, load, limits and timing accuracy. Verify output independently where loopback cannot establish them.

## Workstation interaction decisions

Bench is the default. The [scope strip](docs/manual.md#workstation-controls) changes settings for the next acquisition; the plot toolbar changes the view of captured samples. Readings and tools share a side panel instead of stacking above the plot. Compare and Analyze start with the side panel closed. Timeline adds a record navigator. The views share the record, cursor, selection and measurements for live capture and replay.

### Live versus recorded comparison

Load a known-good session, CSV or [local recording frame](docs/manual.md#workstation-controls) as a reference without replacing the current capture, stopping acquisition or applying the file's settings. Keep the reference across runs until explicitly cleared. Choose the measured and reference channels independently. Portable comparison sessions include the reference only on request and always reopen with automatic stopping disarmed.

- Overlay a dashed reference, compare synchronized plots side by side or plot measured minus reference. Share zoom, pan, cursor and selection. Use physical time and volts, not pixel coordinates.
- Align by nominal trigger, corresponding edge or manual offset. Show the applied shift and any interpolation. Edge alignment can hide timing faults. Never extrapolate, interpolate across gaps or infer synchronization from unrelated captures.
- Draw an adjustable voltage tolerance band and mark excursions. Check every acquired frame before display throttling. [Stop after a chosen number of failing frames](docs/manual.md#workstation-controls), retain post-event context and index the failures for replay. Missing samples cannot pass, and time between acquisitions remains unobserved.

### Positioning and channel math

- Drag a channel's zero marker vertically, or drag its trace in positioning mode. Double-click to reset. Allow independent scale, automatic stacking, overlay and linked movement. Keep display transforms separate from hardware offset and probe scaling. Moving a trace must not change its samples, trigger, measurements or math.
- Support inversion, calibrated transducer factors and units, horizontal probe deskew and subtraction of a saved reference. Preserve original samples. Label any resampling and do not imply timing precision beyond what the acquisition supports.
- Treat derived channels like inputs for color, positioning, scaling, cursors, region measurements and FFT. Evaluate aligned values, not screen coordinates. Propagate units: subtraction of volts gives volts, V × A gives watts, V × V gives V². A zero denominator or absent sample creates a gap, never a zero reading.
- Start with channel arithmetic. Extend to a unit-aware expression editor with live preview, syntax highlighting, completion and reusable formulas. Examples: `CH1 - CH2`, `CH1 + CH2`, `CH1 * CH2`, `CH1 / CH2`, `CH1 / 0.1Ω`, `abs(CH1)`, `integrate(CH1)`, `diff(CH1)`, `lowpass(CH1, 10kHz)` and `delay(CH2, 20ns)`. Keep filter history independent of display zoom.

### Cursors and gates

- Tap to place a tracking cursor. Drag the line to move it. Drag empty plot space in either direction to create a selection. Use the same interactions for mouse, touch and stylus. Provide a magnified view above the finger, larger touch targets, sample stepping, two-finger zoom and pan on the time axis, and an explicit pan tool.
- Label the earlier boundary A and the later one B. Show both times, Δt, reciprocal interval, sample count, and each trace's A, B, B−A and average slope. Use the reference period for phase only when known. Reciprocal interval is not a measured frequency. Show no reading at a boundary past the final sample.
- Allow moving a locked pair without changing separation. Offer vertical time cursors, horizontal voltage thresholds, crosshair and waveform tracking. Snap to samples, rising or falling edges, peaks or zero crossings. Make any interpolation explicit.
- Measure the half-open interval [A, B). Keep it pinned when zooming or panning. Show min, max, peak-to-peak, mean, RMS and population standard deviation. Estimate frequency and duty only from complete cycles. Update during drags, including for math traces. Clear restores visible-range measurements.

## Browser hardware verification

1. Establish the native baseline on the repaired V1.00/E005 unit. Reuse the CH3 sine and CH4 compensation setup, then test four active inputs. [WebUSB depth checks](docs/hardware.md#webusb-capture-depth) cover four active inputs with one known signal, not four independent calibrated sources.
2. In a Chromium browser, test selection of the running `04b5:6cde` device, interface 0, bulk OUT 2 and IN 6, vendor transfers, identity and calibration reads. Exercise cancellation, permission denial, busy interfaces, unplug and reconnect. Keep the recovery path separate.
3. Compare triggered acquisition, live painting and a bounded generator burst against native Rust at identical settings. Verify generator shutdown before testing disconnects. Use recorded frames for exact analysis parity and live traces for timing and level comparisons.
4. Report sample rate, acquisitions per second, frame delivery latency (median and p95), UI responsiveness, memory growth, dropped frames and unknown intervals separately. Include foreground, background, stopped and resumed runs. Never infer continuous coverage from frame rate.
5. Document any WebUSB limitations and keep replay available. Do not promise unattended generation or gapless logging without evidence. Support another instrument only after identifying and testing its protocol and limits.
