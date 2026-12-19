# open-hantek-6204bd

A Linux oscilloscope workstation for the Hantek 6204BD, with a WebUSB app and Rust command-line tools. Independent of Hantek.

The default probe only lists USB candidates, alternate settings and endpoints. It does not claim an interface or upload firmware. A separate experimental loopback command uses [hantek6xx4-lib](https://github.com/DKrepsky/hantek6xx4-lib) for acquisition.

The [recovery utility](docs/eeprom.md) can back up a 24LC64, boot a recognized firmware image in RAM and preview a narrowly scoped header repair. Within that utility only `repair --write-header` writes EEPROM. The browser has a separate, experimental [offset-only operation](docs/qualification.md#persistent-scope-offsets). Do not use it on an unidentified device.

**Compatibility warning:** Do not force a 6022 driver to operate this 6204BD. A sampling command on the 6022 collides with a firmware operation that can overwrite the 6204BD boot header. See [the evidence](docs/hardware.md#boot-header-diagnosis).

## Workstation plans

[Run the web app](#web-oscilloscope) for live acquisition or local replay. [Product plans](PRODUCT.md) and [field research](docs/feature-research.md) cover the longer-term roadmap.

## Run the probe

Use stable Rust with Cargo and a C toolchain. Install `libusb` and `pkgconf` on Arch or CachyOS. On Debian or Ubuntu, install `libusb-1.0-0-dev` and `pkg-config`.

1. Disconnect the scope from USB.
2. Run `cargo run --locked` as your normal user.
3. Connect the scope without probes or generator cables.
4. Wait several seconds and run `cargo run --locked` again.
5. Compare the USB IDs in both runs. Device numbers can change after reconnection.

| USB ID | Interpretation |
| --- | --- |
| `04b4:8613` | Generic Cypress FX2. The ID alone does not identify a scope. |
| `04b5:6cde` | Matches Hantek's 6000B Windows driver. The ID does not distinguish models. |

If the probe finds neither ID, compare `lsusb` before and after connection. Share only the changed line, without serial numbers. Do not load firmware based on a USB ID alone.

### Record startup drift on Linux

For a known 6204BD (6000 / V1.00 / E005), leave the inputs bare, release the scope in Chrome and connect only one scope. Replace `001:114` with the current zero-padded bus and device numbers from the probe. Use a new output directory for each run.

```bash
mkdir -p captures
run=$(mktemp -d captures/startup-XXXXXX)
cargo run --locked --release --bin cold_start -- --arm 001:114 >"$run/frames.csv" 2> >(tee "$run/run.log" >&2)
```

Wait for **Armed** before disconnecting. Reconnect the same scope on the same USB bus within an hour. Do not reopen it in Chrome until **Complete**. The recorder checks the stored table digest before and after reconnect and after acquisition. It configures acquisition in RAM, without generator, firmware or EEPROM writes. Use `--now` instead of `--arm` for one visit without unplugging.

Visits start at 0, 1, 5, 10 and 20 minutes from settled USB detection, not power-on. Each records 64 frames per range on CH2 then CH4, DC, 2 then 5 mV/div, 1 GS/s. CSV times are host milliseconds from the logged origin. The driver accepts 16,384 samples and drops the first 16 on untriggered reads. Compare signed mean ADC errors and within-frame noise, not absolute volts. This baseline does not replace the [65,536-sample browser test](docs/qualification.md#full-depth-diagnostic-verification) or qualify a correction.

## Web oscilloscope

Hover over a control, move to it with Tab, or hold it on a touchscreen for a short explanation. Press Escape to dismiss the tip. Measurement names and SwitchLab table columns also have definitions.

Install the native build prerequisites above and Node 24 or newer. From `web/`, run `pnpm install --frozen-lockfile` and `pnpm dev`. The build uses Cargo to generate protocol tables from the pinned Rust driver. Open the local URL in Chromium. A production build (`pnpm build`) generates `web/dist/` for a static HTTPS server. No local USB daemon is required.

For offline use, open the production build and wait for **Available offline** in **Device**. Reload once before disconnecting the network. The browser caches the app on that origin, separately from recordings. Install it from the browser menu or the install button when available. When **Device** reports **Update ready**, stop acquisition and output before closing all app tabs to activate the new version.

**Live hardware:** use only the 6204BD with PCB V1.00 and FPGA E005. Other models can share the USB ID and board family. Close other scope applications and disconnect unrelated circuits. Choose **Check connection** for a read-only board, calibration marker and latency check. Select the DSO device if prompted. The app can reuse an existing browser grant. WebUSB requires localhost or HTTPS and user access to the USB interface.

1. Connect the compensation output to CH4 with a ×1 probe. The default trigger is CH4 rising at 0.5 V. Leave the generator off. Set the sweep in the strip above the plot to **Auto** to capture without an edge.
2. **Run** starts repeated acquisitions. **Single** stops after one record. Normal waits for an edge until stopped. **Stop** ends acquisition and leaves the current history available. USB stays claimed while continuous output is running. A new run replaces unpinned history on its first frame.
3. Use the strip above the plot for the common settings. Click **CH1**–**CH4** to enable an input, choose its volts per division at the probe, and open the label beside it for coupling, probe factor, the 20 MHz limit and analog zero. Step the time per division with **‹** and **›**, `[` and `]`, or the mouse wheel. The trigger group sets source, edge, level and sweep. **Setup…** holds every setting, including pulse and video triggers, pre-trigger and software calibration. Each change applies at once; during Run the scope stops and rearms. **Autoset** captures one Auto record and previews suggested settings. Review before applying; **Undo** restores the prior configuration.
4. **File → Save or export** saves a stopped frame as a local JSON session with sample arrays, available raw ADC bytes and view settings, as input-voltage CSV (selection or full record), or as a plot PNG. **File → Open capture** accepts these sessions and CSV files, including native loopback CSVs. Replay does not apply settings to hardware.

Readings and measurements show engineering units beside each value, for example `−17.71 mV` or `292.9 µs`. Where the sample interval or ADC step is known, it limits display precision. Export formats and stored samples are unchanged.

Open an offline lesson from the welcome screen or search **Tools** (`Ctrl+K` or `⌘K`). Use the arrow keys to choose a command and Enter to run it. Lessons replace the displayed capture; save your work first. They never request USB access.

On **Timeline**, focus the overview and press Left or Right to pan half a visible window, or Home and End to jump to the beginning or end. **Set time** enters exact cursor and range positions without dragging.

- **Measure a recorded pulse** uses a real CH4 compensation recording. Find a rising edge and measure one period. Probe-factor and clipping simulations change the exercise, not the scope.
- **Find a missing pulse** asks you to bracket the missing cycle with an A/B selection or choose an interval.
- **Decode a synthetic SPI burst** lets you inspect two chip-select windows and check your byte choices against the recorded sample positions. Both this and the missing-pulse exercise use generated signals, not calibration evidence.

**Samples per input** starts at 4,096. One input can use all 65,536 samples, two can use 32,768 each, and three or four can use 16,384 each. At 10 ms/div these limits give 2.62144 s, 1.31072 s and 655.36 ms per record respectively. Larger records take longer to acquire and transfer. T marks the nominal trigger position, not the measured crossing. Untriggered Auto frames exclude the first 16 stale samples. Voltage conversion uses the [6204BD nominal scale](docs/qualification.md#windows-conversion-audit) and selected probe factor. These are estimates, not absolute calibration.

**Device → Calibration** opens scope zero, probe zero and self-calibration in their own dialog. Scope zero checks zero drift without writing EEPROM and shows one step at a time. Stop acquisition and output, leave the scope powered for at least 20 minutes, then disconnect every input cable. The displayed clock measures time observed in this tab, not actual power-on time. Recheck after a 5 °C ambient change. The optional 30-day reminder is a browser preference, not a manufacturer interval. Read the tables to load this unit's history and reminder.

1. Choose **Read stored tables → Download backup**. Verify that the file is 1,732 bytes and its SHA-256 matches the displayed digest. It contains the original offset table followed by the gain table, not a full EEPROM image. Keep the file private.
2. Confirm warm-up and bare inputs. **Run zero trial** compares original settings with small temporary DAC shifts on all four channels. Relays click during range changes. Wait for restoration before reconnecting inputs.
3. Review **Checks and before / after**. Values are signed errors in ADC codes, not volts. Up to eight completed checks stay on this browser origin. A rejected or unchanged group keeps the stored setting.
   At 2 and 5 mV/div, **Spread** compares four averages of 16 frames each. Other ranges compare four individual frames. Hover over a history row to see the individual frame range. A single frame mean outside ±24 raw codes excludes the group even if its average looks stable.
4. **Use verified shifts** opts into improved groups for this device in this tab only. **Use stored settings** removes the override for the next acquisition. Releasing the device or reloading also clears it. Retest any external two-point fit after changing offsets. The [bounded trial](docs/qualification.md#native-self-calibration-and-reversible-zero-trials) is not a factory gain calibration or an EEPROM restore utility.

**Device → Calibration → Advanced · self-calibration and restore** is separate from the center-only trial. The stored offsets may be a previous user calibration. Reselect the exact backup file and confirm the bare-input setup. **Preview center correction** shifts both endpoints by the same amount, preserving their span. It tests the same correction across every shared range in three passes, restoring stored settings after each test. Allow up to 16 minutes. Expand a pair to compare all three readings. Only groups that pass every check are selectable. None are selected initially. Select the groups you want, then choose **Review save**. Changing the selection cancels the review and clears its confirmation. **Preview endpoint search** instead measures the two ends independently. Open **All 36 groups** for the baseline, decision and median normalized reading at each DAC word. Near a threshold, the preview shows the fourth through thirteenth ranked readings from 16 frames. If they straddle or touch the threshold, that measurement cannot establish an endpoint. Review the low and high DAC words and residuals for accepted groups. Preview and review do not write EEPROM. A separate typed confirmation authorizes a permanent change. **Experimental:** two center correction saves passed immediate readback. Both calibration tables matched after each power cycle. Physical rollback remains unverified. See [limits and rollback](docs/qualification.md#persistent-scope-offsets) before considering it.

**Diagnose large offsets** uses the same bare-input confirmation and backup. It checks all twelve sensitive groups using 65,536 samples per frame to reduce variation between readings. For offsets of at least 20 raw codes at 2 mV/div, it estimates a temporary correction from a separate 5 mV/div sweep, then checks the shared ranges on three passes. Expand a group to see the measurements or why it stopped. This diagnostic cannot apply or save a correction. Wait for restoration before reconnecting probes.

**Device → Calibration → Probe zero** is for connected probes, not bare inputs. Disconnect them from the circuit and short each selected tip to its own ground clip. Choose DC coupling, the intended range, probe factor and timebase. Confirm the shorts and use **Zero probes**. **Clear probe zero** leaves the separate two-point fit intact. **Local probe zero profiles** lets you name and reload a set in this browser. Re-zero after changing probes or scope calibration. This does not adjust probe compensation or write EEPROM.

**Setup… → Software voltage calibration** applies an optional two-point correction. Clear probe zero and disable two-point correction before taking the two scope readings. Enter each in volts alongside its independently measured reference, then choose **Add or replace fit**. Use separated, unclipped levels spanning the measurements of interest. **Save locally** stores a named draft in this browser. **Use draft profile → Apply** enables it. **Disable two-point correction → Apply** removes the fit for future captures. Clear probe zero too for nominal conversion. Neither action writes to the scope.

A fit follows the physical input, range, probe factor, coupling, bandwidth limit, hardware zero and ADC mode. Unmatched inputs use nominal volts. Check the profile when changing scopes or probes: the app cannot identify your physical probe. The correction affects displayed samples and trigger level conversion, not raw bytes. Only the two reference points constrain the fit; it cannot repair clipping, timing errors or nonlinear response.

New recordings store the conversion version and any applied profile. Older recordings and raw sweeps retain their historical scale; sessions keep the voltages saved with them. A recorded-reference warning flags different known conversions. Use like-for-like profiles for tolerance tests.

At 32,768 samples on two inputs, the final four slots per input are gaps because the last RAM word can contain a false edge. JSON sessions retain the raw bytes. When zoomed out, the grid groups divisions for readability. The line under the plot shows the displayed grid scale, while the strip above it shows the acquisition timebase.

Applying an input change immediately hides deselected traces and readings, even while Normal waits for a trigger. The remaining traces are labeled **Previous capture** until a new frame arrives. If no channels overlap, the plot stays empty. Stop and choose **Review original** to inspect or save the complete retained frame, including its raw ADC codes. Saving a filtered preview saves only the visible voltage channels. Changing the input list never rewrites history.

### Fast acquisition

In the strip, enable only the inputs you need, then choose the time per division. The list disables timebases that cannot support the enabled inputs. The app shows the requested sample rate per input and the duration of one record. Zoom changes the display only.

| Enabled inputs | Fastest setting | Nominal rate per input | Duration at 16,384 samples |
| --- | --- | --- | --- |
| 1 | 250 ns/div | 1 GS/s | 16.384 µs |
| 2 | 500 ns/div | 500 MS/s | 32.768 µs |
| 3 or 4 | 1 µs/div | 250 MS/s | 65.536 µs |

The 250 and 500 ns/div settings use interleaved ADCs and remain **experimental**. The labels use 250 samples per division. [CH3 loopback and CH4 compensation checks](docs/hardware.md#fast-acquisition-on-v100e005) confirmed the expected sample spacing relative to the internal generator through 10 MHz. They do not establish absolute accuracy or analog bandwidth. Autoset suggestions, generator loopback and sweeps do not automatically select interleaving.

### Generator

Open **5 · Generator** for the full editor or use **Gen** in the strip for the same settings over the scope. Drag, dock or collapse the remote. On narrow screens it opens as a bottom sheet. The preview shows the draft, not a measurement. Check the receiving device's input limits and loading. Actual peaks can exceed the nominal levels.

Focus a numeric field and use the arrow keys or mouse wheel for fine adjustments. Hold Shift while scrolling for ten steps. The browser remembers the draft, never the running state. The output bar shows applied settings, not pending edits.

Set **1 Hz–25 MHz** in whole Hz using Hz, kHz or MHz. Choose **0.1–7 Vpp** and an offset such that `abs(offset) + Vpp/2 ≤ 3.5 V`. These are nominal settings, not guaranteed pin voltages. The [CH3 checks](docs/hardware.md#expanded-generator-range) measured 7.288 Vpp at a 7 Vpp setting and 0.787 Vpp at 25 MHz with a 1 Vpp setting. Check the actual signal under the intended load.

Choose sine, square, triangle, rising or falling ramp, or a 2–64 level staircase. Phase advances the 4,096-point table by 0–359°, not relative to the scope trigger. Square pulse width rounds to whole percent duty (1–99%). Triangle rise sets the fraction of a period spent rising. The app rejects segments shorter than one DAC interval. Near 25 MHz only about eight DAC updates fit in a period, so narrow pulses and sharp transitions can lose detail.

**Continuous** starts only on request. Use the independent output stop control before changing cables. Switching workspaces, stopping acquisition or editing the draft does not stop output. Applying changes briefly mutes output while the generator reloads. To measure it, connect OUT to an enabled input, then use **Run**, **Single** or **Autoset**. Autoset favors the largest signal in divisions, so disable unrelated inputs if necessary.

**Finite burst** requests 1–65,535 whole cycles lasting at most 250 ms. Loopback needs at least eight cycles and 48 ms to arm and capture. The panel shows the valid count for the selected frequency. Use Continuous when no count fits. Stop continuous output and acquisition before sending a burst.

- **Send one burst** replaces the waveform table and drives the output without arming scope inputs or replacing capture history. The app sends output-off afterward but cannot measure shutdown in this mode.
- **Measure output** defaults to **Output only**. To measure a burst, connect generator OUT directly to any one input by BNC, select that channel, confirm the wiring and choose **Send and capture**. That input triggers on a rising edge at the requested DC offset. The app checks the input before and after the burst. This short capture does not verify the full burst length.

The solid trace is the measured return. Toggle **Ideal** for the dashed request or **Measured − ideal** for the voltage difference. Both follow the input's scale and position. Alignment uses the rising midpoint nearest the center, the upward reset of a falling ramp, or the start of the middle staircase level. Unresolved segments can prevent comparison. ΔVpp, Δf and RMS error compare the full record with the request. Phase drift measures the change from the first to the last rising edge, not absolute delay. Sine THD estimates harmonics 2–5 over complete cycles. A dash means insufficient consistent crossings. Sessions retain the request and trace choices. CSV contains only measured inputs.

**Output safety:** **Gen Idle** means this tab is not driving the generator. It does not confirm zero volts at OUT. Stop output before leaving the page. A closed tab, browser crash or lost USB connection can leave the generator running. If interrupted or shutdown fails, disconnect USB power before changing cables. Do not rely on the browser for unattended output. Restoring the 1 kHz sine preset does not send anything.

### Pulse faults and UART loopback

Connect OUT directly to CH3 with no other circuit attached. In **Generator → Arbitrary**, select a source below. **Normalize & use** replaces the draft, not the output. For these checks use **Finite burst**, 1 Vpp, zero offset, zero phase and **Loopback · CH3**. Confirm the wiring and use **Send and capture**. The signal swings below ground. Do not connect this setup to a logic pin.

- **Pulse train · fault injection**: choose 8 slots, pulse 4, 1000 Hz and 64 cycles. Each slot spans 125 µs. Compare Clean against Missing or Extra with **Events → Period outside limits**, CH3 rising through 0 V, 50–150 µs. Find Short using positive pulses under 15 µs. Find Runt with positive polarity, low −0.3 V and high 0 V. The modified slot repeats once per table.
- **UART · 8N1**: use `55 A5 3C`, 48 bit times, 200 Hz and 13 cycles for 9600 baud, or 2400 Hz and 154 cycles for 115200 baud. Set **Analyze → UART** to CH3, that baud rate, 0 V and **After idle ≥10 bits**. Set Last stop bit to Low, normalize again and repeat to inject a framing error on `3C`.

Baud equals table frequency times bit times per table. Each byte takes ten bits. At least two idle bits are required per table; leave ten or more spare bit times for idle synchronization. **First edge** can start on a data transition if the record begins mid-byte. **After idle** skips samples until it sees a high interval at least ten bits long, and waits again after a gap. It can omit traffic on busy lines. This option applies to Analyze, not the live event trigger. See [physical results](docs/hardware.md#pattern-loopback).

### Arbitrary waveforms

Choose **Arbitrary**. Treat the source as **one repeating period**. The frequency field sets repetitions per second, not necessarily the carrier frequency. At 1 kHz a period lasts 1 ms and a tone with 10 cycles per period plays at 10 kHz.

- **Formula:** `sin(2*pi*x) + 0.25*sin(6*pi*x)` uses the period fraction `0 ≤ x < 1`. Use explicit multiplication, `+ - * / ^`, parentheses, `sin`, `cos`, `sqrt`, `abs` or `exp`.
- **CSV or capture:** use one number per line or an exported scope CSV. For a capture, stop acquisition and select a region in Bench first. Without a selection the entire record repeats. Choose the source channel. Omit a duplicate endpoint. Gaps and constant signals cannot form a normalized table.
- **Noise and multitone:** a seed reproduces the same noise period. The [CH3 loopback test](docs/hardware.md#periodic-waveform-spectra) found substantial energy above the table’s nominal Nyquist frequency. Do not treat this as band-limited noise. Enter one `cycles,amplitude,phaseDegrees` row per tone. Amplitudes set relative weights, not individual output voltages.
- **AM, FM and chirp:** use cycles per period for carrier, modulation frequency, FM deviation and sweep endpoints. AM depth is a percentage. A chirp can rise or fall, linearly or logarithmically. Check the join before repeating it.

Normalize the source explicitly. The app linearly resamples to 4,096 points, including the interval back to the start, then maps the resulting low and high to the requested offset ± half the Vpp. This replaces the original DC level and scale. The table can miss short spikes or alias high frequencies. Inspect the preview, set the repetition rate, voltage and offset, then start separately. The app limits the repetition rate so each table entry has at least one DAC interval. A burst overlay fits a circular shift, not an absolute delay or a frequency reading.

**Local waveform presets** stores up to 16 named drafts in this browser. Presets save the resulting table, not a link to a recording or a running output. Loading one clears the loopback input and wiring confirmation.

### Setups

With acquisition stopped and generator output off, choose **File → Setups → Save setup**. The local JSON file contains input and trigger settings, the generator draft (including arbitrary samples), and the sweep draft with switching thresholds and pass limits. Two additions are optional:

- **Analysis from the displayed frame** saves the view, processing, math, gates and decoder settings without the displayed samples. After loading, choose **Apply analysis to displayed frame** in Setups. If no compatible frame is open, open one with the same channels, sample count and interval, then return to Setups. Formulas that depend on a pinned reference need a session instead.
- **Frozen test** includes the [acceptance checks](#automated-passfail-tests) and any reference waveform they use. Review those samples before sharing the file. Loading replaces the frozen test only if included. The test does not run until requested.

Setup-only files remain compatible with format 1 (256 KiB). Files with either addition use format 2 (2.25 MiB).

**Load setup** validates the file before replacing the drafts. It clears the wiring confirmation and disarms comparison stopping. It does not start acquisition or generator output. Check ranges, probe factors, waveform and connections before starting. Use **Save** for the displayed capture or **Save sweep** for measured points.

### Switching measurements and square sweeps

Open **Switching measurements** in the measurement tools. Choose the drive and output channels. Drag a selection to measure just that interval, or clear it for the visible range. The default thresholds suit the [3.3 V PC817 test](docs/hardware.md#pc817-switching-with-a-47-kω-pull-up), not every circuit.

- Set each input’s thresholds in volts or as percentages of its measured swing. Use volts to check a receiver with fixed limits. Relative thresholds can follow a shrinking signal even when the receiver can no longer detect it.
- Select the drive and output edges independently. Delay uses interpolated midpoint crossings; opposite delay reverses both edges. The readout shows medians and the selected pair count. Output rise and fall use the low and high thresholds. A missing crossing leaves a gap, not a zero delay.
- Choose logic polarity separately. Each complete drive state must reach the expected output level (at most VIL or at least VIH) before the next edge. This checks whether the output reached the limit, not how long it held it. Use DC coupling. Check probe settings and clipping before trusting a pass.

**Tools (Ctrl+K) → Switching** opens the same lab directly. Set optional maximum delays, rise and fall times, or a range for high duty. **Logic** checks voltage levels only. **Verdict** also checks your enabled limits. A definite failure takes precedence over missing evidence. A requested delay needs two unambiguous pairs; a transition spanning less than two sample intervals cannot qualify a rise/fall limit. Uncertainty messages describe sample coverage, not calibrated error bounds.

For a sweep, choose **Continuous → Square**, set levels and duty, then **Stepped frequency sweep → Square switching**. Connect Reference to the drive and Response to the circuit output. Set both channels to DC and choose suitable ranges in **Inputs & trigger**. Check the draft and wiring before starting: **Start sweep turns on output**. Use **Stop output** to cancel. Output stops between points. As with sine sweeps, unplug USB power if shutdown is uncertain.

Each point uses 32,768 slots per input at the fastest supported quad-mode rate that covers the requested minimum cycles. Both nominal pulse states need at least four samples. That does not guarantee a resolved edge. Select a plotted point or frequency to inspect simultaneous ADC data. The four summary charts share one frequency axis: scroll or pinch on any of them to zoom all four, then drag to pan. Their vertical scales follow the points in view. With a chart focused, **+** and **−** zoom on the inspected point, Left and Right pan and **0** shows the full sweep. Zoom changes the charts only; the summary and CSV use every point. **Save sweep** preserves the thresholds and raw data; **Open sweep** recalculates results offline. CSV includes thresholds, logic results and timing.

After **Stop output**, wait for the cancellation message. You can save the completed points and reopen them offline. The interrupted point and remaining frequencies stay untested. The [PC817 bench checks](docs/hardware.md#automated-pc817-sweep) covered normal completion and cancellation during active output.

For either waveform, choose **Spacing → List** to reproduce an irregular grid. Enter 2–128 strictly increasing or decreasing whole frequencies in Hz, separated by commas or spaces. Linear or log axis changes the plot, not the list. The preview reports dwell time only. Square sweeps exclude a missing drive period or a mismatch greater than 2% of the requested period plus one sample interval. The summary reports the highest uninterrupted passing point starting at the lowest planned frequency. Unmeasured, incomplete and failed points break the run. This is not an interpolated cutoff.

### Stepped sine sweeps

In the Generator tab, choose Continuous and Sine, set amplitude and offset, and stop acquisition and output. Select linear or logarithmic spacing and enter start and end frequencies in either order. Unlike a repeated chirp, a stepped sweep switches output off between frequencies. Dwell is the wait after each start, not a guarantee of total duration. USB commands, capture and browser scheduling add time.

Use output only for an external instrument. For a response measurement, connect one channel to the signal entering the circuit and another to its output. Set probe factors, coupling and input ranges in **Inputs & trigger** first. Select reference and response channels in the sweep panel. Gain is response relative to reference; phase is wrapped. Review flagged points before exporting CSV. **Stop output** cancels the run. The browser cannot guarantee shutdown after disconnection.

For response measurements, choose 4–32 minimum measured cycles. This sets the capture length independently of settling dwell. Select a frequency in the results table to inspect raw ADC codes, fit coverage, channel settings and warnings. Scroll or pinch on the raw trace to zoom its time axis and drag to pan; **+**, **−**, Left, Right and **0** work while it has focus. **Repeat this point…** requests one capture using the current draft levels and input settings. Each repeat requires confirmation before output starts. A sine sweep retains up to 128 extra captures across all frequencies. Square switching keeps only the latest repeat.

**Save sweep** includes the plan, requested levels, completed points, captured ADC data and repeats. **Open sweep** restores results without changing the draft or sending USB commands. It recalculates measurements from available ADC data. Older summary files have no ADC data. A partial run stays partial.

#### Repeatability at one frequency

Select a frequency marked **+N** to compare the original with its N repeats. Use **Capture** to inspect any trial, including excluded traces. The summary uses raw response, not baseline correction. It excludes flagged measurements, missing ADC evidence, changed excitation and mismatched input settings or timebase. **Trials CSV** exports individual trials, exclusion reasons and per-frequency statistics. The response plots and ordinary CSV still use the original points.

Gain uses the arithmetic mean in dB. Phase uses the circular mean, so +179° and −179° average near 180°, not zero. Population σ describes scatter across at least two included trials, not accuracy. When the phase vectors cancel, the mean direction and circular spread are unavailable.

[CH3 loopback checks](docs/hardware.md#arbitrary-playback-and-stepped-sweeps) cover arbitrary playback, a five-point sweep and cancellation. A [shared-source sweep](docs/hardware.md#shared-source-on-ch3-and-ch4) found frequency-dependent differences between the two paths. Measure a baseline with your wiring before interpreting small gain or phase changes. Start with low amplitude and check the output before connecting a sensitive load.

**Normalize a response.** Measure a direct connection to both inputs and choose **Save sweep**. Measure the circuit or open its saved sweep, then choose **Load baseline** and select the direct sweep. Use the same wiring, loading, channels, ranges, probes and stimulus where possible. **Corrected** subtracts baseline gain in dB and wraps phase differences to −180° through +180° (exclusive). It uses exact frequency matches with fit evidence, matching input settings and timebase. Missing or flagged matches leave gaps. This is a relative comparison, not instrument calibration.

**Raw** shows the original fits. **Remove baseline** forgets the baseline, otherwise it remains in this tab for subsequent compatible sweeps. Input amplitudes, point inspection and saved JSON always stay raw. Corrected CSV includes both raw and corrected gain and phase. Keep both JSON files to reproduce the comparison.

**Frequency cursors.** Drag the nearest A or B line on either chart, Shift-drag A, or select measured frequencies from the lists. Set A in the passband. The −3 dB estimate searches outward on both sides of A until the first crossing or gap. It interpolates gain in dB on the displayed frequency scale. No crossing means the available samples do not bracket a cutoff, not that the circuit has none.

**Zoom the response.** Scroll or pinch on either chart to zoom the frequency axis of both. The gain and phase scales follow the points in view, so a zoomed passband shows its ripple. Once zoomed, drag a cursor line to move it, drag elsewhere to pan, and click or tap to move the nearest cursor. With a chart focused, **+** and **−** zoom, Left and Right pan and **0** shows the full sweep. Zoom changes the charts only; cursors, the cutoff estimate and CSV use every point.

### Acquisition controls

Choose **Timing** above the trace to compare nominal **T** with **E**, the nearest recorded crossing of the trigger level in the selected direction. A negative **Edge − T** means the crossing came earlier. **Go to edge** clears the time selection and moves the cursor to the nearest sample. The readout and exported plot details use an interpolated crossing before display processing. On repetitive or noisy signals the nearest crossing may not be the edge that triggered the hardware. This readout needs an edge-triggered record; it does not infer pulse or video timing.

Click the trigger summary to edit the acquisition settings. **Normal** waits for the selected channel to cross the probe level in the chosen direction. **Auto** uses the same edge but still displays a record when no edge arrives. It does not choose settings. **Autoset…** takes a separate capture and previews changes to the input ranges, timebase and trigger. If a capture was already displayed, its samples, cursors and history stay in place. Cancel leaves the settings unchanged.

The channel selector in the transport bar shows volts per division at the probe tip, including the probe factor. **Inputs & trigger** shows the range at the BNC. If the range would invalidate the requested trigger, the dialog opens for review without interrupting acquisition. On an unprocessed hardware edge trace, drag the right-hand **T** handle vertically or use Up/Down (Shift for a larger step). Release during Run to rearm. This changes the next acquisition, not a recorded trace. For exact levels enter volts or use `500 mV` or `-250 µV`.

If Normal waits longer than one record duration plus a second, **Armed** shows the pending condition, even after a live stream stalls. When the level is outside the previous capture’s voltage range, it shows the relevant extreme. This is a clue, not a live measurement. The app does not change the trigger. Choose Auto to see what the input is doing now.

**Alternate source** switches between two edge conditions on successive acquisitions. Every record still contains all enabled channels. Use a single record to measure phase or delay. Normal waits for the current source, so a missing edge can stall alternation.

**Hardware trigger preview** shows the requested and quantized levels, usable range and programmed comparator band for each arm. Video sync has separate thresholds. These are command values, not measurements of the analog comparator. If the last compatible frame did not span the band, the wait message explains which setting to check.

**Pre-trigger** sets the share of the record before T. **Pulse width** compares high (positive) or low (negative) time. Check the hardware setting in the dialog: V1.00/E005 rounds the requested width to 64 ns ticks. The app rounds the ±5% equality bounds down to whole ticks, so the programmed window can be asymmetric. The tick size is not a minimum detectable pulse width. **Video sync** selects a line or field for PAL/SECAM or NTSC and remains unverified. Leave hardware zero at 128 and pre-trigger at 50% for the original settings.

Open **Measure → Signal quality** to check the selected interval or visible range before display processing. Each input shows missing samples and, when available, the count near either ADC rail and estimated millivolts per code at the probe. A flat trace with only one code cannot establish the step size. Near-rail samples suggest possible clipping; zero hits do not prove accuracy. Plot exports include this information for raw captures.

**Measure → Capture quality** checks the measurement gate and any phase reference. A span below 16 ADC codes limits resolution. A high local noise estimate can also indicate fast waveform changes. Check the recorded calibration state before comparing voltages. Choose an unresolved metric in **Frame statistics** to see why it is missing. Text and CSV reports include quality and unresolved readings.

**Analyze → Noise** shows a histogram, DC and AC statistics, power spectral density (units²/Hz) and amplitude spectral density (units/√Hz). Select a quiet interval to avoid measuring the signal as noise. Diagnostic hints need at least 256 samples. Use at least 0.5 s to distinguish 50 and 60 Hz. A periodic line or sample-rate-related pattern is a candidate, not proof of its source. Change the sample rate and repeat. Export the spectrum as CSV for comparison.

### Events

**Events** searches captured samples. Choose a condition, then use Previous or Next to search history, or run until a software match. Live search uses Auto or untriggered Roll. It can miss events between acquisitions. A sequence must fit within one record; missing data never counts toward a timeout.

**Logic** combines two to four different inputs. AND requires all terms on the same sample, so use **Timed sequence** instead for edges separated by a delay. A levels-only AND matches entry into the combined state. OR matches entry into any term. Per-input software hysteresis holds the previous state between the two limits. High starts at threshold plus margin, low below threshold minus margin. Zero margin uses a single threshold.

**Timed sequence** looks for A → B or A → B → C. Set a delay range for each consecutive pair. Both limits are inclusive, but each edge must occur on a later sample. For example, to find a pulse followed by a retry, choose rising, falling, rising on one input. A → B measures the pulse width and B → C measures the quiet interval. The result selects the entire chain.

**Edge**, **Logic** and **Timed sequence** can also require a high or low level at the final edge. Holdoff sets the minimum time from a completed match to the next eligible start. Zero disables it. Gaps and record boundaries reset the search; holdoff does not delay USB acquisition or change the device trigger.

**Period outside limits** finds early or late cycles. Choose the input, edge direction and voltage threshold, then enter the shortest and longest acceptable periods in µs. A period exactly on either limit is acceptable. The result reports the interpolated time between consecutive crossings. The highlighted samples bracket both crossings, so the selected interval can be slightly longer. Gaps and record boundaries reset the search.

**Cycle-to-cycle jitter** compares the periods between three consecutive crossings in the selected direction. It matches when the absolute difference exceeds the limit, not when it equals the limit. The result includes both measured periods. For a missed pulse, use **Period outside limits** if the next edge arrives, or **Timeout** if the signal stays high or low. None of these checks spans a gap or record boundary.

#### Capture multiple events with context

1. Choose any **Events** condition. Use **Find next** to check it against retained data. **Run until match** still stops on the first match without creating a recording.
2. Expand **Capture multiple events with context**. Choose 1–128 events and 0–128 frames before and after each matching frame. These are whole acquisitions, not samples within a trigger record. The preview assumes the windows never overlap. Reduce the counts if the worst case exceeds 128 MiB raw or 32,768 frames.
3. Choose **Capture events**. The app checks each acquired frame before display throttling. Several matches in one frame count separately. It saves overlapping context once, stops counting at the requested event, then collects the remaining post-event frames. Pre-event history starts when you arm, so early events can have less context.
4. Search the event timeline and choose a match to inspect its samples. Use the history slider to step through adjacent saved frames. Playback skips waits over omitted frames. An omission count describes acquired frames deliberately left out, not time the scope missed between reads.
5. Use **History → Export archive** to share raw samples, acquisition settings, the condition, measurements, event intervals and omitted-frame counts. Importing an `.ohrec` adds a local copy. It never arms the saved condition. **From history** can also load a marked frame as a comparison reference.

Storage starts at the first match. **Stop** before completion leaves the committed portion marked unfinished. No match means no event recording. Check History after an interruption. Browser quotas still apply; saving context can increase acquisition gaps. This is not continuous or unattended monitoring.

#### Transient analysis

**Contact bounce** measures switches and relay contacts. Select the input and wiring (active low means pressing pulls the signal low). Set thresholds between the observed rails. The state changes at or below Low and at or above High. Each extra edge after first contact counts as a reversal. **Ignore below** excludes closed pulses strictly shorter than the chosen width. Start at zero and compare against the original trace before filtering.

- Leave room for the entire transient plus the stable window in one capture. A contact that returns for the last time 3 ms after the first edge and stays there for 5 ms has **3 ms bounce**, confirmed after 8 ms. A reading of zero means no bounce resolved at this sample interval.
- **Failures only** finds confirmed events exceeding any limit: settling time, reversal count or longest temporary return to the original state. **Run until match** checks each acquired frame. It cannot catch activity between frames.
- **Analyze history** checks all transitions in stopped history, the open recording or the imported trace, regardless of the search filter. Inspect an event to see the raw waveform, thresholds, timing markers and residual noise. Scroll or pinch on that plot to zoom its time axis and drag to pan; the line above it then gives the time range on show. **Keep summary** holds one comparison in this tab. The optional debounce estimate adds your margin to the observed worst duration for each direction. It does not bound future bounce.
- **Save events CSV** includes settings, frame and sample indices, available USB timestamps, exclusions and incomplete observations. Statistics exclude unresolved events. The scan stops without a partial report above 32,768 observations. Save the original recording separately.

**Analog settling** measures from a threshold crossing on the same input or a simultaneous reference. Choose a fixed target or average the final **Tail** interval of each step. An estimated tail must fit entirely inside the tolerance band. Percentage tolerance uses the difference between the target and the measured sample immediately before the start. Use a separate reference when a slow edge would give a misleading baseline.

- To use a known plateau, stop capture, select it on the trace and choose **Use selection as target**. Set a voltage tolerance first. The app rejects gaps or samples outside that tolerance around the mean. It copies the mean into the fixed target; later cursor moves do not change it.
- Same-input detection requires a dwell on the new side before rearming. A separate reference uses selected edges to delimit steps. **Stable window** finds the first sustained entry and counts later excursions. **To end of step** requires a final uninterrupted interval. A gap cannot establish a pass.
- The shaded band shows the accepted range. Ringing counts alternations between opposite out-of-band excursions after reaching the target, not full cycles. AC RMS removes the mean. Both noise estimates use the labeled sample interval, excluding its right endpoint. These measurements include instrument noise.

#### SwitchLab

With acquisition and output stopped, open **SwitchLab** from the welcome screen, the File menu or Ctrl+K. Work stays in this tab. Choose A or B and the physical input, then open a group of sessions in filename order or use the entire stopped history in acquisition order. A `.switchlab` run carries its own channel. Use one intended tap per record, with a released baseline and room to confirm both edges. Each slot holds up to 128 records and 8,388,608 samples. Remove a run before replacing it.

1. Set the polarity per run. Low, high, stable time and rail tolerance apply to both. The optional 30 / 70% suggestion uses the selected run’s quiet plateaus. The table previews valid, non-excluded taps. **Clean** means no resolved reversals. Rail time measures the first sustained entry into the voltage band, independently of digital bounce. A dash means no estimate.
2. Check the trace and label the intended action **One tap** or **Exclude**. Confirm a batch only if you know each pending record represents one physical tap. A gap, missing baseline, unconfirmed edge or extra tap prevents scoring even with that label. Inspect clipping and the unresolved count before comparing. Set the specimen and conditions explicitly; a second run from the same switch is not an independent specimen.
3. Choose a policy, matrix scan rate and phase count. Inspect a phase on the waveform or **Test reviewed taps** across both runs. Compare one window, equal windows or scan rates. Select a result to inspect the first failure or unresolved case. The highlighted setting minimizes the slower direction’s P95 latency within your failed-case budget **on the tested taps and phases only**. See [policy and scoring definitions](docs/switchlab.md#replay-rules).
4. **Save reviewed run** writes only accepted labels, their selected-channel voltages and acquisition metadata, and the explicit specimen fields. Check those fields before sharing. **Save results** writes a separate JSON report with settings, trace identifiers, review status, counts and latency summaries, not waveforms. Preserve the source sessions for raw ADC data. No files are uploaded.

**Tune thresholds on A** under Compare tests the current voltage pair and a grid based only on reviewed A taps. Keep the debounce policy fixed. Open a separate run in B to evaluate only A’s winning setting, with the same absolute failed-case budget. Inspect a row to preview its thresholds without moving the reference edges. Save results for exact voltages, references and per-direction scores.

**Shortest windows by policy** tests all five debounce algorithms at the selected thresholds and scan rate. It minimizes the combined press and release settings on A, then tests each winner on B. **Show all tested windows** exposes rejected pairs. Select a row to inspect the first failure or unresolved phase. Compare actual latency rather than treating a lockout as a delay before reporting.

For independently measured onsets, use **Reference edges → Save label template** on each reviewed run, edit the zero-based press and release sample indices, then **Load labels**. These files affect the threshold and window searches only. Changing review labels resets that run to detected edges. Keep the files separately from `.switchlab`. See [holdout rules](docs/switchlab.md#threshold-tuning).

#### Protocol events

Choose a protocol byte to search UART 8N1, SPI MOSI/MISO or I²C data and address bytes. Select the physical inputs and decoder settings. The match selects the decoded interval; an incomplete transaction across a gap does not match.

**Events → Protocol byte or fault** also finds UART breaks (an observed falling edge followed by more than ten low bit times), I²C address NACKs including 10-bit addressing, and write-data NACKs. The controller’s NACK ending a read is not a write failure. Try **Find next** on a recording before using **Run until match**. These are software checks on captured samples, not hardware bus triggers.

### Roll acquisition

Choose **Inputs & trigger → Sweep → Roll**, then **Run**. Roll samples without rearming at 25 kS/s per enabled input. The display and history receive consecutive 4,096-sample blocks (163.84 ms each). **Single** takes one block. The trigger and Autoset are inactive. Stop keeps only complete blocks. The time axis starts at zero in each block.

Keep the tab active. The scope has 655.36 ms of RAM at this rate with four inputs. If the browser risks falling a full buffer behind, acquisition stops instead of joining uncertain data. Disk recording also stops on that error. Timing checks cannot rule out every missed sample.

For a native two-second continuity check, stop browser acquisition, connect the 1 kHz compensation output to CH4 at ×1 and run `cargo run --locked --bin dual -- BUS:DEVICE --roll` with the current USB address. This checks four inputs without turning on the generator.

### History and recording

**History** sets both a time window (default 60 seconds) and a raw RAM budget (default 128 MiB). The oldest record drops out when either limit is reached, evaluated on each arrival. Limits apply to the next run. The browser remembers them when site storage is available. The budget counts raw sample buffers, not browser overhead or the decoded frame on screen. Three and four active inputs use the same four-byte layout. At 16,384 samples on four inputs, 128 MiB holds 2,048 records.

After stopping, drag the history slider, step through records or choose **Play** to replay them using host completion times. **Pin** bookmarks the displayed record, including during Run. Select it from **Pins** to inspect it after stopping. Up to 32 pins survive eviction and new runs in the current tab, outside the rolling budget (at most 2 MiB of raw samples). They disappear on reload. Save a session for a portable copy.

**History → Start recording** writes complete frames to local storage on the current origin. Set a raw disk limit and optionally a **Duration** of 1–86,400 whole seconds. Leave duration blank for no time limit. Stop, the byte limit, a comparison stop or the deadline ends acquisition, whichever comes first. The clock starts after the USB connection check, before acquisition setup, and includes trigger waits. A timed run without a trigger can end with zero frames. A write already in progress finishes before closing. History and `.ohrec` archives preserve elapsed time and the stop reason when available.

To keep a portable copy as you record, choose the file destination in **History**, select an `.ohrec` file, then start recording. The app commits each frame to browser storage before writing it to the file. The file becomes available after a successful stop and close. Allow 8 MiB for the archive header in addition to raw data. The estimate for browser storage does not measure free space at the file destination. If the file write fails, open History and export the committed frames. Browsers without the save picker can still record locally and export afterward.

Elapsed time is not continuous sample coverage. Each write finishes before the next read. In Normal and Auto a slow disk or background tab can increase gaps between acquisitions and delay a timed stop. Timestamps are USB completion times, not precise trigger times. Choose a deeper single record for a longer triggered interval or Roll for sustained low-speed capture.

A write taking over a second shows **Waiting for storage**. Stop does not discard an in-flight write. After recording, the longest write includes the browser transaction and any direct frame write. The longest USB interval measures host completion spacing, not missing samples. A page freeze or navigation interrupts recording; opening another tab alone does not. After a reload, check History for the committed prefix. An interrupted file is not a substitute for that recovery copy.

The status line reports acquisitions per second and median/p95 read latency for the indicated window of up to 100 frames. Throughput includes time spent writing prior frames. Display skips count acquired frames superseded before painting, not missing USB reads. On stop, the final window includes the last completed acquisition. See [recording and interruption checks](docs/hardware.md#browser-recording-checks).

Reopen **History** on the same origin to resume the open recording, load another or delete a recording. In stopped playback, enter a one-based **Frame** number and choose **Go**. **Analyze frame** pauses playback and focuses the analysis selector. Interrupted runs can retain an unfinished prefix of committed frames. Actual storage use includes database overhead; browser quota or eviction can override your limit. Clearing site data removes recordings. **Save** exports the displayed frame, not the entire recording.

New hardware sessions include `acquisition.settings` (applied input ranges, probe factors, clock and trigger), `profile` (estimated voltage conversion), `sequence` and `usbCompletedMs` (host completion time in milliseconds since the Unix epoch). The trigger source in settings is zero-based; displayed channel numbers are one-based. These fields describe the recorded frame, not the next acquisition. Older sessions without this metadata remain readable. Opening a session never applies its settings to USB.

**Export archive** saves a complete or unfinished recording as `.ohrec`, including raw frames, applied settings, host timestamps and trigger flags. **Import archive** validates it and adds a separate recording without applying settings to hardware. Choose **Replay imported** at the top of the list to inspect that copy. Reopening History restores capture-time order. Archives are limited to 128 MiB of raw samples, 32,768 frames and 8 MiB of metadata.

### Automated pass/fail tests

1. Open a capture. In **Measure → Check history against limits · Automated tests**, choose the input and time range, then set a metric minimum, maximum or both. You can also enable the forbidden mask above, or use **Include Compare check** with a recorded reference in Compare. Each check can run alone.
2. Choose **Freeze test**. Review the saved gate, limits and channels. The comparison uses its own pair of inputs, alignment, shift and envelope or flat tolerance within that gate. **Save test** and **Load test** transfer it as local JSON. The source acquisition settings are for review only.
   - To check additional metrics or inputs, change the input, metric and limits, then choose **Add current limits**. Up to 16 extra checks share the frozen time range. Editing the controls alone leaves the test unchanged.
   - Adding or removing a check clears prior results. Freezing again replaces all checks.
3. **Test history** checks the retained frames or an open recording. **Run live test** uses the current acquisition setup and writes every raw frame to browser History before testing it, even if the screen skips that frame. Stop manually or set frame and time limits. The first limit wins, including time spent waiting for a trigger. The maximum is 32,768 frames or 128 MiB of raw data, whichever comes first. The test does not control generator output.
4. Choose **First failure** to open the corresponding frame or **Save test CSV** for the full result log. A violation takes precedence over missing evidence. Without a violation, a gap in required data or an unresolved measurement gives an incomplete result. A pass covers the checked samples only, never the intervals between captures.
5. Compare the live verdicts with a fresh replay of the completed test recording. **Save live verdicts** keeps evidence for later. To check offline, open the matching recording, choose **Use recorded test**, then **Load live verdicts** and **Compare live vs replay**. Agreement means the two evaluations agree, not that the circuit passed.
6. To recover after interruption, replay the **Automated test** entry in History, choose **Use recorded test**, then **Test history**. This reconstructs the log from the committed raw frames. Loading a definition or opening a recording never starts acquisition.

### Pinned measurements

1. Select the first burst on the waveform. Open **Measure → Pinned measurements · Cycle evidence**, choose the input above the readings and select **Period → Pin range**. Without a selection, the current measurement range is used.
2. Select another burst, choose **RMS** and pin it. Up to eight measurements keep their own input and sample range. Zoom, cursor changes and display filters do not move them. **Save → Session** keeps the gates and the captured inputs. A gate on an absent input cannot produce a reading.
3. Choose a pinned row to reselect that range. Period, high width, low width and positive duty average resolved rising-to-rising cycles in this frame. Frequency is the reciprocal of the mean period. Individual cycle rows use that cycle’s period. Sort cycles by value or isolate unresolved intervals. Select an interval to locate it on the waveform. The histogram excludes unresolved intervals and is separate from **Frame statistics**.
4. **Export gates CSV** includes all gates and their evidence, regardless of sorting or pagination. Sample ranges include the first sample and exclude the end. Timing uses interpolated crossings, so durations can differ from the integer range length. A gap between rising edges marks one unresolved interval, not a count of lost cycles.

Raw inputs use the captured voltages. A display gate follows the displayed channel after processing, without the vertical screen offset. A math gate follows the named slot, not a frozen copy of its formula. If the slot is absent the reading is unavailable. RMS, mean, standard deviation, minimum, maximum and peak-to-peak use finite samples in the trace’s own units. Check coverage before comparing readings.

Use **Farthest from cycle mean** to investigate unusual cycles. For minimum or maximum, jump directly to the sample. **Displayed-frame statistics** tracks up to 128 displayed frames per gate, not every acquired frame. Reset applies only to the selected gate.

### Shared decoder timeline

In **Analyze**, choose a protocol and set up decoder A. **+ Decoder B** copies A. Select a different protocol or change inputs, rate or threshold for B. The highlighted slot is the one you’re editing. **Show** filters the results without changing the editor.

- Decoders use the whole record, including events outside the zoom. Rows follow sample order, with A first for simultaneous starts. **Previous** and **Next** step through matches; **Earlier** and **Later** page through long lists.
- Combine **Find events** with I²C address (decimal or `0x` hex), transfer direction and response. For example, choose **Write data NACK** to exclude a controller ending a read. These fields match I²C byte rows, not free text. **Clear filters** restores both streams.
- Select an event to mark its waveform interval. In the other direction, select a waveform interval and choose **Find selection**. For UART, I²C and SPI bytes, choose a sample time to inspect a bit, then **Back to event** to return without changing the selected sample.
- CSV covers matching events across all pages. When a range is selected, it includes only overlapping events, preserving original record times and marking cut boundaries. With two decoders it also includes the slot and protocol. A record boundary or missing samples cannot complete a transaction.

### Classic CAN traffic

Choose **Analyze → Classic CAN**, select the input, threshold and dominant polarity. Use **Detect bit rate** to try 10, 20, 50, 100, 125, 250, 500, 800 and 1000 kbit/s. A unique candidate needs a complete CRC-valid frame and at least eight samples per bit. A missing ACK does not invalidate rate evidence. If detection fails, check the trace or enter a rate manually.

Open **CAN traffic** to group valid data frames by decoder, ID and format. The latest payload highlights changes from the previous observation. A dash marks a removed byte. Set **Max interval (µs)** to flag late returns and select their timestamps to inspect them. Faults and sample gaps break comparisons. Silence after the last frame cannot prove a message was lost.

Filter by hexadecimal ID, identifier width, hexadecimal data byte, zero-based byte index or fault. Select a frame to inspect the sampled bits and jump to a decision on the waveform. Use **Events → Protocol byte or fault → Classic CAN** for software matches in captured history or during acquisition. Enter the bit rate there separately. This does not provide a hardware bus trigger or cover time between records.

### Workstation controls

Switch between Bench, Timeline, Compare, Analyze and Generator with `1`–`5`. Compare overlays lanes and plots the first two inputs against each other. Analyze uses visible samples for spectrum analysis or software decoding. Configure thresholds and signal assignments, then select a decoded event to measure its interval. Check sample density before interpreting results.

**Analyze** offers Hann, Hamming, Blackman and rectangular FFT windows. Waterfall moves through one visible record, with frequency increasing upward. Blank slices contain missing samples. Decode UART, I²C, SPI, PWM, Manchester, standard-speed 1-Wire, LIN or Classic CAN. Use at least eight samples per bit for Manchester, LIN and CAN. 1-Wire needs a reset and at least 1 MS/s. CAN uses one thresholded input, not CAN FD. Filter events by text or time and export matching rows as CSV. Selecting a waveform interval highlights overlapping events.
 
The app bar holds Run, Single, Autoset, the five views, **File**, **Tools** and **Device**. The strip below it holds the settings for the next acquisition and is marked **Next run** when the displayed capture used different ones. The plot toolbar holds the drag mode, the selection readout, zoom and **More** for exact times, tracking, snapping, voltage cursors, quick math, references and trigger timing. The side panel shows **Readings** or one tool at a time: **Measure**, **Events**, **Math**, **Display** or **Notes**. It never changes the height of the plot. **Side panel** hides it. Press `G` to focus the waveform, or use the skip link that Tab reaches first.

On a touch tablet the page never scrolls. The inputs take the first row of the strip; the timebase, trigger and **Setup** take the second. In portrait the side panel sits under the plot and scrolls on its own; **Side panel** or **Close** gives the plot the full height. Drag the edge of the side panel to resize it in landscape.

Phones are the lowest priority and need their own design. Until then, portrait scrolls the strip and the plot toolbar sideways, puts the side panel after the plot and keeps Run, Single and Autoset at the bottom of the screen. Landscape keeps one compact row for each bar.

Open **Tools** or press `Ctrl+K` (`⌘K` on Mac). Search by command or task, such as `CAN`, `jitter`, `horizontal` or `bounce`. Enter runs the highlighted result. Use ↑ and ↓ to choose another. With a record open, `cursor` takes you to exact time entry; `horizontal` opens **More** and focuses the voltage cursor input. Opening Timeline from Tools focuses the overview for arrow-key navigation. Escape from a side panel button closes the panel; in editing fields it stays with the editor.

Workbench panels:

- **Measurements** uses original input voltages. Amplitude estimates the difference between low and high levels, unlike peak-to-peak voltage, which includes excursions. Positive duty averages the high fraction of complete cycles. Overshoot and undershoot require a settled level. A passing mask says nothing about gaps between samples.
- **Period jitter** is the population standard deviation of complete periods in the selected interval. **Cycle-to-cycle jitter** is the largest absolute difference between adjacent periods. Neither separates instrument noise from source jitter. A missing sample breaks adjacency.
- A dash means the lab could not resolve that reading. Hover over the measurement name or focus it for the reason. Select it to see the explanation in **Frame statistics**. For example, a gate can contain a complete low pulse but no complete rise–fall–rise cycle. Widen the gate to measure frequency. Waiting for more frames cannot complete a cycle across records.
- Select a measurement name to open **Frame statistics**. Switching metrics keeps up to 128 displayed frames for the same setup, inputs and gate. The median, P05 and P95 describe resolved frame estimates, not confidence bounds. Phase uses a circular mean and deviation instead. The lab does not see every USB read.
- Filter **Frame evidence** by extremes, IQR outliers, unresolved observations or all frames. Stop acquisition and select a timestamped finding to return to its source while it remains in history. The text report and CSV include the selected metric’s summary. The CSV includes all observations regardless of the evidence filter.
- **Check history against limits** applies the active time gate to each retained frame or the entire open recording. Choose inclusive metric limits, a forbidden rectangular mask, or both. Unresolved readings and insufficient coverage cannot pass. Save the per-frame verdicts and measurement settings as CSV. Reports stop at 32,768 frames rather than issuing a partial verdict.
- **Scan trend** in that same panel measures every retained frame without requiring a limit. The horizontal axis is retained frame number, not elapsed time. Inspect the minimum, maximum, IQR outliers or an individual frame using the plot or slider. Unresolved estimates appear below the plot. A scan does not reconstruct missing acquisitions. Wrapped phase skips linear outlier screening.
- In **Analyze**, select a waveform interval to gate the FFT. Otherwise the FFT uses the visible time range. Place two frequency markers and step by bin with the arrow keys. The harmonics table and CSV report the actual analysis interval, bin spacing and resolution.
- Scroll or pinch on the FFT plot to zoom the frequency axis, down to eight bins, and drag to pan once zoomed. **+** and **−** centre on the active marker, or on the peak while that marker is unset; **Full span** returns to 0 Hz through Nyquist. A marker stepped or typed outside the view brings the view with it. Zoom stays across new frames with the same bin grid and resets when the gate, sample rate or record length changes. It changes the plot only; readings and exports use every bin.
- The waterfall, the noise histogram and the noise density plot zoom the same way: scroll or pinch, then drag to pan. The waterfall zooms its frequency axis, which runs upward, and its status line shows the range in view. The histogram zooms its amplitude axis and rescales the count axis to the bins in view, so a tail becomes readable. The density plot zooms frequency; **PSD span** still jumps to the full band or 0–500 Hz and reads **Custom** after a manual zoom. With any of these plots focused, **+** and **−** zoom, the arrow keys along its axis pan and **0** shows everything.
- Place the markers on different FFT bins to measure band power and RMS. Both endpoint bins count; DC does not. Window power correction accounts for taper and padding, not leakage outside the selected band. Power is in squared signal units, not watts. The peak-lobe ratio includes distortion and leakage outside the lobe and is not SNR.
- **Noise and spectral density** uses the whole AC band when both markers are clear. Set one marker for a single AC bin or two to restrict the band. The retained bandwidth sums bin widths, counting Nyquist as half a bin. The density is RMS divided by the square root of the retained bandwidth. ENBW is the equivalent noise bandwidth of the FFT window. Excluding the peak and harmonic lobes also removes noise in those bins. Other tones, leakage and distortion can remain. This is not an instrument noise-floor calibration.
- **Export spectrum CSV** saves all FFT bins, including those outside the markers, with peak amplitude, power and amplitude spectral densities, window, bandwidth and sample coverage.
- **Save → Copy plot** and **Plot PNG** include the displayed waveform, scales, processing and cursor readings without the app controls. Choose the light style for printing. If the browser denies clipboard access, save the PNG instead.
- **Save → Session** retains both decoders, signal assignments by trace label, thresholds, protocol options and event filters. Open the JSON session to recompute the rows; saving from Analyze also reopens that pane. Missing inputs stay marked as missing. Older sessions with one decoder or none still open. Accumulated multi-frame processing cannot be reconstructed from one frame.
- In **Analyze**, select a decoded UART, I²C or SPI byte to inspect sample times, signal levels, thresholds and samples per bit. I²C includes address, direction, data and the ninth ACK/NACK edge. Select an individual decision to locate it on the waveform. Changing a threshold reinterprets the samples without changing them.
- See [real bus decoder verification](docs/protocol-validation.md) for tested rates, hardware sources and limits. UART can display a final byte if the stop-bit center was recorded, even when the capture ends before the nominal end of the bit.
- **SPI setup and clock evidence** explains the signal roles, mode and chip-select trigger. The estimate uses a unique majority of at least two visible sampling-edge intervals within one sample of each other. It discards pauses outside that group and never measures across missing samples or inactive CS. Sparse sampling can hide transitions. This estimate does not change settings or identify the protocol.
- **Range CSV** keeps matching events overlapping [A, B), including events outside the zoomed view. Timestamps are from the start of the record. `partial_start` and `partial_end` flag events that extend past the selection. A transaction spanning two adjacent ranges appears in both with different flags. A sample at B belongs only to the next range. Clear the selection for **All rows CSV** with the same search filter.
- Use display processing for averaging, envelopes, persistence, filtering, deskew, gain, inversion or transducer scaling. Deskew interpolates between samples. These settings never change the hardware. Averaging and envelopes require consecutive triggered frames.
- **Display filter** offers first-order low-pass and high-pass or second-order band-pass and notch. Enter a cutoff or two increasing −3 dB edges below half the sample rate. The notch center need not be halfway between the edges. Invalid settings bypass filtering. Filters run forward, can shift phase, and restart at gaps and capture boundaries. Use a display gate to measure the result or a raw gate for the original voltage.
- **Reference** holds the original voltages. Expressions use physical channel names, such as `CH3 - REF3`, and run over the whole record. `delay(CH3, 20ns)` uses linear interpolation. Missing data and division by zero leave gaps.
- **Math** in the side panel accepts component notation such as `CH1 / 4R7` and compound units like `CH1 / 0.1[V/A]`. Save named formulas locally. Loading a preset previews its result. [Apply up to three formulas together](#math-and-power-measurements).
- `rms(CH3, 100us)` measures a trailing RMS window, rounded up to whole samples. It leaves gaps until the window is full and gap-free. `CH3 - delay(CH4, -2us)` advances CH4 by 2 µs before subtraction. This changes the derived trace, not the captured timing.
- Drag the left edge of the side panel, or focus it and use Left/Right. Double-click or press Home to reset. This browser remembers the width and whether the panel is hidden.
- In **Compare → XY plot**, choose each axis independently, including math. For a diode fed through a 1 kΩ resistor, measure the drive on CH3 and the diode voltage on CH4. Set the expression to `(CH3 - CH4) / 1000Ω`, X to CH4 and Y to M for current in amperes. Sessions remember both axes.
- **Open as reference** loads an independent JSON session or CSV while acquisition continues. Compare keeps this file across runs until **Remove reference**. Choose channels separately. The left plot keeps the current view; the right shows raw input volts against a dashed reference, just the reference, or signal minus reference. Drag on either plot to select, click for a shared cursor, Shift-drag to pan and use the wheel or a two-finger pinch to zoom.
- **From history** reads one committed frame by number or failure marker, even during Run. To share the comparison, choose **Save**, check **Include the comparison reference and settings**, then choose **Session**. This includes the reference frame’s samples, setup and notes, not the whole recording. Reopening restores alignment, tolerance and frame counts with automatic stopping disarmed. The checkbox defaults to off.
- **Align** by record start, nominal trigger or the rising/falling midpoint nearest T (center without T). A positive shift moves the reference later. Edge alignment can hide delay. Linear interpolation samples the reference at measured times without extrapolating or bridging gaps. Cursor values are instantaneous; mask, RMS and peak error cover all paired samples in the record, independent of zoom. Partial coverage is not a pass.
- **Edit envelope** starts with a band around the recorded waveform using the current ± tolerance. Choose **Insert** to split an interval. Set separate margins above and below the trace at 2–64 increasing reference times. For example, widen the upper margin near a rising edge, then narrow it again for the plateau. Margins interpolate linearly and stay constant outside the first and last points. They move with the aligned reference. Missing samples still count as missing coverage.
- **Apply envelope** replaces the flat tolerance in Compare and in newly frozen tests that include Compare. **Use flat tolerance** removes those edits. Both disarm automatic stopping. Include the comparison when saving a session to keep the envelope.
- Choose **Stop after** 1–32 failing frames and 0–32 additional frames of context, then check the box. Red marks show errors above tolerance. Each acquired frame counts at most once, even if the display skips it. After the quota, additional frames count only as context. Changing comparison settings, switching to XY or leaving Compare disarms the check. It cannot catch events between captures and does not stop generator output.
- After stopping, choose **Failures** in history to select each marked frame’s first excursion. The current run retains up to 32 marked frames separately from rolling history. For longer experiments, start disk recording with the check armed. Recordings and `.ohrec` archives preserve the frame and sample indexes, not the external reference. Save the reference separately. Stopping manually or reaching the disk limit can shorten the context.
- In **Notes**, name a selection to pin its boundaries to this frame. Make another selection to compare ranges. A cursor note marks one sample. Range results use the displayed traces and count missing samples separately. Changing a formula or display processing recalculates those results. Export the results before changing settings to keep a snapshot. Save a JSON session to preserve notes, the reference, applied formulas and display settings. Accumulated trails are not part of the session.

**Save** exports the screen plot as PNG or original probe voltages as SVG, CSV or a NumPy array. A selection limits the latter three exports. NumPy rows contain time in ns from record start followed by the listed channel voltages, in little-endian float64. Missing samples are NaN.

Tap or click to place the time cursor. Drag its line or use the arrow keys to move it. Drag elsewhere on the waveform to measure a region, then drag either purple handle to adjust it. The selection includes its first sample and excludes the end boundary. Peak-to-peak, RMS and mean stay pinned to that region across zoom and pan. **Clear** or Escape returns to visible-range measurements. Scroll or use the zoom buttons to zoom. On a touchscreen, pinch with two fingers to zoom the time axis and move both fingers to pan; a second finger cancels a selection the first had started. The Compare reference plot, the SwitchLab trace and the FFT, waterfall, noise and XY plots take the same gesture. The XY plot zooms both axes by the same factor; drag to pan it, and with it focused **+** and **−** zoom on the time cursor's sample, the arrow keys pan and **0** shows the full range. Changing an XY source returns to the full range. The sweep, switching summary and transient charts have fixed axes and do not zoom; a pinch on them does nothing instead of zooming the page. Choose **Pan** for one-finger panning, or hold Shift while dragging.

**Set time** accepts ns, µs, ms or s from the record start. Leave B empty to place one cursor. The cursor and A must land on samples; B may be the exclusive record end. **Track** adds a horizontal crosshair for the selected trace. The math trace supports tracking, snapping and Y cursors in its own units. For voltage cursors, enter values such as `500 mV`.

Choose **Move Y** and select a trace or **All traces**. Drag anywhere on the plot or focus it and use Up/Down (Shift for a larger step). Moving a trace label still adjusts only that trace. Display movement does not change captured values or trigger settings.

Drag the channel labels at the left of the plot to move traces independently. Double-click a label to reset it, or use **Reset Y** for all traces. Display shifts never affect measured values. The math menu applies `+`, `−`, `×` or `÷` to any pair of aligned inputs. Division by zero leaves a gap.

Drag A or B to resize a selection. **Lock Δt** slides both together. The table shows readings at A and B, their difference and average slope per millisecond. At the end of the record, B has no sample and reads `—`. The reciprocal interval is distinct from frequency, which uses complete rising-edge cycles at the local midpoint. Duty uses those same cycles. Both are estimates for periodic signals. On raw scope inputs, signals at or below ¼ division peak-to-peak have no frequency or duty reading.

Choose **ΔV CH1** through **ΔV CH4** to add horizontal voltage cursors alongside the time cursors. Drag the Y1 and Y2 tabs on the right, or type exact levels in volts. ΔV is their absolute separation at the probe. **Lock ΔV** moves both together. **Use min/max** resets them to the selection or visible interval and unlocks them; a flat or empty interval starts at ±1 division. They stay at fixed voltage levels during acquisition and follow the channel when you reposition it. **ΔV off** removes them. JSON sessions preserve both levels and the lock.

### Layouts

Open **File → Layouts** or press **Ctrl+K** and search for it. **Start from** loads a draft. Analog opens the measurement lab, Digital opens PWM analysis, and Power expands the shunt panel. These presets retain the current channel labels and colors. **Default** restores the original colors and all readings.

- Name inputs and choose bright trace colors. The legend keeps each physical CH number next to its label. Formulas, exported samples and trigger settings still use CH numbers.
- Choose favorite readings. A, B, their difference and slope appear only with a selection. The full measurement lab stays available.
- Select a view and a side panel tool. Drag the panel edge before saving, or enter its width in pixels. Leave it blank for automatic sizing. Screen size limits the actual width.
- Enter a name and choose **Save copy** to keep up to 32 layouts in this browser. Select a saved layout to update or delete it. **Apply layout** changes the display without changing acquisition settings, starting a run, replacing formulas or enabling output. Reapply saved layouts explicitly after a reload. Use **Setups** for hardware settings and **Session** for a capture.

### Math and power measurements

In **Tools → Math**, choose **M**, **M2** or **M3**. Type an expression and press **Ctrl+Enter** to apply it to that trace. Switching tabs keeps unfinished drafts. The quick math menu changes only M. Enter a fixed **Units/div** or use **Fit Y** to start automatic scaling again. Automatic scaling expands for larger peaks but does not shrink between frames. Each applied trace has its own vertical offset and can drive Y cursors, XY or spectrum analysis.

For a ground-referenced load with a series resistor on the supply side, measure the supply on CH3 and the load on CH4. Connect both probe grounds to the same circuit ground, **never across the resistor**. Use only a circuit safe for grounded probes. In the power panel, choose CH3 as shunt high, CH4 as shunt low and CH4 as load voltage. Enter the measured resistance in ohms.

- Current is `(CH3 − CH4) / R`. Positive power means the load absorbs energy. These calculations use the original input voltages, not display gain, offsets or filters. Subtracting nearly equal voltages magnifies channel errors.
- Select an interval for gate statistics or clear the selection to use the visible samples. Trapezoidal integration counts only consecutive finite pairs within the gate. N consecutive samples cover N−1 intervals. Check coverage before comparing energies.
- Plot current (A), instantaneous power (W) and energy (J) to replace the three applied formulas. The plotted integral starts at zero at the beginning of each continuous record segment, not at cursor A. The panel computes energy for the gate separately.
- To trend a periodic input, select **Frequency** or **Positive duty** in the measurement lab. Frequency is the reciprocal of the mean complete period. Duty is the mean high fraction per complete cycle. Neither estimate joins cycles across a gap.

### Native comparison and checks

In `web/`, use `pnpm check`, `pnpm test` and `pnpm build`. From the repository root, `cargo run --locked --bin usb-latency -- BUS:DEVICE` times 20 identity reads, and `cargo run --locked --bin dual -- BUS:DEVICE` measures 100 acquisitions at the default CH3 + CH4 settings. Stop the browser first. A display skip means a newer record arrived before paint, not a count of missed edges.

The original fixed-profile trial measured 46.12 frames/s natively (median 21.62 ms, p95 22.02 ms) and 44.7 frames/s in headed Chromium (median 22.3 ms, p95 22.9 ms). Both showed 2.195 Vpp on CH4 and 0.017 Vpp on idle CH3. These figures are not a benchmark of every profile or the current UI.

## Generator loopback

Use only a 6204BD with PCB V1.00 and FPGA E005. Connect the generator by BNC to CH1 by default or CH3 for `--ch4-cal`. Disconnect unrelated circuits. Check the current address with the probe. Create `captures/` and choose a new output file.

```sh
cargo run --locked --bin loopback -- BUS:DEVICE --enable-sine captures/ch1.csv
```

The test requests a 1 kHz sine at nominal 1 Vpp with zero offset. It measures the selected inputs before, during and after output. It sends output-off before saving the active frame. If interrupted or shutdown fails, disconnect USB power before changing cables. The loopback cannot independently calibrate the generator or the scope.

For a simultaneous capture, connect a ×1 probe to the 1 kHz, 2 Vpp compensation output. Add the option matching your connections before the output filename:

| Option | Generator (200 mV/div) | Compensation and rising-edge trigger (500 mV/div) |
| --- | --- | --- |
| `--ch2-cal` | CH1 | CH2 |
| `--ch4-cal` | CH3 | CH4 |

The CSV contains ADC codes and volts for both channels on the same time axis.

## Development

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked
```

The checks need no hardware or vendor files. See [hardware observations and next steps](docs/hardware.md) before testing commands on a scope.

## Optional local references

From the repository root, run `bash scripts/fetch-references.sh` with Git, curl, sha256sum, unzip and 7z installed. The script downloads the Hantek packages and a pinned Rust driver checkout into `references/`. It checks archive hashes before extraction and leaves existing extracted files intact. It does not run vendor software.

See the [reference index](docs/references.md) for sources and SDK entry points. Keep vendor files in `references/` and private recordings in `captures/`. Git ignores both directories.
