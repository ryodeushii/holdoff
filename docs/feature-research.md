# What a scope should do when something goes wrong

Companion to the [workstation proposal](../PRODUCT.md). These are qualitative reports, not a survey or a comparison of current releases. The observations link to original discussions and reviews. The proposed behavior and checks are our design choices. Reports about other instruments do not establish 6204BD capabilities.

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
