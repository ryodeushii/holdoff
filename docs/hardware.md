# Hantek 6204BD hardware notes

## First Linux observation

Unplugging the 6204BD removed only the high-speed `04b4:8613` Cypress FX2 device. One reconnection produced two enumerations with that ID, about three seconds apart. Neither showed `04b5:6cde`. The FX2 descriptor had no manufacturer, product or serial string.

After manually binding the Windows driver in a VM, the capture showed `EA`, `B3`, `B2` and `A2` requests. None completed successfully. The `A2` reads targeted `0x1580` and `0x15e0`. This does not establish that the EEPROM is blank or damaged. See [EEPROM diagnostics](eeprom.md).

Configuration 1, interface 0 exposed these alternate settings:

| Alternate | Bulk endpoints | Interrupt endpoints | Isochronous endpoints |
| --- | --- | --- | --- |
| 0 | None | None | None |
| 1 | `01 81 02 04 86 88` | None | None |
| 2 | `04 88` | `01 81 02 86` | None |
| 3 | `04 88` | `01 81` | `02 86` |

Addresses are hexadecimal. Alternate 1 reports 512-byte maximum packets. These descriptors show available settings, not the current setting or the command protocol.

## Why the driver cannot assume compatibility

The standalone Hantek driver and both bundled Windows driver variants match `04b5:6cde` only. The [6254BC protocol notes](https://github.com/DKrepsky/hantek6xx4-lib/blob/bc11c4902b81b7f04facdbda8eeb0443237ee4c8/docs/protocol.md#21-device) describe two enumerations with that same ID. Neither source establishes a firmware upload procedure for this 6204BD.

## Validation order

1. Confirm which USB device disappears when the scope is unplugged.
2. Check the ID after reconnecting directly to a known working USB port with a data cable.
3. If the generic ID persists, compare startup on a working Windows installation before sending any vendor requests.
4. If the driver ID appears, compare interface descriptors and read-only identification with the reference driver.
5. Verify a single-channel capture against a known low-voltage signal before testing other channels or triggers.
6. Check voltage scaling and timing independently. Keep generator testing separate from acquisition.

Do not write calibration data during diagnosis or touch FPGA flash. The [offset-only self-calibration](qualification.md#persistent-scope-offsets) is a separate, experimental operation. Do not grant broad USB access to generic Cypress devices.

## Boot header diagnosis

This unit has a DSO6000BCD V1.00 PCB, Cypress CY7C68013A controller (U16), Microchip 24LC64 (U807) and FPGA revision E005. Two independent 8192-byte reads agreed. The first eight bytes were `20 22 06 06 6c 00 00 00`. The first four also occurred at the driver version field, `0x15f0`.

The FX2 boot ROM needs a `C2` signature to load the firmware records. The remaining records decoded into ten RAM blocks and a CPU reset release. The USB descriptor in the firmware identifies `04b5:6cde`. Loading the reconstructed image into RAM restored that identity. The reconstruction is not a pristine factory dump.

In this image, the driver-version request handler at RAM offset `0x03bd` stores the fixed version bytes before returning data. It uses the request's address, not a fixed version field. The vendor SDK's `dsoGetDriverVersion` selects `0x15f0`. Avoid version queries during diagnosis. Even a USB IN transaction can have persistent side effects.

A plausible explanation is cross-model software. OpenHantek6022 uses the same request for [starting acquisition](https://github.com/OpenHantek/OpenHantek6022/blob/28faaa8b11ed93fac6998c3363bed6ecad0325b5/openhantek/src/hantekprotocol/controlcode.h#L53). Its [sampling command](https://github.com/OpenHantek/OpenHantek6022/blob/28faaa8b11ed93fac6998c3363bed6ecad0325b5/openhantek/src/hantekprotocol/controlStructs.cpp#L41) uses the [default address](https://github.com/OpenHantek/OpenHantek6022/blob/28faaa8b11ed93fac6998c3363bed6ecad0325b5/openhantek/src/hantekprotocol/controlcommand.h#L20). The resulting overwrite would match the observed damage. No historical capture identifies the sender. This does not imply that an unmodified installation targets this model.

## Permanent repair verified on one V1.00 unit

The [repair procedure](eeprom.md#permanent-header-repair) restored `c2 b5 04 de` at offsets 0–3. Two full readbacks matched the expected image, including all 8188 unchanged bytes. After USB power was disconnected for approximately six seconds, both enumerations used `04b5:6cde`. The second exposed bulk endpoints `02` and `86`. Without a RAM upload, the Rust driver captured 4080 CH1 samples at 800 ns intervals. This was an untriggered acquisition, not an amplitude test.

## RAM-booted hardware checks

Both channel pairs captured 4096 samples per channel at 800 ns/sample. With rising-edge triggering on the compensation input, the generator burst appeared only on its connected channel. Output-off returned the sine input to 17 mVpp. These tests do not establish absolute calibration or simultaneous four-channel operation.

| Pair | Nominal 1 kHz, 1 Vpp sine (fit) | Nominal 1 kHz, 2 Vpp compensation (median plateaus) |
| --- | --- | --- |
| CH1 / CH2 | 1000.3 Hz, 1.029 Vpp | 1000 Hz, 2.133 Vpp, 50% duty |
| CH3 / CH4 | 1000.3 Hz, 1.021 Vpp | 1000 Hz, 2.112 Vpp, 50% duty |

## Interleaving across signal levels

The [qualification report](qualification.md) includes 18 additional CH3 captures on V1.00/E005. Each has 16,384 samples, ×1 DC at 0.2 V/div. With the existing approximately 1 kHz input, we used Single, Normal rising at −0.3, 0 and +0.3 V, three repeats at 1 GS/s and three at 500 MS/s per level. At 500 MS/s, the odd-minus-even mean changed sign between the negative and positive trigger settings. A single fixed offset would worsen at least one of these ranges.

The local sessions and manifest are under `captures/ch3-interleave/` (excluded from Git). This check measures differences between sample positions. It does not establish absolute trigger voltage, aperture skew or generator output accuracy.

## Live channel changes while armed

In headed Chromium on V1.00/E005, a CH3 signal near 1 kHz measured −0.521 to +0.514 V at 0.2 V/div. With 4,096 samples per input at 200 µs/div, changing from two-input Auto to CH3 Normal rising at 0.7 V left the scope armed. Four successive CH4 enable/disable changes alternated the measurement columns between CH3+CH4 and CH3 alone. The final Stop reported zero new frames and released the scope. No generator commands were issued. This checks display and re-arm behavior, not trigger accuracy.

In the production build, Normal and Single at 0.7 V both identified 0.5062 V as the previous CH3 maximum. Stop released the device with no new samples. The previous trace remained labeled as an untriggered Auto capture.

## Alternating source attribution

With a roughly 1 kHz sine on CH3 (0.2 V/div) and the separate compensation square wave on CH4 (0.5 V/div), Normal alternated CH3 rising at 0 V and CH4 falling at 1 V. Two 128-frame recordings started on opposite channels. Each frame held both inputs at 4,096 samples each, 800 ns/sample, T at index 2,048. Both archives retained the expected source, polarity, level, trigger flag and consecutive sequence numbers on every frame.

For each trace, find the sample just after the requested crossing nearest T. All 128 armed CH3 crossings were 1–7 samples before T and all 128 armed CH4 crossings were 4–8 samples before T. Only 16 of 256 corresponding crossings on the unarmed trace were within ±32 samples. This distinguishes real edge selection from alternating labels on the same trigger. The sources were not independently calibrated. Local archives: `captures/alternate-ch3-first.ohrec` and `captures/alternate-ch4-first.ohrec`.

Raising the alternate CH3 threshold to 0.7 V after arming CH4 first gave one CH4 frame. The pending CH3 wait reported the previous CH3 maximum of 0.5227 V. The 3 s recording timed out without a second frame. The displayed trigger remained CH4. Alternation is sequential, not a simultaneous OR trigger.

## Four-input native recording

In headed Chromium, all four inputs sampled at 1.25 MS/s each, 16,384 points/input (64 KiB total per record). CH3 supplied a rising trigger at 0 V. CH4 was connected to compensation; CH1 and CH2 had no test stimulus. The browser's native picker selected a new `.ohrec` destination. With a 90 s limit and 128 MiB raw budget, the byte limit stopped the run after 73.6573 s with 2,048 frames. The 142,606,348-byte file includes 8 MiB of reserved metadata and a 12-byte prefix. Its parsed metadata and all 134,217,728 ADC bytes matched a separate History export. Reimport and replay reached frame 2,048, showing CH3 at 1,000.3 Hz and CH4 at 1,000.0 Hz.

- Sampled windows during recording reported 25.4–30.6 acquisitions/s, median read latency 25.8–27.1 ms and p95 28.8–41.3 ms. The final window reported 28.6 acquisitions/s. These are host observations, not continuous acquisition.
- The first snapshot at frame 229 already showed 205 display skips. No more accumulated by frame 2,048. All raw sequence numbers were present. The browser reported the page visible; that alone does not establish foreground scheduling.
- Sampled JS heap was 3.52–6.42 MiB during recording. This excludes the full cost of external sample buffers. The 60 s RAM history ended with 1,660 frames (103.75 MiB). Trace height and four measurement column positions remained unchanged across recording snapshots.

In a separate browser-only recording on CH3 and CH4, closing the acquisition tab without pressing Stop left 59 committed frames. A new tab on the same origin marked the recording unfinished and replayed through frame 59. This tests browser storage recovery, not recovery of a partially written native file, a full disk, drive removal or OS suspension.

## Automated test replay

Headed Chromium acquired CH3 and CH4 at 1.25 MS/s per input, 4,096 samples each. CH4 compensation triggered on a rising edge at 0.5 V. Both runs used the full 0–3,276.8 µs gate. These limits deliberately exercised verdict handling, not calibration or device acceptance.

| Frozen checks | Checked | Passed | Failed | Incomplete | Display skips |
| --- | ---: | ---: | ---: | ---: | ---: |
| CH3 frequency ≤1,000 Hz | 100 | 54 | 46 | 0 | 0 |
| CH3 forbidden 1–1.5 V at 400–800 µs plus CH4 within ±0.1 V of a trigger-aligned recorded CH4 trace | 120 | 18 | 102 | 0 | 105 |

The first run stopped at 100 frames in 3.38 s. **First failure** opened frame 2. Exporting and reimporting the recording, restoring its test and checking history reproduced the 9,983-byte CSV exactly. The second run lasted 3.69 s with another tab in front. Replay reproduced its 14,317-byte CSV exactly despite the display skips. This checks received frames only, not missed triggers.

Closing a separate test tab during acquisition left 12 committed frames marked unfinished. Restoring the embedded definition and checking that prefix produced 4 passes and 8 failures. No generator settings were changed.

## Browser recording checks

A headed Chromium run on CH3, 4,096 samples, Normal rising at 0 V, stopped after 2.01 s with 59 complete frames and no reported display skips. The exported archive reopened in History. In a separate integration check, the file writer streamed all 59 records through a Chromium origin-private file handle. The 8,630,284-byte archive reimported with identical ADC bytes, USB timestamps and sequence numbers. Aborting a replacement preserved the original file and one committed recovery frame. This tests browser file streams, not a user-selected filesystem path or removable-drive failure.

On V1.00/E005 in headed Chromium, CH3 idle and CH4 compensation, Normal rising at 0.5 V, 4,096 samples per input at 1.25 MS/s:

- A 16 MiB disk run stopped at 2,048 complete frames. First to last USB completion spanned 70.969 s. All 2,048 CH4 period estimates were inside 998–1,002 µs when replayed from disk. This checks recorded periods, not continuity or absolute time calibration.
- Foreground windows of 100 acquisitions ending at frames 500, 1,000, 1,500 and 2,000 showed 28.3–29.3 frames/s, median read latency 25.7–26.3 ms and p95 27.9–29.1 ms. The last displayed window reported zero display skips. JS heap snapshots at 10, 500, 1,000, 1,500, 2,000 and 2,048 frames ranged from 10.3 to 15.7 MiB. Heap is not total process or raw buffer memory.
- Rolling history held 13.52 MiB at the 60 s boundary. In another run it retained 1,758 of 3,194 frames when stopped manually, with 24.95 MiB written to disk. Cancelling Normal while waiting for an absent CH3 edge returned zero captures and released the scope. The next CH4 capture succeeded.
- A deliberately misaligned CH4 reference (20 µs shift) stopped a disk run after four failing frames and three additional frames. The archive replay retained the failure indexes and the raw data, USB timestamp and selected sample of the fourth frame.

The lesson fixture is a separate 4,096-byte CH4-only capture of the scope's compensation output, ×1 DC at 0.5 V/div and 800 ns/sample. ADC codes range from 125 to 231. The fixture contains no timestamp or device identifiers.

### Time and storage limits

On V1.00/E005 in headed Chromium with generator output off, CH3 and CH4 at 4,096 samples per input, 200 µs/div, CH4 rising at 0.5 V:

| Sweep | Time limit | Raw limit | Elapsed | Complete frames | Stop reason |
| --- | ---: | ---: | ---: | ---: | --- |
| Normal, no trigger | 2 s | 16 MiB | 2.01 s | 0 | Time |
| Auto | 3 s | 16 MiB | 3.00 s | 40 | Time |
| Auto | 20 s | 1 MiB | 8.27 s | 128 | Size |

The scope was released after each run. History retained the elapsed time and reason, including the empty Normal run. The 1 MiB recording reopened at frame 1. Its CH3 period scan reported 128 unresolved estimates and no numerical periods; keyboard navigation opened frame 128. These elapsed times include setup and waiting, not just recorded samples. They do not establish deadline precision during OS suspension or sustained storage pressure.

### Channel count and depth matrix

V1.00/E005, headed Chrome, CH4 compensation signal, Normal rising through 0.5 V. Channels were added in descending order from CH4. Each cell reports displayed acquisitions/s over 31–34 frames, with zero reported display skips. These are short, host-specific delivery measurements, not continuous sampling rates.

| Inputs | 4096 points at 1.25 MS/s | Maximum points/input at 50 MS/s | Maximum-depth frames/s | Fastest tested at 4096 points | Fast frames/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 32.4 | 65,536 | 29.3 | 1 GS/s | 30.2 |
| 2 | 31.2 | 32,768 | 28.7 | 500 MS/s | 30.6 |
| 3 | 30.0 | 16,384 | 29.3 | 250 MS/s | 31.2 |
| 4 | 29.9 | 16,384 | 29.2 | 250 MS/s | 31.3 |

At four inputs and maximum depth, 303 captures cycled through a 1 MiB raw history cap. At each 50-frame checkpoint through frame 300, History held 16 frames and the page had 2969 DOM elements. The three 100-frame windows delivered 29.0, 28.9 and 28.4 frames/s with zero display skips. The 128 MiB preference was restored. This exercises repeated eviction, not long-term memory use or overnight stability. No change to USB pacing was justified.

### Edge repeatability and limiter reversal

At 1 GS/s, 4096 points on CH4, 0.5 V threshold, the first 12 records for each edge and each of 10/25/50/75/90% pre-trigger had a measurable crossing. Rising crossings were 224–238 ns before nominal T and falling crossings 221–237 ns before it. With CH3 and CH4 at 1.25 MS/s and 50%, the 24 measurements were 3.39–6.94 µs early, 999.6–1000.0 Hz and 50.0% duty at display precision. This is placement within returned records, not a count of lost triggers between records.

At 1 GS/s, CH4 rising at 50% pre-trigger, five records per setting gave median 10–90% rise times of 273.1 ns (limiter off), 274.9 ns (on), 275.1 ns (off again). Thresholds used the mean of samples 50–549 and the 500 samples ending 50 samples before the record end, with linear interpolation. The compensation edge is too slow to resolve a 20 MHz cutoff. This does not show that the limiter is ineffective.

### Pattern loopback

OUT directly to CH3, finite bursts at zero offset and phase. Each accepted capture triggered, contained raw CH3 data and passed the app's post-stop idle check. The initial input-only measurement already showed a 1 kHz signal on CH3 even though the tab reported idle. Tab state is not a measurement of output.

Ten functional checks used 64 ms requests. At 1 kHz and 1 Vpp the measured sine, square and triangle spans were 1.043, 1.085 and 1.027 Vpp; RMS was 0.353, 0.512 and 0.286 V. At 0.25 and 0.5 Vpp the sine spans were 0.255 and 0.509 Vpp. At 5, 10, 100, 500 and 1000 kHz, requested 1 Vpp sine spans were 1.043, 1.035, 1.035, 1.060 and 1.052 Vpp. All ten were within 1% in indicated frequency, 12% in span and 0.04 times requested Vpp in RMS relative to ideal. These broad smoke checks do not calibrate either instrument or prove full burst length.

The [pulse recipe](../README.md#pulse-faults-and-uart-loopback) at 1 kHz, 8 slots and 1 Vpp gave a 124.8–125.6 µs clean period at 0 V. Events found no period violation on the control, 250.4 µs for a missing pulse, 31.2 µs for an extra pulse, a short positive pulse under 15 µs and a runt between −0.3 and 0 V. The runt disappeared at 0 V but crossed −0.3 V, distinguishing it from a missing pulse.

The first 32-bit UART tables started decoding inside data on some captures. At 9600 baud the first falling edge was only 0.27 bit times from the record start. With 48 bit times and idle synchronization, the physical loopback decoded three consecutive `55 A5 3C` groups at each of 9600 and 115200 baud. With the last stop bit driven low at 115200, all three complete `3C` rows showed framing errors, with none on the other eight bytes. Saving and reopening the session restored the idle setting and those three errors. This verifies the analog loopback, not a logic-level transmitter or external bus.

Local run `captures/bench-1797431022708` holds the matrix, timing and limiter summaries, endurance checkpoints, loopback records and pattern sessions. These local files are not prerequisites for using the generator.

### Live verdicts versus replay

In headed Chrome on V1.00, Auto on CH4 rising at 0.5 V captured CH3 and CH4 at 0.8 µs per sample, 4096 samples per input. The existing CH3 signal measured 1 kHz. No generator settings were changed for this check.

- A 0–640 µs gate did not contain a complete CH3 period. All six frames were incomplete. Replay matched but correctly withheld agreement.
- Over 0–3276.8 µs, a 1050 µs maximum passed all six frames; a 950 µs maximum failed all six, starting at frame 1. Both recordings agreed with their live verdicts. Reloading the exported verdict file against the failing recording reproduced the same first failure.

This checks the evaluation and recording paths, not absolute clock accuracy.

### Recording pressure and recovery

With CH3 and CH4 at 4096 samples each, a one-second Auto recording retained 25 frames. Longest write: 13.0 ms. Longest interval between USB completions: 41.2 ms. Reloading the test tab during a separate 15-second run left 11 committed frames marked unfinished. History reopened both frame 1 and frame 11. The last record measured 1000.0 Hz on CH3 and 999.6 Hz on CH4.

Automated tests delay file writes and close, abort browser transactions for quota exhaustion, and reimport the surviving prefix. They also deliver freeze and pagehide events during acquisition. A Chrome lifecycle request on the visible tab did not interrupt the capture; it ran to its three-second limit. This does not verify physical sleep, a permanently stalled destination or an actual full volume. An outstanding storage operation can still delay Stop indefinitely. On reload only committed browser transactions are recoverable.

### Live layout and touch

Headed Chrome at 1366 × 900 captured CH3 and CH4 in Auto. Across 65 animation frames each in Bench, Bench with Measurements, Bench with a 200–2200 µs selection, and Compare, the trace, Run, Inputs & trigger, selection area and first two numeric column rectangles stayed fixed within each layout. Each interval showed 38–41 distinct sets of readings. The selection measured 2000 µs and 2500 samples.

At an emulated 820 × 1180 with four physical inputs, Normal triggering on CH4 rising at 0.5 V produced 47 distinct sets of readings in 80 animation frames with no movement of those rectangles. CH3 and CH4 measured about 1 kHz. This checks four-input display, not accuracy on CH1 or CH2.

At 390 × 844, an emulated touch drag on the offline demo selected 2787 samples without moving the trace. Keyboard checks covered exact time entry, selecting CH3 voltage cursors, navigating the Timeline overview and closing the Measurements dock. These checks do not establish Android USB or physical touchscreen behavior.

Chromium touch emulation on the offline demo covered 1024 × 768, 1180 × 820, 1280 × 800, 1366 × 1024, 768 × 1024 and 820 × 1180. The page did not scroll at any of them. In landscape the plot started 225 px from the top and filled 44–55% of the screen with the side panel open. In portrait it filled 38–42% with the panel open and 68–72% with it closed. Taps changed the timebase, enabled an input and opened the input menu; a touch drag resized the side panel. At 844 × 390 the plot filled 27% of the screen, up from 11%. No tablet or phone was connected to the scope.

### Interruption and display checks

With output off, unplugging USB during disk recording left an **unfinished** recording with 66 committed frames. The last frame replayed at 1 kHz on CH4 before the browser granted access again. After reconnection Chromium required a new device selection. A fresh Single measured 1 kHz on CH4. Cancelling a later chooser left the previous frame visible. A second tab’s connection check failed to claim interface 0 while the owner kept acquiring. Acquisition succeeded again after release.

With another tab in front, a 100-frame window showed 38.3 acquisitions/s, 25.2 ms median and 27.9 ms p95, with 92 display skips. Chromium still reported `visibilityState = visible`. After refocusing, history reached 106/106 with 95 cumulative display skips. This checks rendering throttling, not OS suspension. Never rely on background scheduling for gapless capture or generator shutdown.

In both Bench and Compare with CH3, CH4 and math, the waveform, measurement columns, time range, Run, trigger, history slider and Clear each retained one screen rectangle over 100 animation frames. Chromium touch emulation at 820 px width exercised range dragging and magnifier dismissal. The pulse lesson ran with network access disabled from the installed service worker. A new build waited while the previous revision was open. These checks do not qualify a specific Android device or tablet USB host.

## WebUSB capture depth

On the repaired V1.00/E005 unit, four enabled inputs at 16,384 samples each fill the 64 KiB capture RAM. At this depth the CH4 compensation waveform exposed a boundary error: starting at the aligned end address put two samples from the tail at the front. At 200 µs/div this produced an extra edge and a 1,036 Hz reading. Reading untriggered Auto data from zero also placed a discontinuity inside the record.

For a full RAM transfer only, start at `(end + 8) & 0xfff8` for both triggered and untriggered records. With CH4 rising-edge Normal and with Auto on idle CH3, each complete CH4 half-period was within one sample of 500 µs at 200 µs/div, 500 µs/div and 10 ms/div. Measured frequency was 999.9–1,000.0 Hz. At the slowest setting the record covered 655.36 ms. Auto still excludes the first 16 slots when no edge fired. These checks do not establish timing accuracy on other FPGA revisions or absolute voltage calibration.

### Reduced input counts

On V1.00/E005 the 64 KiB RAM also supports 65,536 samples on one input and 32,768 each on two. With the CH4 compensation signal at 200 µs/div the full records had 625–626 samples per complete half-period. At 10 ms/div, one input covered 2.62144 s with 12–13 samples per half-period. Auto on idle CH3 with CH4 enabled covered 1.31072 s.

At the slowest setting, some two-input records had adjacent false transitions at indices 32764 and 32765, in both Normal and Auto. The web decoder keeps all 65,536 raw bytes but marks the last eight bytes (four time slots) unavailable. This is separate from the first 16 untriggered Auto slots.

### Pulse width and analog controls on V1.00/E005

The 6254BC pulse settings did not transfer to this FPGA. CH4's 500 µs pulse matched a count of 7,812 at 1, 20 and 200 µs/div, not 62,500. With a 2 kHz square at 25% duty on CH3, slope bit 1 matched the 125 µs high interval and bit 0 matched the 375 µs low interval. The web app uses 64 ns per count and the terminating slope. These tests do not establish the shortest detectable pulse.

CH3 loopback at 1 GS/s, 0.2 V/div, ×1 DC and a 0 V threshold used a 1 MHz, 1 Vpp square with zero offset. At 1% duty the median observed high span was nine samples. Four Auto captures triggered on positive pulses shorter than 64 ns. The inverse tests (longer than 64 and 128 ns) returned untriggered. At 5% duty the 50 ns pulse matched shorter than 64 ns; at 8% the 80 ns pulse did not, but matched shorter than 128 ns. At 13% the 130 ns pulse did not match shorter than 128 ns. These are capture-level observations on a repeating train, not a guarantee of detecting every isolated pulse. The editor refused a 5 ns request at 2 MHz and 1% duty.

With CH3 and CH4 at full two-input depth, **Signal quality** counted four missing tail samples per input. The CH4 compensation signal produced 16,391 near-rail samples at 0.2 V/div and none at 0.5 V/div. The estimated conversion steps were 8.282 and 20.7 mV/code respectively.

The CH3 limiter test used a 1 Vpp sine at 0 V offset, 250 MS/s, 4,096 samples. With the limiter off, on and off again, the AC RMS × 2√2 estimates were 1.048, 1.047 and 1.048 Vpp at 1 MHz and 0.784, 0.540 and 0.785 Vpp at 25 MHz. This verifies attenuation, not the exact cutoff. On CH4 at 1 GS/s and 0.5 V/div, zero positions 112, 128 and 144 shifted the low plateau to about 123, 128 and 132 raw codes. Decoded low levels were −22, +8 and +17 mV respectively.

CH4's 0.5 V rising threshold preceded nominal T by 224–230 ns at 250 ns/div through 2 µs/div, but by 340–600 ns at 5–50 µs/div in 4,096-point records. A fixed time shift would misalign other modes. Use edge snapping to locate a crossing. No lane correction is applied: the interleaving error depends on input level and configuration.

### Period fault and statistics checks

With the CH4 compensation signal at 0.5 V/div and a rising threshold of 0.5 V, **Period outside limits** found no fault in the retained test record with a 999–1,001 µs window. Narrowing the upper limit to 999.5 µs found a 1,000 µs period in history. **Run until match** stopped on its first frame at 1,000.0043 µs. The selected sample brackets covered 1,001.6 µs; the measured period used interpolated crossing times.

A 26-frame run reported a constant estimated amplitude of 2.132505 V with zero spread. Switching to period jitter retained all 26 observations. This tests histogram averaging and frame retention, not absolute voltage accuracy or oscillator stability. The 0.8 µs sampling interval, noise and interpolation all affect the timing estimate.

### Multi-event capture checks

Using the CH4 compensation signal at 0.5 V rising, CH3 and CH4 enabled, 200 µs/div and 16,384 samples per input:

- A quota of 17 rising edges filled in two frames. The first frame already contained matches, so no earlier context was available. Two post-event frames brought the total to four. Exporting and importing the `.ohrec` preserved the 17 markers. Filtering for saved frame 2 found four events; jumping to one selected the same sample after import.
- A 0.29 µs adjacent-period difference limit produced six matches in 75 frames. Two frames before and one after each match required 21 unique frames. The timeline reported omitted runs of 17, 22 and 15 frames. The last event opened saved frame 20. This exercises the software detector, not the physical jitter of the compensation source: the 0.8 µs sample spacing exceeds the chosen threshold.
- Stopping after one of 128 requested post-event frames retained two frames marked unfinished after reload. A separate 135-frame run with no match created no recording. These checks do not establish coverage between acquisitions.

### Transient analysis checks

With CH3 and CH4 enabled at 200 µs/div, 16,384 samples, CH4 rising at 0.5 V, the sample interval was 0.8 µs. The compensation signal provided repeated edges, not mechanical bounce.

- Digital thresholds 0.6/1.6 V and 100 µs stability: 23 frames yielded 299 confirmed transitions in each direction and 23 incomplete final transitions. No reversals were resolved. Selecting a result returned to its source frame.
- Analog start 1 V, 50 µs tail, ±0.1 V and 100 µs stability: one frame had 22 resolved and five incomplete observations. The last rising step had an estimated target of 2.116439 V. The short falling step at 13,048.8 µs could not confirm stability. With a deliberately tight zero-duration limit, live failure search stopped on a measured 0.8 µs settling interval. This is one sample, not a measurement of the actual analog rise time.

A generated CSV with 100 presses and 100 releases separated 3 ms bounce from a 5 ms confirmation window. A 2.5 ms limit flagged every simulated press and no release. Slow steps and absolute noise performance still need independent bench evidence.

### Nuphy Pink switch

On 2026-12-15, one mechanical switch pulled CH4 low against a nominal 3.3 V supply and a pull-up reported near 4.5 kΩ. CH4 used DC coupling, ×1 and 1 V/div. The generator stayed off. The supply's USB data cable was disconnected for the test. In an earlier setup, attaching the scope ground alone coincided with the supply entering current limiting. The cause was not established.

The first individual press at 0.8 µs/sample rebounded to 1.164 V after the falling edge. The last excursion above 0.1 V ended about 2.89 ms after the 1.65 V crossing. It never reached the 1.6 V high threshold again. A separate release showed two reversals and 21.6 µs of digital bounce. These two captures are not part of the batch below.

The batch used 50 falling-edge records at 1.65 V, 10% nominal pre-trigger, 65,536 samples each and 4 µs/sample. Contact analysis used active-low wiring, 0.6 V low, 1.6 V high, 5 ms stable time and no glitch filter. A separate scan of the saved samples confirmed all 100 event start and settling indices, reversal counts and confirmation windows.

| Observation | Press | Release |
| --- | ---: | ---: |
| Resolved / incomplete | 50 / 0 | 50 / 0 |
| No resolved reversals | 13 | 34 |
| Median bounce (µs) | 210 | 0 |
| P95 bounce (µs) | 1,240.2 | 242.6 |
| Worst bounce (µs) | 1,468 | 644 |
| Maximum reversals | 14 | 12 |
| Longest temporary return (µs) | 28 | 576 |

Press 26 and release 17 exceeded the limit of ten reversals. Neither exceeded the 5 ms settling limit. Percentiles interpolate between observations; they do not increase sample resolution. The 50 local sessions and `events.csv` are in `captures/Nuphy Pink switch - 50 taps/`, not part of the published documentation. These triggered records have unknown gaps. They do not establish model-wide reliability, a safe debounce setting or the absence of shorter pulses.

#### Offline replay of the Pink taps

The [SwitchLab](switchlab.md#replay-rules) v1 round trip preserved all 100 start, end, settling and confirmation indices, reversal counts and longest interruptions. With a ±0.1 V band about each estimated rail and the same 5 ms stable window, median sustained rail entry was 4,946 µs after press onset and 8 µs after release onset. A mid-band rebound can delay rail settling without causing another digital edge.

At a simulated 8 kHz matrix scan rate, 16 equally spaced phases per capture produced 800 tap-phase cases. Immediate lockout with equal press and release windows gave:

| Lockout (ms) | Cases with extra transitions | Unresolved |
| ---: | ---: | ---: |
| 0 | 39 | 0 |
| 0.5 | 17 | 0 |
| 1 | 7 | 0 |
| 1.5 | 0 | 0 |
| 5 | 0 | 0 |

No missed edges were observed for these windows. Tap 2 at phase 2/16 with zero lockout produced an extra release and press. These are simulated outputs from 50 records of one switch, not 800 independent taps. The captures do not test how long lockouts affect consecutive physical taps.

### Pre-trigger placement

With CH4 rising at 0.5 V, the browser captured 4,096 samples at 10%, 25%, 50%, 75% and 90% pre-trigger. Each step moved the observed crossing in the requested direction. The table shows how many samples the first crossing of 0.5 V near T preceded `floor(samples × percent / 100)`. The last row used 10%, 50% and 90% only.

| Timebase | Inputs | Samples per input | Crossing before nominal T |
| --- | --- | ---: | ---: |
| 250 ns/div | CH4 | 4,096 | 228–231 |
| 500 ns/div | CH3 + CH4 | 4,096 | 116–119 |
| 1 µs/div | CH3 + CH4 | 4,096 | 60–63 |
| 200 µs/div | CH3 + CH4 | 4,096 | 4–6 |
| 200 µs/div | CH4 | 65,536 | 11–13 |

These observations apply to the compensation waveform on this board, not every edge slew rate. For timing comparisons, use recorded crossings rather than subtracting a universal delay.

A second CH4 check used 16,384 samples, DC, ×1, 0.5 V/div, 50% pre-trigger and a 0.5 V rising threshold. Three captures at each of 0.25, 0.5, 1, 2, 5, 10, 20 and 50 µs/div gave nearest interpolated crossings 225–1,569 ns before nominal T. The 50 µs/div records each contained three rising crossings. **Timing** reproduced all 24 offsets to 0.1 ns in replay calculations. That is numerical agreement, not instrument accuracy.

On the high plateau (samples T + 1,200 through T + 7,199), the spread between the four sample-index classes’ means was 27–37 mV at 500 MS/s and 2–4 mV at 1 GS/s. This only tests one level and one range. The app does not apply a fixed lane correction.

## Fast acquisition on V1.00/E005

With CH3 connected to generator OUT at 0.2 V/div and CH4 to compensation at 0.5 V/div (DC, ×1), all 12 CH3 sine records and four CH4 edge records triggered. Each record contained 16,384 samples per enabled input. The generator requested 1 Vpp, zero offset. Periods below come from a linear fit to rising crossing indices. CH4 step size is the difference of the mean raw codes in sample ranges [9400, 16000) and [100, 7000).

| Nominal rate per input | Inputs during sine test | Samples/cycle at 1 MHz | 5 MHz | 10 MHz | CH4 step (codes) |
| --- | --- | ---: | ---: | ---: | ---: |
| 250 MS/s | CH3 | 249.94 | 49.99 | 24.99 | 102.99 |
| 500 MS/s | CH3 | 499.86 | 99.97 | 49.99 | 104.08 |
| 500 MS/s | CH3 + CH4 | 499.89 | 99.97 | 49.99 | 104.82 |
| 1 GS/s | CH3 | 999.65 | 199.95 | 99.97 | 102.94 |

For the CH4 test, CH4 replaced CH3 in single-input captures. The 6254BC driver estimates of 21.6 and 21.1 counts/div made the fast modes report a 2.41–2.45 V step instead of the quad baseline of 2.13 V. The first common web scale used 24.15 counts/div for all modes, giving 2.13–2.17 V. The [v2 conversion](qualification.md#windows-conversion-audit) uses 24.90234375 counts/div, giving 2.07–2.10 V for these same raw steps. Previously exported JSON sessions retain their original decoded voltages.

At 1 MHz the fitted CH3 amplitudes using the common scale were 1.045–1.066 Vpp. A residual lane bias remains: at 500 MS/s the means of the four sample-index classes modulo four on the CH4 high plateau differed by up to 40 mV. CH4 first crossed 1 V about 188–204 ns before the nominal center marker at a 0.5 V rising threshold. Do not treat T as a measured crossing.

Four fresh CH4 captures with the corrected build all triggered. In table order, the measured steps were 2.132, 2.149, 2.166 and 2.131 V. After output stopped, CH3 measured 17 mVpp and CH4 measured 1 kHz at 50% duty with the default settings. These checks do not establish absolute timebase accuracy, input bandwidth, interleaving skew or voltage calibration across all ranges and inputs. Use independent instruments for those checks.

A CH3 loopback check used a 100 kHz square at 0.2 V/div with 0.4 and 1 Vpp requests. For samples on the same side of zero as both neighbors 500 samples away, low/high plateau spreads between the four index classes at 500 MS/s were 4/6 and 9/6 mV respectively. At 250 MS/s and 1 GS/s all four spreads were at most 3 mV. Do not transfer a CH4 plateau correction to CH3.

## Generator waveform checks

### Expanded generator range

[Hantek's 6004BD specifications](https://www.hantek.com/products/detail/10164) list DC–25 MHz, ±3.5 V maximum, 50 Ω output impedance and 50 mA peak current. The SDK manual, section 32, defines sine amplitude in **peak** millivolts. `ddsSetFAOC` uses a 48-bit phase increment, peak gain in millivolts and a 16-bit cycles-minus-one field. The app uses a minimum 500 mV peak gain and scales the signed table to include offset. It does not infer a 50 Ω load or compensate automatically for attenuation.

Continuous sine, direct OUT to CH3, V1.00/E005, no external termination. These are scope readings, not an independent calibration.

| Request at 1 kHz | Measured Vpp |
| --- | ---: |
| 0.1 Vpp | 0.104 |
| 2 Vpp | 2.050 |
| 4 Vpp | 4.099 |
| 6 Vpp | 6.170 |
| 7 Vpp | 7.288 |
| 4 Vpp at +1.5 V or −1.5 V offset | 4.141 |

At 7 Vpp the measured extremes were −3.717 V and +3.571 V. Do not treat the requested peaks as clamps.

| Frequency at 1 Vpp | Measured Vpp |
| --- | ---: |
| 10 Hz | 1.019 |
| 10 kHz | 1.035 |
| 100 kHz | 1.035 |
| 1 MHz | 1.052 |
| 10 MHz | 1.019 |
| 25 MHz | 0.787 |

The 1 Hz test captured only 655.36 ms, too short to verify the period. At 1 kHz, the 20% rise triangle, falling ramp and eight-level staircase measured 1,000.0–1,000.4 Hz. A 125 µs high pulse at 2 kHz measured 25.0% duty. The input returned to idle after each setting. These tests do not establish burst count accuracy, phase synchronization or frequency response under load.

### Arbitrary playback and stepped sweeps

Direct OUT to CH3, V1.00/E005, 1 Vpp, zero offset. The browser sent `sin(2*pi*x)+0.35*sin(4*pi*x)` as a normalized 4,096-point table at 1 kHz for 64 requested cycles. CH3 measured 999.6 Hz and 1.035 Vpp. RMS error after fitting a circular shift was 10.33 mV. Replaying a 1,251-sample selection (1,000.8 µs, equal endpoint voltages) at 1 kHz measured 1.035 Vpp with 9.49 mV RMS error against the resampled table. Both bursts passed the post-output idle check.

A logarithmic sine sweep with 100 ms dwell returned these CH3 fits at the requested frequencies. The fit does not measure frequency independently.

| Requested Hz | CH3 fitted Vpp |
| ---: | ---: |
| 1,000 | 1.023 |
| 3,162 | 1.022 |
| 10,000 | 1.022 |
| 31,623 | 1.017 |
| 100,000 | 1.022 |

CH4 had no matching return. The app flagged all five points and withheld gain and phase. A descending linear sweep stopped after one completed point out of four. A separate 4,096-sample Auto capture at 0.2 V/div showed 17 mVpp on CH3 with no resolved frequency. USB was released. This does not establish gain, phase, channel skew or exact dwell timing.

With generator OUT on CH3 and the independent calibration square on CH4, a linear sweep (1 Vpp sine, zero offset, 100 ms settling, eight cycles minimum) measured 1.023, 1.022 and 1.022 Vpp on CH3 at 2, 4 and 6 kHz respectively. All three points withheld gain and phase. At 4 kHz the original and repeat both fit 4,096 samples at 800 ns nominal spacing (13.1 cycles). Saving, opening and re-exporting preserved every parsed field, including ADC data. Cancelling a fresh run before its first completed point left CH3 at 17 mVpp and CH4 at 1 kHz. This checks rejection of an unrelated signal, not the accuracy of transfer measurements.

### Periodic waveform spectra

CH3 loopback captured the five default recipes at 1, 5 and 10 kHz table repetition, each at 1 Vpp and zero offset. All 15 records triggered. The 65,536-sample records used 12.5, 50 and 125 MS/s respectively. The strongest repeat correlation within 16 samples of the nominal period was 2–3 samples early. Over four measured periods:

- The multitone third-to-first amplitude ratio was 0.301–0.303 (requested 0.300).
- With 12 carrier cycles and two modulation cycles per table, the first sidebands were 0.254–0.255 of the carrier for 50% AM and 0.573–0.577 for FM with two cycles peak deviation.
- Over one period the linear 2–24 cycle chirp and seed-1 noise matched the source magnitude patterns with cosine similarity above 0.998 in bins 1–30 and 1–90 respectively. This tests low bins only.

A Hann-windowed full-record FFT of the noise returns measured 114, 106 and 83 mV RMS respectively between 2,048 and 4,096 times the repetition rate. This band is above the 4,096-point table’s nominal Nyquist frequency. Loopback alone cannot separate generator images from acquisition aliasing or characterize out-of-band rejection.

### Shared source on CH3 and CH4

Generator OUT fed both inputs through a DIY split. Both used 0.2 V/div, DC, ×1, zero position 128 and no bandwidth limit. After a 1–2 kHz pilot the browser ran 17 logarithmic steps at 1 Vpp sine, zero DC offset, 100 ms settling and at least 16 cycles per capture. All points returned fits without warnings. Selected results from the main sweep:

| Frequency | CH3 Vpp | CH4 Vpp | CH4 / CH3 (dB) | CH4 relative phase (°) |
| --- | ---: | ---: | ---: | ---: |
| 1 kHz | 1.022 | 1.038 | +0.1414 | +0.022 |
| 10 kHz | 1.020 | 1.038 | +0.1485 | +0.112 |
| 100 kHz | 1.024 | 1.049 | +0.2054 | +0.208 |
| 1 MHz | 1.018 | 1.046 | +0.2388 | +0.565 |
| 3.162278 MHz | 0.8444 | 0.8825 | +0.3833 | +1.562 |
| 5.623413 MHz | 0.6304 | 0.6750 | +0.5945 | +1.935 |
| 10 MHz | 0.3926 | 0.4364 | +0.9193 | +1.778 |

Before and after the sweep, separate Auto captures showed 17 mVpp on each input with no resolved frequency. Both amplitudes fell at high frequencies, and phase did not scale linearly with frequency. Neither a fixed channel delay nor an absolute bandwidth follows from this test.

#### Branch reversal

After adjusting the contacts, we repeated the same sweep before (A) and after (B) swapping the branches at CH3 and CH4. The earlier run above is not part of this pair. All 17 frequencies matched, both sweeps returned fits without warnings, and both inputs returned to 17 mVpp after each sweep.

| Frequency | A gain (dB) | B gain (dB) | Mean gain (dB) | Mean phase (°) | Half phase difference (°) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 kHz | +0.1411 | +0.1417 | +0.1414 | +0.010 | +0.0004 |
| 100 kHz | +0.2090 | +0.2089 | +0.2089 | +0.233 | +0.061 |
| 1 MHz | +0.2606 | +0.2378 | +0.2492 | +0.650 | +0.618 |
| 5.623413 MHz | +0.8521 | +0.3315 | +0.5918 | +1.863 | +1.885 |
| 10 MHz | +1.3101 | +0.4590 | +0.8845 | +1.775 | +1.827 |

For stable, independent channel and branch responses, `(A + B) / 2` estimates the CH4/CH3 channel contribution and `(A − B) / 2` estimates the original branch contribution in dB or unwrapped degrees. No phase wrap occurred here. At 1 kHz CH4 read about 1.64% higher in both orientations. At 10 MHz the branch term reached 0.426 dB. Contact changes, loading and interactions between the DIY split and the inputs can violate the model. Repeat with matched coax and a return to orientation A before using these estimates for correction. No correction was applied.

#### Return to the original branches

After restoring orientation A, all 17 points fit again under the same settings. Both inputs measured 17 mVpp before and after the sweep. Across the nine points from 1 through 100 kHz, the largest absolute gain change from A was 0.0063 dB. At 1 MHz the change was −0.032 dB and −1.06°. At 10 MHz the ratio was +0.6270 dB at +0.664°, a change of −0.6831 dB and −2.938° from A. The original high-frequency response did not repeat, so the branch reversal cannot reliably isolate high-frequency channel mismatch or skew. Do not use the pair for calibration.

#### Resistive divider

Two nominal 1 kΩ resistors in series connected OUT to common ground. CH3 measured OUT and CH4 the midpoint. Both inputs stayed at 0.2 V/div, DC, ×1. The 1 Vpp sine at zero offset used nine logarithmic steps from 1 to 100 kHz, 100 ms settling and at least 16 cycles per capture. All nine fits completed without warnings. Idle readings before and after were 25 mVpp on CH3 and 17 mVpp on CH4.

| Frequency | CH3 Vpp | CH4 Vpp | Raw gain (dB) | Gain minus direct baseline (dB) | Raw phase (°) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 kHz | 0.9962 | 0.5068 | −5.8701 | −6.0145 | +0.006 |
| 10 kHz | 0.9956 | 0.5068 | −5.8647 | −6.0109 | −0.089 |
| 100 kHz | 0.9996 | 0.5109 | −5.8293 | −6.0351 | −1.867 |

Subtracting the last direct CH4/CH3 gain at each matching frequency gave voltage ratios within 0.17% of the nominal 0.5. Replaying both recordings in the browser matched all nine points. The corrected CSV reproduced the independent gain and phase subtractions, and saving JSON preserved the original gains and ADC bytes. No −3 dB crossing was bracketed. The actual resistances and loading were not measured independently. The observed lag increased with frequency; the divider alone does not establish a calibrated phase reference.

#### Diode clipping

A small signal diode (reported as likely 1N4148) replaced the divider's lower resistor, cathode to ground. CH3 measured OUT and CH4 the anode. With a 1 kHz sine requested at 2 Vpp and zero offset, both inputs at 0.5 V/div DC ×1, a 16,384-sample record at 1.25 MS/s showed CH3 from −1.028 to +1.022 V and CH4 from −1.049 to +0.587 V. The positive peaks flattened without reaching the ADC limit. With a Hann window over the full record, H2–H10 THD estimates were 0.738% and 15.9% respectively. CH4's second harmonic was −17.0 dBc.

The maximum sample-by-sample voltage difference across the nominal 1 kΩ resistor was 0.435 V, or about 0.435 mA. The minimum difference was −0.041 V. Channel mismatch, offset and quantization preclude a reverse leakage measurement here. After output stopped, both channels returned to idle with no resolved frequency.

#### PC817 switching with a 4.7 kΩ pull-up

A BOJACK PC817 used a 1 kΩ LED series resistor and a 4.7 kΩ collector pull-up to a nominal 3.3 V supply. Grounds were shared for this test. CH3 measured the drive before the resistor; CH4 measured the collector. The generator requested a 0–3 V square at 50% duty. Both channels used DC, ×1, 1 V/div and 32,768 slots per record, excluding the last four. The 1 kHz record used 5 MS/s and the remaining records 25 MS/s. Output was stopped between points. The final idle capture showed CH3 at 0.005 V and CH4 at 3.400 V.

At 1 kHz, median CH3 rising to CH4 falling delay was 4.8 µs; CH3 falling to CH4 rising took 23.8 µs. Thresholds were 1.50 V on CH3 and 1.65 V on CH4, with linear interpolation. The collector took 40.8 µs to rise and 4.3 µs to fall between 0.33 and 2.97 V, using the closest bracketing crossings around each midpoint. Six rises and seven falls were captured. These are circuit measurements, not propagation times from measured LED current.

| Drive (kHz) | Maximum CH4 (V) | CH4 high duty at 1.65 V (%) |
| ---: | ---: | ---: |
| 1 | 3.359 | 48.1 |
| 2 | 3.359 | 46.1 |
| 5 | 3.276 | 40.0 |
| 10 | 2.945 | 29.3 |
| 15 | 2.407 | 17.8 |
| 20 | 1.827 | 5.3 |
| 25 | 1.330 | 0 |
| 30 | 0.957 | 0 |
| 40 | 0.502 | 0 |
| 50 | 0.295 | 0 |
| 75 | 0.171 | 0 |
| 100 | 0.129 | 0 |

Duty here is median time above the fixed threshold divided by median drive period. At 10 kHz the app’s automatic duty reading was 31.2%, not 29.3%. A waveform-relative threshold can still detect pulses when a fixed receiver threshold is never reached. No tested frequency from 25 kHz upward crossed 1.65 V. This is not a universal PC817 frequency limit or a guarantee of valid logic levels.

Offline replay through **Switching measurements** reproduced the table’s fixed-threshold duty to 0.1 percentage point on all 12 recordings and the four 1 kHz timings to 0.1 µs. With inverting polarity, VIL = 0.99 V and VIH = 2.31 V, every complete drive state reached its expected level through 15 kHz. The 20 kHz capture still crossed the 1.65 V midpoint but failed the high-level check. From 10 kHz onward the output never reached 2.97 V, so there is no full 0.33–2.97 V transition time to report. These recordings were stepped manually, not by the automated sweep.

The [offline regression](../web/tests/pc817.test.mjs) uses the original packed CH3/CH4 samples. Adding a 20% minimum high duty and 6 µs maximum rising-to-falling delay moves the highest passing tested point to 10 kHz: 15 kHz still meets the voltage limits but its high duty is only 17.8%. These limits are example application requirements, not PC817 specifications.

#### Automated PC817 sweep

The web app ran the same twelve frequencies in ascending order with 100 ms dwell and a four-cycle minimum. All twelve captures triggered. Point times totaled 3.94 s including transfers. The measured CH3 periods were within 0.03% of nominal. That comparison uses the scope’s own timebase, not an external frequency standard.

At 1 kHz the two delays were 4.78 and 23.66 µs, with 40.35 µs rise and 4.22 µs fall. High duty differed from the manual table by less than 0.3 percentage point at every frequency. All twelve logic and combined verdicts agreed. At 10 kHz high duty was 29.43%; at 15 kHz it fell to 17.96%. At 20 kHz the peak reached only 1.827 V. Nine points lacked the crossings needed for full transition timing, starting at 10 kHz. The pass limits did not require a transition time.

After normal completion a separate 32,768-slot Auto capture showed a flat 0.005 V on CH3 and 3.400 V on CH4. Reopening the saved sweep offline reproduced the CSV byte for byte.

For the cancellation check, the same grid used 400 ms dwell. **Stop output** was pressed while output was active after the 1, 2 and 5 kHz captures. CH3 showed the expected square waves in all three raw records. A separate 32,768-slot Auto capture after cancellation measured 0.005 V mean and 0.000 V peak-to-peak on CH3. This confirms the idle state, not the time taken to stop. CH4 had no valid powered response and clipped at 1 kHz; its verdicts are not circuit measurements. Offline replay retained the three raw records, marked nine frequencies untested and reproduced the partial CSV byte for byte.

### Continuous output and independent acquisition

The Hantek SDK manual (`SDK_HTHardDLL-EN.pdf`, pp. 23–24) selects infinite output with `ddsSetCmd(0)` and a finite burst with `ddsSetCmd(4)`. For FPGA E005, `HTHardDll.dll` sets bit 0, producing `34 00 01 00` and `34 00 05 00` respectively. `ddsSetOnOff` enables output with `30 00 00 00` and disables it with `30 00 01 00`. Only finite bursts use the single-shot strobe. The FPGA version request resets acquisition, so the two functions share one check per open USB session.

On V1.00/E005 with OUT connected directly to CH3 at 0.2 V/div, Auto captured a 1 kHz, 1 Vpp sine at 1,000.0 Hz and 1.035 Vpp. Stopping Run left the generator active. Autoset detected CH3 and proposed a rising threshold of 5.15 mV. With Run active again, applying a 2 kHz, 0.5 Vpp square at 30% duty produced 2,000.5 Hz, 0.522 Vpp and 30.0% duty. After Stop output, Run continued and measured 17 mVpp with no detectable frequency. These observations do not establish uninterrupted output during edits, calibrated levels under load or shutdown after host failure.

### Finite bursts

On V1.00/E005, the generator fed CH3 directly. CH4 triggered on the compensation output. The browser used a 4,096-point signed waveform table with fixed nominal 1 Vpp gain and encoded amplitude and offset in the table. The 1 kHz sine requested 1 Vpp at zero offset for 64 cycles. The other shapes requested 2 kHz, 0.5 Vpp and +0.125 V offset for 96 cycles.

| Shape | CH3 frequency | CH3 minimum | CH3 maximum |
| --- | ---: | ---: | ---: |
| Sine | 1,000.8 Hz | −0.512 V | 0.523 V |
| Square | 2,003.2 Hz | −0.123 V | 0.399 V |
| Triangle | 2,002.1 Hz | −0.123 V | 0.390 V |
| Rising ramp | 2,000.6 Hz | −0.131 V | 0.390 V |

CH3 returned to idle after each run. The square wave returned to baseline partway through the record. These short captures do not establish cycle count, output accuracy under load or independent calibration. Output-only mode does not measure the signal.

## Math and range checks

Headed Chromium acquired 16,384 samples per input on all four channels at 1.25 MS/s with generator output off. CH4 compensation measured 1,000 Hz, 50.0% duty and 2.195 Vpp. Using CH4 for both voltage and shunt drop **modeled** a 1 kΩ resistor. No physical load or current reference was connected for this calculation. The three plots showed current, power and accumulated energy alongside all four inputs. Full-record RMS current was 1.4971 mA, mean power 2.2414 mW and energy 29.376 µJ.

Two adjacent gates, [1, 3) and [3, 5) ms, contained 2,500 samples each. Each integrated 2,499 adjacent pairs (1,999.2 µs). The second electrical CSV ran from 3,000 to 4,999.2 µs. Its final integral agreed with the named range result, 4.484569 µJ. Summing gated integrals omits the pair straddling the shared boundary. Verify actual shunt accuracy separately with a known load and independent current and voltage measurements.

## Roll at 25 kS/s

On V1.00/E005, the [driver's roll command](https://github.com/DKrepsky/hantek6xx4-lib/blob/bc11c4902b81b7f04facdbda8eeb0443237ee4c8/crates/hantek6xx4-lib/src/scope.rs#L378-L436) kept sampling across multiple RAM laps at 10 ms/div. With all inputs enabled and 1 kHz compensation on CH4, the native trial returned 50,378 samples per input across 78 reads. All 4,029 complete half-cycles lasted 12 or 13 samples.

WebUSB reads consecutive blocks from the same arm, skipping 16 sample slots once at startup. Ten exported four-input blocks contained 40,960 samples per input. Across all nine joins and the rest of the trace, all 3,275 complete CH4 half-cycles lasted 12 or 13 samples. A periodic signal cannot reveal a loss of exactly whole cycles. The app also checks elapsed time against unread bytes and stops at 95% of RAM capacity rather than assuming a wrapped pointer means no data.
