import assert from "node:assert/strict";
import test from "node:test";
import { points, prepareWave } from "../src/arb.ts";
import { decodeUart } from "../src/decode.ts";
import { decodeChannel } from "../src/decode-channel.ts";
import { validDecoder } from "../src/decoder-view.ts";
import { pulsePattern, uartPattern } from "../src/digital-pattern.ts";

test("idle sync skips a partial packet, keeps an actual bad stop and reacquires after missing samples", () => {
	const view = {
		mode: "uart",
		filter: "",
		settings: {
			uart: "CH3",
			baud: "9600",
			uartThreshold: "0",
			uartSync: "idle",
		},
	};
	assert.equal(validDecoder(view), true);
	assert.equal(
		validDecoder({ ...view, settings: { ...view.settings, uartSync: "auto" } }),
		false,
	);
	const packet = uartPattern("55 A5 3C", 48, true).samples;
	const v = Float64Array.from([
		...packet.slice(400),
		...packet,
		NaN,
		...packet,
		...packet,
	]);
	const frame = {
		data: [v],
		labels: ["CH3"],
		us: (1e6 * 48) / (9600 * points),
	};
	const out = decodeChannel(view, frame);
	const expected = ["0x55", "0xA5", "0x3C · framing error"];
	assert.deepEqual(
		out.rows.map((r) => r.detail),
		[...expected, ...expected],
	);
	assert.ok(out.rows[0].start >= points - 400);
	const packed = uartPattern("55 A5 3C", 32, false).samples;
	assert.deepEqual(
		decodeUart(packed, 0, packed.length, 0, points / 32, Infinity, true),
		[],
	);
});

test("back-to-back UART bytes survive table normalization and a low final stop marks only the last byte", () => {
	for (const bits of [32, 37, 256])
		for (const bad of [false, true]) {
			const wave = uartPattern("00 a5 FF", bits, bad);
			const v = Float64Array.from(prepareWave(wave.name, wave.samples).samples);
			assert.equal(v[0], 1);
			assert.equal(v.at(-1), 1);
			assert.deepEqual(
				decodeUart(v, 0, v.length, 0, points / bits).map((r) => r.detail),
				["0x00", "0xA5", bad ? "0xFF · framing error" : "0xFF"],
			);
		}
});
test("UART reserves idle at both ends and rejects invalid hex and fractional periods", () => {
	for (const [text, n] of [
		["", 12],
		["a", 12],
		["XYZ", 12],
		["11 22", 21],
		["11", 12.5],
		["00", 257],
	])
		assert.throws(() => uartPattern(text, n, false));
	const table = uartPattern("01", 12, false).samples;
	assert.equal(table[Math.round((points * 2.5) / 12)], 1);
	assert.equal(table[Math.round((points * 3.5) / 12)], -1);
});
test("pulse changes remain inside the chosen slot, including the last slot at the repeat seam", () => {
	for (const [effect, width] of [
		["clean", 32],
		["missing", 0],
		["short", 4],
		["runt", 0],
		["extra", 36],
	]) {
		const w = pulsePattern(64, 64, effect);
		const v = prepareWave(w.name, w.samples).samples;
		assert.deepEqual(
			v.slice(0, -64),
			Array.from(pulsePattern(64, 1, "clean").samples.slice(0, -64)),
		);
		assert.equal(v.slice(-64).filter((x) => x > 0).length, width);
		assert.equal(v.at(-1), -1);
		if (effect === "runt") assert.ok(Math.abs(v.at(-64) + 0.2) < 1e-10);
	}
	for (const [n, p] of [
		[1, 1],
		[65, 1],
		[3, 0],
		[4, 5],
		[2, 1.5],
	])
		assert.throws(() => pulsePattern(n, p, "missing"));
});
