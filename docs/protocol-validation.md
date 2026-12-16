# Real bus decoder verification

Run this opt-in check from the repository root with Node.js, `curl`, and `unzip`:

```sh
node --test web/tests/real-bus-captures.mjs
```

The tests download six archives from the pinned [sigrok-dumps revision][dumps] to a temporary directory. They verify the SHA-256 digest and sample metadata before decoding. For an offline run, set `SIGROK_DUMPS_DIR` to a local checkout of that revision. Offline runs do not need `curl`. The repository does not redistribute capture files or sigrok reference output. The [capture corpus license][license] releases dumps into the public domain unless noted otherwise.

Each digital probe maps to levels 0 and 1 without padding, resampling, or repairing edges. The tests call the workstation decoders at threshold 0.5. Probe indices below start at zero.

| Bus | Capture and settings | Independently checked results |
| --- | --- | --- |
| UART | [Olimex STM32-H103 USART1 TX][uart-source], probe 0. 115200 baud at 1 MS/s and 230400 baud at 5 MS/s, both 8N1. | The source documents `Hello World!\r\n`; the [115200][uart115] and [230400][uart230] sigrok references show three and four complete messages respectively. The tests require all 42 and 56 bytes, including both final line feeds, without framing errors. |
| SPI | [AVR and CC1101 transceiver][spi-source], 16 MS/s. CLK 1, MOSI 0, MISO 2, CS 5. Mode 0, MSB first, active-low CS. | All 19 MOSI/MISO pairs and their first sampling edges match the [independent sigrok SPI annotations][spi-ref]. |
| I²C | [Dallas DS1307 RTC register read][i2c-source], 500 kS/s. SCL 0, SDA 1. | The test checks the pointer write `68 W: 00`, repeated START, read `68 R: 41 39 68 06 02 02 19 03`, ACKs, final controller NACK and STOP. The [sigrok DS1307 annotations][i2c-ref] independently identify the register values and transaction bounds. |
| Classic CAN | [Microchip MCP2515DM-BM demo board][can-source], probe 2 (digital CAN_RX), 4 MS/s, 125 kbit/s, dominant low. | The first [standard][can-standard] and [extended][can-extended] reference frames must match their SOF/EOF, ID, DLC, complete payload and ACK. The workstation also checks CRC-15 and frame form. Each test decodes a bounded window around the referenced frame. |

## Findings and limits

**Classic CAN traffic:** [the two Microchip checks](../web/tests/real-bus-captures.mjs) require automatic selection of 125 kbit/s as well as a matching manual decode. Synthetic fixtures cover changes, late returns, sampled bits, errors and software event matching. They do not qualify physical CAN acquisition or error-frame handling.

The UART decoder previously dropped the last line feed in both archives. The stop-bit center is captured, but the nominal frame end lies beyond the final sample. The decoder now uses the observed stop decision and clips the row to the capture. A window that ends before the stop decision still cannot produce the byte. Observed gaps inside the frame still invalidate it.

The selected SPI, I²C and Classic CAN captures did not require decoder changes. The separate [200 kS/s RTC capture][i2c-slow] starts with SDA already low and includes simultaneous sampled changes of SCL and SDA. Sigrok can seed the initial pins as high for this trace. The workstation does not infer a START before the first sample or guess the order of unresolved edges. The 500 kS/s check includes an observed START and ordered edges.

This is decoder evidence from public logic-analyzer captures, not a Hantek bench test. It does not qualify analog thresholds, probe loading, channel skew, or maximum usable bus rate. It does not cover UART parity and breaks, SPI modes 1–3, I²C 10-bit addressing or target NACKs, or CAN remote and error frames. CAN FD is outside the Classic CAN decoder's scope.

[dumps]: https://github.com/sigrokproject/sigrok-dumps/tree/0ad13477abc959d37fc9a5acbd23901c371c9c76
[license]: https://github.com/sigrokproject/sigrok-dumps/blob/0ad13477abc959d37fc9a5acbd23901c371c9c76/README#copyright-and-license
[uart-source]: https://github.com/sigrokproject/sigrok-dumps/blob/0ad13477abc959d37fc9a5acbd23901c371c9c76/uart/hello_world/README
[uart115]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/uart/hello_world_8n1_115200.output
[uart230]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/uart/hello_world_8n1_230400.output
[spi-source]: https://github.com/sigrokproject/sigrok-dumps/blob/0ad13477abc959d37fc9a5acbd23901c371c9c76/spi/cc1101/README
[spi-ref]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/spi/cc1101-burst-read.output
[i2c-source]: https://github.com/sigrokproject/sigrok-dumps/blob/0ad13477abc959d37fc9a5acbd23901c371c9c76/i2c/rtc_dallas_ds1307/README
[i2c-ref]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/ds1307/rtc_ds1307_500khz_sqw32khz_mode12h_pm.output
[i2c-slow]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/i2c/test.conf
[can-source]: https://github.com/sigrokproject/sigrok-dumps/blob/0ad13477abc959d37fc9a5acbd23901c371c9c76/can/microchip_mcp2515dm-bm/README
[can-standard]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/can/mcp2515dm-bm-125kbits_msg_222_5bytes.output
[can-extended]: https://github.com/sigrokproject/sigrok-test/blob/fc52cda196a4ee9fa536393dacd58eacde1f0754/decoder/test/can/mcp2515dm-bm-125kbits_extmsg_11223344_7bytes.output
