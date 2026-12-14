# Hantek 6204BD hardware notes

## First Linux observation

With a 6204BD connected, Linux reported a high-speed `04b4:8613` Cypress FX2 device and no `04b5:6cde` device. The FX2 descriptor had no manufacturer, product or serial string. A disconnect comparison is still needed to associate this device with the scope.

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

Do not write calibration data, EEPROM or FPGA flash. Do not grant broad USB access to generic Cypress devices.
