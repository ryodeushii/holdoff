# open-hantek-6204bd

A Rust project for using the Hantek 6204BD USB oscilloscope on Linux. Independent of Hantek.

**Current status: USB discovery only.** The program lists candidate devices, alternate settings and endpoints. It does not claim an interface, upload firmware, change settings or acquire samples.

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
