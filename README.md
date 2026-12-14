# open-hantek-6204bd

A Rust project for using the Hantek 6204BD USB oscilloscope on Linux. Independent of Hantek.

The default probe only lists USB candidates, alternate settings and endpoints. It does not claim an interface or upload firmware. A separate experimental loopback command uses [hantek6xx4-lib](https://github.com/DKrepsky/hantek6xx4-lib) for acquisition.

The [recovery utility](docs/eeprom.md) can back up a 24LC64, boot a recognized firmware image in RAM and preview a narrowly scoped header repair. Only the explicit `repair --write-header` path intentionally writes EEPROM. Do not use it on an unidentified device.

**Compatibility warning:** Do not force a 6022 driver to operate this 6204BD. A sampling command on the 6022 collides with a firmware operation that can overwrite the 6204BD boot header. See [the evidence](docs/hardware.md#boot-header-diagnosis).

## Workstation plans

The [browser-first workstation proposal](PRODUCT.md) covers the planned interface, Rust core and WebUSB trial. The [feature research](docs/feature-research.md) links user reports to proposed behavior and acceptance checks. Neither document describes a released GUI.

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

## WebUSB connection trial

Use the running 6204BD only, with other scope software closed. From `web/`, run `pnpm install --frozen-lockfile` and `pnpm dev` (Node 24 or newer). Open the local URL in Chromium, click **Check connection** and select the DSO device. The trial claims interface 0, checks the board and calibration markers, then closes the handle. It does not reset the FPGA, capture waveforms, enable output or change EEPROM. The board family and revision alone do not prove the model.

For a native comparison, run `cargo run --locked --bin usb-latency -- BUS:DEVICE` from the repository root using the address from the probe. Both paths time 20 consecutive 71-byte identity reads after one warm-up. These are control-transfer round trips, not waveform throughput. Neither path prints serial numbers. Run `pnpm check`, `pnpm test` and `pnpm build` in `web/` for the browser checks.

### Live CH3 and CH4

Use only the tested V1.00 / E005 6204BD. Disconnect unrelated circuits. Connect the compensation output to CH4 with a ×1 probe and leave the generator off. **Run live** resets acquisition and configures the ADC, clock, ranges and CH4 rising trigger. CH3 reads the idle generator when connected. Neither live path programs the generator. **Stop** ends the run and retains the last trace. If a transfer fails, reconnect before retrying.

`pnpm dev`, `pnpm test` and `pnpm build` use Cargo to generate the fixed browser profile offline. The browser reads the unit's own calibration. The viewer plots 4,096 samples/channel at 800 ns/sample. The center line is the nominal trigger position. Voltages use the driver's estimated scale, not an absolute calibration.

Run `cargo run --locked --bin dual -- BUS:DEVICE` separately for 100 native captures at the same settings. Compare against a full 100-frame window in Chromium. Latency runs from arm to completed readback. Display skips count records replaced before paint, not missed trigger events. Acquisition is discontinuous; the number of events between frames is unknown.

On the repaired V1.00 unit, the first 100 triggered frames measured 46.12 frames/s natively (median 21.62 ms, p95 22.02 ms) and 44.7 frames/s in headed Chromium (median 22.3 ms, p95 22.9 ms). Chromium stopped after 409 complete frames with no display skips reported through frame 400. Both showed 2.195 Vpp on CH4 and 0.017 Vpp on idle CH3. This short run tests the fixed profile, not maximum bulk throughput or continuous coverage.

### Workstation layout studies

Open `/concepts.html` on the same local server and choose a CH3 + CH4 loopback CSV from the 1 kHz sine and compensation test. This offline viewer keeps the file in the tab and makes no USB calls. Switch between Bench, Timeline and Compare with `1`, `2`, `3`.

Tap or click to place the time cursor. Drag its line or use the arrow keys to move it. Drag elsewhere on the waveform to measure a region, then drag either purple handle to adjust it. The selection includes its first sample and excludes the end boundary. Peak-to-peak, RMS and mean stay pinned to that region across zoom and pan. **Clear** or Escape returns to visible-range measurements. Scroll or use the zoom buttons to zoom. Choose **Pan** for touch panning, or hold Shift while dragging.

Drag the channel labels at the left of the plot to move traces independently. Double-click a label to reset it, or use **Reset Y** for all traces. Display shifts never affect measured values. The math menu applies `+`, `−`, `×` or `÷` to aligned CH3 and CH4 samples. Division by zero leaves a gap.

Drag A or B to resize a selection. **Lock Δt** slides both together. The table shows readings at A and B, their difference and average slope per millisecond. At the end of the record, B has no sample and reads `—`. The reciprocal interval is distinct from frequency, which uses complete rising-edge cycles at the local midpoint. Duty uses those same cycles. Both are estimates for periodic signals, not evidence that a noisy signal is periodic.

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
