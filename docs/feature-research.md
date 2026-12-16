# What a scope should do when something goes wrong

Companion to the [workstation proposal](../PRODUCT.md). The field notes are qualitative reports, not a survey. See the [professional feature-gap audit](#professional-feature-gap-audit) for the comparison with vendor documentation. Neither establishes 6204BD capabilities without local evidence.

**Recommendation:** design the first viewer around a single hard-won capture. A user should be able to stop, try another scale, undo autoset, measure one burst, save the evidence and reopen it without touching the circuit again. This changes what we need in the frame format before we build the UI.

## First viewer: protect the capture

### 1. Save what the user measured

A [6254BD owner testing Hantek 2.2.6](https://plaza.rakuten.co.jp/teetee/diary/202106270000/) reported trouble saving and reopening waveform data, broken image export and cursors missing from PDF output. [AskElectronics contributors](https://www.reddit.com/r/AskElectronics/comments/1ktbplx/what_oscilloscope_software_features_are_a_must/) asked for quick, uncluttered screenshots and undo after autoset.

- Give **Copy plot** and **Save session** separate actions. Remove application chrome from the plot, not timing markers, cursor deltas, units, channel names, probe factors or scales. Offer a light print style.
- Keep the last stopped frame available through autoset and reconnect. Undo restores the previous view and acquisition settings without re-enabling the generator.
- **Check:** stop on a pulse, place two cursors, autoset, undo and disconnect. Reopen offline. The pulse, cursor readings and raw sample values must match. A failed export must leave the capture available for retry.

### 2. Explain why Single is still waiting

A [Saleae one-shot discussion](https://discuss.saleae.com/t/oscilloscope-one-shot-behavior/1055) describes a real race: an event satisfies the old threshold as the user drags to a new one. The Hantek reviewer above could not get a pulse-width trigger working. [Hackaday’s WaveForms review](https://hackaday.com/2016/12/28/review-digilent-analog-discovery-2/) found repeated gear menus and sparse help especially awkward around serial triggers.

- Show the armed condition in plain language, for example `CH4 rising through 1 V · Single`. Distinguish the requested threshold from the applied one. Show when adjusting it requires rearming. Provide a diagram for width comparisons and a labeled force action only where supported.
- **Check:** while armed at 3 V, request 3.5 V. If the old trigger fires, keep that frame labeled 3 V. If attribution is uncertain, say so. A forced capture must not look like a matched event.

### 3. Show the cost of changing the timebase or channel count

A [Digilent recording discussion](https://forum.digilent.com/topic/32911-help-with-high-sample-rate-campturerecording/) shows how easy it is to confuse device memory, host recording and sustained transfer rate. A [Keysight 1000 X review](https://hackaday.com/2017/05/02/scope-review-keysight-1000-x-series/) measured changes in acquisition rate across instruments and channel configurations and explained why rare glitches can disappear.

- Preview the resulting sample interval, points per channel and time captured before applying a change. Show the applied values afterward. Keep acquisition duration separate from the visible interval and USB delivery time. Label unknown dead time rather than reporting zero losses.
- **Check:** at 800 ns/sample, 4,096 samples cover 3.2768 ms of sample periods. That is only about three cycles at 1 kHz. Zooming must not change this budget. Never join separate records into a seemingly continuous trace.

## Analysis: make every result traceable

### 4. Use one time selection for measurements, decoding and export

[Saleae users wanted decoded rows between markers](https://discuss.saleae.com/t/export-data-between-timing-markers/1463), not just raw samples. Others requested [chronological marker order](https://discuss.saleae.com/t/timing-markers-list-order/2349) and [waveform-following cursors](https://discuss.saleae.com/t/logic-mso-cursor-waveform-tracking-feature/3840). The [WaveForms manual](https://files.digilent.com/manuals/WaveForms/3.25.1/scope.html) distinguishes whole-capture, visible and cursor-bounded measurements.

- Let each cursor follow a channel or stay fixed. Name ranges, sort by time and pin a measurement to a range. Use the same selection for RMS, FFT, statistics, raw export and decoded rows. Keep original timestamps and mark partial transactions.
- **Check:** select the middle burst of three and pan away. The pinned RMS and export must still refer to that burst. Adjacent ranges must not duplicate a boundary sample. Show insufficient data rather than an invented frequency.

### 5. Let the user challenge a decoded byte

An [r/embedded SPI discussion](https://www.reddit.com/r/embedded/comments/14lyvxg/) describes expecting a continuous clock on a bursty bus and the value of seeing digital interpretations beside analog inputs. The 6254BD owner found a nominal 250 kbit/s CAN setup was actually running at 125 kbit/s by measuring pulse widths.

- Offer a guided SPI setup with explicit channel roles and an example chip-select trigger. Show decision thresholds, sampling instants and estimated samples per bit. Suggest candidate rates with evidence, not silent corrections. Keep the analog traces visible.
- **Check:** select a suspect byte, inspect its bit decisions and change the decoder threshold offline. Never change the captured voltage data, invent missing edges or complete a packet across a gap.

### 6. Teach a task on a real recording

The [Keysight review](https://hackaday.com/2017/05/02/scope-review-keysight-1000-x-series/) praised consistent contextual help and built-in training signals. The embedded discussion shows the gap between knowing SPI and capturing it on a scope.

- Start with a recorded 1 kHz square wave. Guide the user through finding an edge, matching probe attenuation, measuring the period and identifying clipping. Later add a missing pulse and a bursty bus example. Make each lesson optional and searchable by task.
- **Check:** complete the exercise offline without requesting USB permission. Changing the probe factor should change reported volts, not timing. Do not treat this exercise as absolute calibration.

## Longer experiments: require hardware evidence

### 7. Catch the next N failures and survive interruption

[Saleae support](https://discuss.saleae.com/t/logic-2-stops-recording-data/3532) recommended saving smaller sessions for overnight runs. This is different from merely keeping the last few frames in RAM.

- Offer a quota in time, bytes or matched events. Save complete chunks with an index, pre/post-event context where available, and explicit gaps between acquisitions. Link each outlier in a trend or histogram to the original frame. Prefer native recording until browser storage and background behavior are measured.
- **Check:** interrupt a recording during a write. Recover previously committed frames, flag the incomplete tail and stop cleanly on full storage. Report how many matches were observed, not how many happened on the wire.

### 8. Make a suspicious Bode point inspectable

A [Digilent loop-gain discussion](https://forum.digilent.com/topic/1652-network-analyzer-for-loop-gain/) recommends longer settling for resonant circuits. A smooth sweep can obscure a measurement taken before the circuit settles.

- Control settling time and minimum measured cycles separately. Save both input and output traces per point, use their measured ratio and flag weak reference levels, clipping and unstable phase. Let the user repeat one point without rerunning the sweep.
- **Check:** compare a loopback with a known filter. A disconnected reference should produce an invalid point, not extreme gain. Bound stimulus levels and duration, and check cancellation before enabling unattended sweeps.

## What to settle before UI implementation

Use immutable sample records with a settings snapshot, a trigger record and explicit timing uncertainty. Store cursors, ranges, decoder settings and derived results separately, keyed to the source records. This supports undo, replay, range export and outlier inspection without copying or modifying raw samples. Validate the design first against the [existing bench observations](hardware.md) and the WebUSB trial, not another vendor’s throughput figures.

## Professional feature-gap audit

**Decision:** Keep [bench qualification](../PRODUCT.md#remaining-qualification-boundaries) as the release priority. Rank new features by what they let users verify from data the 6204BD already captures. Keep the app static, local and usable offline. This is a comparison of documented workflows and current source, not a head-to-head instrument test. The checks below are proposals, not test results.

| Reference | Vendor workflow | Current Hantek workstation and remaining gap |
| --- | --- | --- |
| **PicoScope 7** | [Measurement logging and per-measurement gates](https://www.picotech.com/library/knowledge-bases/oscilloscopes/measurements), [masks generated from a source or imported](https://www.picotech.com/library/knowledge-bases/oscilloscopes/mask-limit-testing), and [actions on measurements, masks or decoded events](https://www.picotech.com/library/knowledge-bases/oscilloscopes/actions). | The [measurement lab](../web/src/lab.ts) has a rectangular forbidden zone, batch limits, a rolling histogram and CSV reports. Compare can stop on reference deviations and Events can save context. There is no shared, reusable pass/fail test with a per-acquisition result log. |
| **Saleae Logic 2** | [Analyzer-aware filters and bidirectional waveform/table navigation](https://www.saleae.com/support/logic-software/viewing-and-analyzing-data/data-table-and-terminal), [channel-and-range measurements](https://www.saleae.com/support/logic-software/viewing-and-analyzing-data/measurements-timing-markers), and [higher-level interpretation of decoded frames](https://www.saleae.com/support/extensions-api/extensions/high-level-analyzer-extensions). | [Analyze](../README.md#workstation-controls) already inspects UART, SPI and I²C bit decisions and exports selected rows with partial flags. The [session schema](../web/src/decoder-view.ts) saves one decoder, and the [analyzer](../web/src/analysis.ts) renders one mode with text filtering. Correlating two buses still means switching modes. |
| **Digilent WaveForms** | The [Scope manual](https://files.digilent.com/manuals/WaveForms/3.25.1/scope.html) describes measurement regions, instrument-dependent device buffering and direct recording. [Network Analyzer](https://files.digilent.com/manuals/WaveForms/3.25.1/network.html) adds averaging and coherence across trials at each point. [Script](https://files.digilent.com/manuals/WaveForms/3.25.1/script.html) saves automation with the workspace. | [Experiment setups](../README.md#experiment-setups) save hardware drafts, not analysis checks. [Stepped sweeps](../README.md#stepped-sine-sweeps) already separate settling from measured cycles, preserve ADC data, normalize against a baseline and repeat a point. Original and latest repeat are available; multi-trial point statistics are not. |
| **Rigol DHO900 and DHO4000** | [DHO900](https://download.rigol.com/en/Manual/Digital%20Oscilloscope/DHO900/DHO900_DataSheet_EN.pdf) (pp. 13–18) documents search-to-trigger copying, waveform and measurement histograms, and separate digital inputs via a logic probe. [DHO4000](https://download.rigol.com/en/Manual/Digital%20Oscilloscope/DHO4000/DHO4000_DataSheet_en.pdf) (pp. 11, 15–21) documents hardware triggers, segmented recording and up to four simultaneous decoders. | [Events](../web/src/events.ts) already has AND/OR and two-edge sequences **in software**, plus history navigation and bounded event capture. It does not expose a Rigol-style hardware trigger for those conditions. Rolling frame statistics do not give a per-cycle distribution. |
| **Siglent SDS2000X HD and SDS3000X HD** | [SDS2000X HD](https://www.siglent.com/na/products-overview/sds2000x-hd/) has gated measurements on math, reference and history traces and variable-excitation Bode analysis. [SDS3000X HD](https://siglent.oss-cn-shenzhen.aliyuncs.com/English_content/Document/Oscilloscope/SDS3000X%20HD_Datasheet_EN01C.pdf) (pp. 2–10) adds a measurement track within the record, sequence capture, serial/zone triggering and hardware mask tests. Protocol options vary. | [History scans](../web/src/audit.ts) already calculate trends and verdicts from retained frames, and [Notes](../web/src/annotations.ts) pins ranges with basic readings. Neither is a track of individual resolved cycles linked to their sample intervals. A browser mask on captured data is not a hardware zone trigger. |

### Ranked web-first gaps

1. **Reusable pass/fail tests and bounded result logging.** Start with existing metric limits, the rectangular mask and the reference tolerance. Save the gate, channel, settings and optional reference with the test. Evaluate each received frame before paint; log its verdict and source identity, and retain failure evidence using the existing recording path. Add source-generated masks only after the same rule works in live and replay. No script execution or generator actions. **Accept:** replay the same pass, fail and incomplete frames live through a fixture and offline; get the same counts, first violation and CSV. Paint skips must not alter results. A gap without an observed violation is incomplete. Loading a test never arms it, and interruption preserves the committed rows and frames.
2. **Multiple decoders with one searchable event timeline.** Start with two existing decoder instances on one record, each with its own channels and threshold settings. Filter by decoder and typed fields (for example address or ACK state), jump in both directions, and save the setups locally. Defer plug-ins and additional buses. **Accept:** open a fixture with overlapping UART and I²C rows, find a write NACK without including a read-ending NACK, then jump to its sampled decisions and back. Save and reopen offline with identical row order and intervals. Export retains record-relative timestamps and boundary flags. Separate records or missing samples cannot complete a transaction. The [independent decoder checks](protocol-validation.md#findings-and-limits) use digital captures; validate analog frontend behavior separately.
3. **Independent measurement gates and per-cycle evidence.** Keep pinned notes and displayed-frame histograms. Add a gate per saved measurement, then show resolved period or duty values as a distribution with links to individual cycles. Do not mix per-cycle and per-frame populations. **Accept:** pin period on one burst and RMS on another. Changing zoom, the active selection or a display filter must not change either raw-input result. On a three-cycle fixture with one gap-broken cycle, export two resolved intervals and one unresolved observation, with the original sample indices and units.
4. **Repeatability evidence for response sweeps.** Keep several explicitly requested trials at a point and report gain spread, circular phase spread and exclusions. Start with offline replay of existing ADC-backed sweeps before adding live trial controls. Defer variable excitation until independent checks of load, output limits and shutdown. **Accept:** import repeated points with phase near ±180°, a weak reference and a clipped return; valid phase must not average to 0°, invalid trials stay inspectable and there is no USB activity on import. Compare a future matched-cable run and a known RC filter against an independent instrument before claiming tighter accuracy. [Saved channel-skew evidence](qualification.md#channel-skew-and-relative-response) did not reproduce the high-frequency result after restoring the original wiring.

### Hardware and deployment limits

- **Depth, channels and resolution are not software gaps.** [Hantek specifies](https://www.hantek.com/products/detail/10164) four analog inputs, 8-bit acquisition and 64K memory. [Bench records](hardware.md#webusb-capture-depth) confirm 65,536 slots on one input, 32,768 per input on two and 16,384 per input on four. Missing tail samples remain gaps. [Fast mode](hardware.md#fast-acquisition-on-v100e005) is channel-count dependent and its interleaved settings remain experimental. The Rigol and Siglent 12-bit converters and deep memory, [PicoScope 6000E on-device memory](https://www.picotech.com/oscilloscope/picoscope-6000e-series-3-ghz-5gss-deep-memory-mso-usb-oscilloscope) and [Saleae Logic's dedicated digital inputs](https://www.saleae.com/logic) are not reproducible by resampling, averaging or thresholding four captured analog traces.
- **Host history is not segmented acquisition.** The [browser checks](hardware.md#browser-recording-checks) observed 28.3–29.3 acquisitions/s in one two-input disk-recording setup. That is host throughput, not trigger readiness or a missed-event count. Rigol UltraAcquire and Siglent Sequence rates are vendor mode-specific maxima, not comparable browser benchmarks. [Roll](../README.md#roll-acquisition) is a separate 25 kS/s mode with an overrun guard, not proof of gapless high-speed capture. Do not claim hardware bus/zone triggering, trigger timestamps or low-dead-time segments without device support and an independent counted-event test. Qualify browser storage pressure and suspension separately.
- **Calibration and output safety need independent evidence.** [Estimated voltage, nominal timing and lane-dependent bias](qualification.md#voltage-and-time-calibration) are not corrected by adding digits. Separate replay checks from voltage, timebase, bandwidth and skew qualification. Do not promise unattended generation: a separate instrument must observe full bursts, loads and output behavior on disconnect or host failure. Keep the current explicit start and unknown-output-state rules.
