# Experimental FX2 EEPROM backup

Two 8 KiB reads matched on one 6204BD V1.00 with a 24LC64 at U807. The offline commands do not access USB. The backup command resets the controller and runs third-party firmware in RAM. It does not repair the scope.

## Temporary boot from a backup

`cargo run --locked --bin eeprom -- inspect captures/scope.bin` validates the loading records offline. It skips the eight-byte boot header and checks the reconstructed RAM image against one known SHA-256. It does not validate calibration or prove the firmware is authentic.

Only use the same scope's own backup. Follow the hardware checks below after a fresh power cycle. To start the recovered firmware instead of Vend_Ax, use:

```sh
cargo run --locked --bin eeprom -- boot BUS:DEVICE --load-ram captures/scope.bin
```

The loader reads back each RAM block before releasing reset. It does not write the EEPROM header. Wait for re-enumeration and run the default probe again. A successful upload alone does not confirm startup. Disconnecting power loses the temporary boot.

## Permanent header repair

Only for the [documented failure](hardware.md#boot-header-diagnosis) after a successful RAM boot. This operation uses the running Hantek firmware, not Vend_Ax. Disconnect other USB clients. Keep the original backup in two locations. Use the **new** address after re-enumeration.

```sh
cargo run --locked --bin eeprom -- repair BUS:DEVICE captures/scope.bin
```

This preview reads the full EEPROM twice and requires exact agreement with the backup. It accepts only the known firmware hash, V1.00 identification and damaged header. The proposed bytes `c2 b5 04 de` come from the C2 format and the recovered USB descriptor. The original factory header was not available.

Appending `--write-header ORIGINAL_SHA256` authorizes persistent changes. Use the original backup's 64-digit SHA-256. The utility writes bytes 1–3, verifies the full image, then writes byte 0 last and verifies the entire image twice. It never writes a replacement firmware image. A failed transfer can leave a partial repair. Do not interrupt power, retry blindly or substitute a different backup.

After successful verification, disconnect all USB power and reconnect. Confirm `04b5:6cde` without the loader. Verify acquisition again before relying on the scope.

## Offline preparation

Run from the repository root with curl, sha256sum and GNU binutils installed:

```sh
bash scripts/prepare-eeprom.sh
```

This downloads [Cypress Vend_Ax from a pinned mirror](https://github.com/ribalda/fx2eeprom/blob/9b36acdcfe1050934f757b9afa8beb6ff0474ddc/vend_ax.hex), verifies the HEX file, and converts it to a 3,475-byte RAM image. The Rust utility checks the binary SHA-256 independently. Hashes identify the reviewed version, not its authenticity. The helper is not distributed with this project.

To recheck the helper or compare two existing 8 KiB dumps without opening a device:

```sh
cargo run --locked --bin eeprom -- check
cargo run --locked --bin eeprom -- compare captures/first.bin captures/second.bin
```

## Before using hardware

1. Confirm a **24LC64 with two-byte addressing** from the chip marking or board-specific documentation. A related model is insufficient.
2. Disconnect the probes and generator cables.
3. Disable VM passthrough and close other USB clients for this device.
4. Identify the scope by unplugging and reconnecting it as described in the [probe guide](manual.md#run-the-probe).
5. Wait for the USB address to stabilize. Confirm the current bus and device numbers again.
6. Ensure your user has access to that specific USB node. Do not grant access to all Cypress devices.
7. Create a private output directory with `mkdir -p -m 700 captures`.

If any check fails, stop. The generic `04b4:8613` ID and interface layout cannot identify a particular board. A wrong EEPROM address width can turn an address byte into data.

## Hardware command

Replace `BUS:DEVICE` with the current decimal numbers. Do not use a previous connection's address.

```sh
cargo run --locked --bin eeprom -- backup BUS:DEVICE --load-ram --confirmed-24lc64 captures/scope.bin
```

Power-cycle the scope after success or failure. A failed transfer can leave the processor stopped. Do not retry on a new address without checking the device again.

The utility temporarily claims interface 0 with automatic kernel driver detachment. It writes only FX2 internal RAM and the CPU reset register via `A0`. It verifies RAM before starting the helper. It does not follow a disconnect to a different device.

Vend_Ax itself supports writes. The host checks the helper's large-address flag with `A5` before issuing any EEPROM requests. It uses only `A9` **IN** for EEPROM data. If the controller did not detect large addressing at startup, the tool stops rather than guessing.

The tool compares two complete reads byte for byte. It rejects short transfers, differences, uniform images and `CD`-filled packets. This conservative policy can reject real blank data. A successful comparison shows repeatability, not valid firmware or calibration. Keep the private file and printed SHA-256 together. Discard incomplete files after disk errors.

Sources: [Infineon boot options](https://www.infineon.com/assets/row/public/documents/30/42/infineon-an50963-ez-usb-fx1-fx2lp-boot-options-applicationnotes-en.pdf), [Infineon serial EEPROM reads](https://community.infineon.com/t5/Knowledge-Base-Articles/CY7C68013A-Serial-EEPROM-Read/ta-p/258552), [6254BC protocol notes](https://github.com/DKrepsky/hantek6xx4-lib/blob/bc11c4902b81b7f04facdbda8eeb0443237ee4c8/docs/protocol.md#1-hardware).
