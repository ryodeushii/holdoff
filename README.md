# Holdoff

[![CI](https://github.com/ryodeushii/holdoff/actions/workflows/ci.yml/badge.svg)](https://github.com/ryodeushii/holdoff/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An oscilloscope workstation for the Hantek 6204BD that runs in the browser. It drives the scope over WebUSB from Chromium on Linux, with no vendor software, local daemon or server. Rust command-line tools cover USB discovery and recovery.

Independent of Hantek and of the OpenHantek projects.

[![Holdoff measuring a recorded 1 kHz compensation signal](docs/screenshots/measure.webp)](docs/screenshots/measure.webp)

**[Open the app](https://ryodeushii.github.io/holdoff/)** · [Manual](docs/manual.md) · [Hardware notes](docs/hardware.md) · [Roadmap](PRODUCT.md)

> [!WARNING]
> Use it only with a 6204BD on PCB V1.00 with FPGA E005. The app checks the board family, PCB revision and FPGA version and stops when they differ, but sibling models can report the same values and are untested. Do not force a 6022 driver onto a 6204BD: one of its commands can overwrite the boot header. See [the evidence](docs/hardware.md#boot-header-diagnosis).

## What it does

- **Capture.** Four inputs up to 1 GS/s, with edge, pulse and video triggers, Auto, Normal, Single and roll acquisition, and Autoset with a preview.
- **Measure.** Readings beside the plot in engineering units, cursors, gated measurements with statistics, pass/fail masks and automated tests over history.
- **Find events.** Software conditions for edges, pulse widths, runts, timeouts, sequences and logic, plus contact bounce and analog settling analysis.
- **Decode.** UART, SPI, I²C and Classic CAN, with two decoders on one timeline and search by byte, ID or fault.
- **Analyze.** FFT with markers and harmonics, a waterfall, noise density and histogram, XY, math channels and power measurements.
- **Generate.** The built-in generator with arbitrary waveforms, bursts, stepped sine sweeps for gain and phase, and square-wave switching sweeps.
- **Record and replay.** Rolling history, recordings on disk, and sessions that reopen with the original samples and view. Exports to CSV, JSON, NumPy, SVG and PNG.
- **Work anywhere.** Mouse, keyboard and touch tablets, with pinch zoom on the plots. The app installs for offline use.

Samples stay in the browser or in files you export. Nothing is uploaded.

## Screenshots

| Two inputs with readings | FFT | SPI decode |
| --- | --- | --- |
| [![Bench view with two inputs and the readings panel](docs/screenshots/bench.webp)](docs/screenshots/bench.webp) | [![FFT of a 1 kHz sine with measurements](docs/screenshots/fft.webp)](docs/screenshots/fft.webp) | [![SPI decoder beside three logic traces](docs/screenshots/spi.webp)](docs/screenshots/spi.webp) |

The first image shows a signal recorded from a 6204BD. The other three use the built-in synthetic examples.

## Try it without a scope

Open the app and choose an example on the welcome screen: a recorded pulse, a synthetic two-input demo, a missing-pulse exercise or an SPI burst to decode. The examples never ask for USB access. **File → Open capture** loads saved sessions and CSV files.

## Use it with a scope

You need a Chromium-based browser and a 6204BD with PCB V1.00 and FPGA E005. Testing so far has been on Linux.

1. Give your user access to the USB device. The driver project this app builds on ships a [udev rule](https://github.com/DKrepsky/hantek6xx4-lib) for the scope's USB ID.
2. Close other scope software and connect the scope.
3. Open the app and choose **Check connection**. Select the DSO device when the browser asks. This step only reads the board identity and calibration markers.
4. Connect a ×1 probe from the compensation output to CH4 and choose **Run**.

Run starts acquisition, never the generator. Generator output and sweeps start only from their own buttons, and each says when it turns output on. The [manual](docs/manual.md#web-oscilloscope) covers every control.

## Build from source

Install stable Rust, `libusb` with its development headers, `pkg-config`, Node 24 or newer and pnpm. The web build runs Cargo to generate protocol tables from the pinned driver.

```sh
cd web
pnpm install --frozen-lockfile
pnpm dev        # local app on http://localhost:5173
pnpm build      # static files in web/dist/
```

WebUSB needs localhost or HTTPS. `pnpm check` and `pnpm test` run the lint and the test suite; neither needs hardware.

### Command-line tools

```sh
cargo run --locked                      # list candidate USB devices, read-only
cargo run --locked --bin loopback -- …  # generator loopback capture
```

The default command claims no interface and uploads no firmware. The [manual](docs/manual.md#run-the-probe) explains each tool, and [EEPROM recovery](docs/eeprom.md) documents the backup and header-repair utility.

## Safety and limits

- **Voltages are estimates.** Readings use a board profile, not a traceable calibration. See the [qualification notes](docs/qualification.md).
- **One tested model.** Other models share the USB ID, and some may report the same board identity. Only the 6204BD has been tested.
- **Scope calibration writes.** A local build can save zero offsets to the scope after a backup, a review and a typed confirmation. The hosted app omits this: restoring from a backup has not been exercised on hardware.
- **No firmware writes** from the browser.

## Documentation

| Document | Contents |
| --- | --- |
| [Manual](docs/manual.md) | Every control in the web app, and the command-line tools |
| [Hardware notes](docs/hardware.md) | Bench evidence, protocol observations and measurements |
| [Qualification](docs/qualification.md) | Voltage scaling, calibration and what remains unverified |
| [EEPROM recovery](docs/eeprom.md) | Backing up the 24LC64 and repairing a boot header |
| [Protocol validation](docs/protocol-validation.md) | Decoder checks against public captures |
| [Roadmap](PRODUCT.md) | Product goals and release priorities |
| [Field research](docs/feature-research.md) | What comparable instruments do |
| [SwitchLab](docs/switchlab.md) | Switch bounce comparison and debounce replay |
| [References](docs/references.md) | Vendor packages and the upstream driver |

## License

[MIT](LICENSE). Bundled fonts and the upstream driver keep their own licenses; see the [third-party notices](web/public/THIRD-PARTY-NOTICES.txt). The project may move to GPL-3.0-or-later if supporting another device requires GPL code.
