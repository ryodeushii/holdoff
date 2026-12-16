import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { estimateCanRate } from "../src/can-traffic.ts";
import { decodeI2c, decodeSpi, decodeUart } from "../src/decode.ts";
import { decodeCan } from "../src/protocol.ts";

// Opt-in: node --test web/tests/real-bus-captures.mjs
// See docs/protocol-validation.md for capture and reference provenance.
const revision = "0ad13477abc959d37fc9a5acbd23901c371c9c76";
const upstream = `https://raw.githubusercontent.com/sigrokproject/sigrok-dumps/${revision}`;
const local = process.env.SIGROK_DUMPS_DIR;
const scratch = local ? undefined : mkdtempSync(join(tmpdir(), "scope-buses-"));
if (scratch) after(() => rmSync(scratch, { recursive: true, force: true }));

function capture(path, sha256, samplerate, members, start = 0, end) {
	const archive = local ? join(local, path) : join(scratch, basename(path));
	if (!local) {
		execFileSync("curl", [
			"--fail",
			"--silent",
			"--show-error",
			"--location",
			"--max-time",
			"15",
			"--output",
			archive,
			`${upstream}/${path}`,
		]);
	}
	assert.equal(
		createHash("sha256").update(readFileSync(archive)).digest("hex"),
		sha256,
		path,
	);
	const metadata = execFileSync("unzip", ["-p", archive, "metadata"], {
		encoding: "utf8",
	});
	assert.match(metadata, /^unitsize\s*=\s*1$/m);
	const [, rate, units] = metadata.match(/^samplerate\s*=\s*(\d+) (kHz|MHz)$/m);
	assert.equal(Number(rate) * (units === "MHz" ? 1e6 : 1e3), samplerate);

	const packed = execFileSync("unzip", ["-p", archive, ...members], {
		maxBuffer: 16 * 1024 * 1024,
	});
	assert.ok(
		start < packed.length && (end === undefined || end <= packed.length),
		path,
	);
	const window = packed.subarray(start, end);
	return (probe) =>
		Float64Array.from(window, (sample) => (sample >> probe) & 1);
}

for (const [baud, samplerate, repeats, sha256] of [
	[
		115200,
		1e6,
		3,
		"e72b96efdb30ef33e1a7a2a4e1bd814cd47d5474b67a1d5adb68d4c5ad47ab24",
	],
	[
		230400,
		5e6,
		4,
		"ff82a3f5d425ae272afadd378db4422c0e7f967829eb0f692337bea8838185f9",
	],
]) {
	test(`UART: STM32 Hello World at ${baud} baud, 8N1`, () => {
		const line = capture(
			`uart/hello_world/8n1/hello_world_8n1_${baud}.sr`,
			sha256,
			samplerate,
			["logic-1-1"],
		)(0);
		const rows = decodeUart(line, 0, line.length, 0.5, samplerate / baud);
		const expected = Array.from("Hello World!\r\n".repeat(repeats), (char) => [
			"UART",
			`0x${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
		]);
		assert.deepEqual(
			rows.map(({ kind, detail }) => [kind, detail]),
			expected,
		);
		assert.equal(rows.at(-1).end, line.length);
	});
}

test("SPI: CC1101 full-duplex transfers, mode 0, active-low CS", () => {
	const probe = capture(
		"spi/cc1101/cc1101-burst-read.sr",
		"e71816cbb60a01ee0e8909a8579ce29fa28e44c281886f0ec8f7acd5879d1e1a",
		16e6,
		["logic-1-1"],
	);
	const clock = probe(1);
	const rows = decodeSpi(clock, 0, clock.length, 0.5, {
		mosi: probe(0),
		miso: probe(2),
		cs: probe(5),
		csActiveHigh: false,
		mode: 0,
		lsb: false,
	});
	// Independent sigrok annotations: first sampling edge, MOSI byte, MISO byte.
	const expected = [
		[67, "FB", "0D"],
		[117, "00", "0D"],
		[250, "BF", "0D"],
		[301, "00", "0A"],
		[402, "FF", "0C"],
		[460, "00", "70"],
		[522, "00", "CC"],
		[585, "00", "AA"],
		[647, "00", "98"],
		[710, "00", "41"],
		[772, "00", "98"],
		[835, "00", "22"],
		[897, "00", "BA"],
		[960, "00", "3F"],
		[1022, "00", "80"],
		[1119, "FF", "02"],
		[1178, "00", "29"],
		[1240, "00", "86"],
		[1333, "3A", "0F"],
	];
	assert.deepEqual(
		rows.map(({ start, kind, detail }) => [start, kind, detail]),
		expected.map(([start, mosi, miso]) => [
			start,
			"SPI",
			`MOSI 0x${mosi} · MISO 0x${miso}`,
		]),
	);
});

test("I²C: DS1307 register-pointer write, repeated START, read and final NACK", () => {
	const probe = capture(
		"i2c/rtc_dallas_ds1307/rtc_ds1307_500khz_sqw32khz_mode12h_pm.sr",
		"bd0ee369a1c8f134b8505fd928700088ee4e3034bb09226bf1e67d81eb438db5",
		500e3,
		["logic-1-1", "logic-1-2", "logic-1-3"],
	);
	const scl = probe(0);
	const rows = decodeI2c(scl, probe(1), 0, scl.length, 0.5);
	assert.deepEqual(
		rows.map(({ kind, detail, fault }) => [kind, detail, fault]),
		[
			["START", "", undefined],
			["Address", "0x68 W · ACK", undefined],
			["Data", "0x00 · ACK", undefined],
			["Repeated START", "", undefined],
			["Address", "0x68 R · ACK", undefined],
			...["41", "39", "68", "06", "02", "02", "19"].map((byte) => [
				"Data",
				`0x${byte} · ACK`,
				undefined,
			]),
			["Data", "0x03 · NACK (read end)", undefined],
			["STOP", "", undefined],
		],
	);
	assert.deepEqual([rows[0].start, rows.at(-1).start], [10, 552]);
});

for (const { suffix, sha256, sof, end, frame } of [
	{
		suffix: "msg_222_5bytes",
		sha256: "033d80cd98bc312f298154a3274442d57b7c6ed9bc7d5ea46554581929e4587b",
		sof: 2377803,
		end: 2380587,
		frame: "Standard ID 0x222 · DLC 5 · 0x00 0x11 0x22 0x33 0x44",
	},
	{
		suffix: "extmsg_11223344_7bytes",
		sha256: "80ab32e2f1247daba2ced33d6c9e4325d281eea9e2191c5f10f8ed820a0d8916",
		sof: 2063052,
		end: 2066988,
		frame:
			"Extended ID 0x11223344 · DLC 7 · 0x00 0x11 0x22 0x33 0x44 0x55 0x66",
	},
]) {
	test(`Classic CAN: MCP2515DM-BM ${suffix} at 125 kbit/s`, () => {
		const samplerate = 4e6;
		const offset = sof - 1024;
		const line = capture(
			`can/microchip_mcp2515dm-bm/mcp2515dm-bm-125kbits_${suffix}.sr`,
			sha256,
			samplerate,
			["logic-1"],
			offset,
			end + 1024,
		)(2);
		const rows = decodeCan(
			line,
			0,
			line.length,
			0.5,
			samplerate / 125000,
			false,
		);
		assert.equal(
			estimateCanRate(line, 1e6 / samplerate, 0.5, false)?.rate,
			125000,
		);
		assert.deepEqual(
			rows.map(({ can, ...row }) => row),
			[
				{
					start: sof - offset,
					end: end - offset,
					kind: "CAN classic",
					detail: `${frame} · CRC OK · ACK`,
				},
			],
		);
		assert.equal(
			rows[0].can.id,
			frame.startsWith("Standard") ? 0x222 : 0x11223344,
		);
		assert.deepEqual(rows[0].can.faults, []);
	});
}
