#!/usr/bin/env bash
set -euo pipefail
mkdir -p references
tmp=$(mktemp -d references/vend_ax.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
curl --fail --location --proto '=https' -o "$tmp/vend_ax.hex" \
    https://raw.githubusercontent.com/ribalda/fx2eeprom/9b36acdcfe1050934f757b9afa8beb6ff0474ddc/vend_ax.hex
printf '%s  %s\n' 7d2942d761595d4f659742fbc8d50ed5ab9d7e65783a87b299c5035933bc1aef "$tmp/vend_ax.hex" | sha256sum --check
objcopy -I ihex -O binary "$tmp/vend_ax.hex" "$tmp/vend_ax.bin"
mv -T "$tmp/vend_ax.bin" references/vend_ax.bin
cargo run --locked --bin eeprom -- check
