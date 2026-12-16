import assert from "node:assert/strict";
import test from "node:test";
import { decodeSpi } from "../src/decode.ts";
import { matches } from "../src/events.ts";
import { compensation, missingPulse, spiBursts } from "../src/lesson.ts";
import { load, serialize } from "../src/record.ts";

test("CH4 compensation measures a millisecond and changes only volts with probe factor", () => {
	const a = compensation(),
		b = compensation(10);
	assert.equal(a.rails, 0);
	assert.deepEqual(a.frame.channels, [4]);
	assert.ok(Math.abs((a.second - a.first) * a.frame.us - 1000) < 2);
	assert.equal(a.first, b.first);
	assert.equal(a.second, b.second);
	assert.deepEqual(a.frame.raw, b.frame.raw);
	assert.ok(Math.abs(a.frame.values[0][2048] - 2.048) < 0.002);
	assert.ok(
		Math.abs(b.frame.values[0][2048] - 10 * a.frame.values[0][2048]) < 1e-10,
	);
});
test("overload exercise leaves source intact and remains labeled in saved sessions", () => {
	const a = compensation(1, true);
	assert.ok(a.rails > 1000);
	assert.equal(compensation().rails, 0);
	const saved = serialize(a.frame, {
		first: 0,
		span: 4096,
		cursor: 0,
		shifts: [0, 0, 0, 0, 0],
		math: "",
	});
	const { frame } = load(saved, "clip.json");
	assert.match(frame.setup, /Simulated ADC overload/);
	assert.deepEqual(frame.raw, a.frame.raw);
});

test("the synthetic pulse train has exactly one period outside 90–110 µs", () => {
	const { frame, choices, check } = missingPulse();
	assert.match(frame.name, /Synthetic/);
	assert.deepEqual(
		matches(frame, {
			kind: "period",
			channel: 4,
			level: 1.65,
			slope: "rising",
			minUs: 90,
			maxUs: 110,
		}),
		[{ start: 299, end: 501, detail: "Period 200 µs (above maximum)" }],
	);
	assert.deepEqual(
		choices.map((region) => check(region).correct),
		[false, true, false],
	);
	assert.equal(check({ start: 294, end: 505 }).correct, true);
	assert.equal(check({ start: 100, end: 700 }).correct, false);
	assert.equal(check(undefined).correct, false);
});

test("SPI lesson shows the actual Mode 0 sampling edges in separate CS windows", () => {
	const { frame, bursts } = spiBursts();
	const [sclk, mosi, cs] = frame.values;
	assert.match(frame.name, /Synthetic/);
	assert.deepEqual(frame.channels, [1, 2, 3]);
	assert.deepEqual(
		bursts.map(({ row, bits }) => [row.detail, bits]),
		[
			["MOSI 0xA6", "10100110"],
			["MOSI 0x59", "01011001"],
		],
	);
	assert.equal(frame.us, 0.125);
	const { window, samples } = bursts[0];
	assert.deepEqual(window, { start: 32, end: 272 });
	assert.deepEqual(samples, [56, 80, 104, 128, 152, 176, 200, 224]);
	assert.ok(samples.every((i) => sclk[i - 1] === 0 && sclk[i] === 3.3));
	const decode = (start, end) =>
		decodeSpi(sclk, start, end, 1.65, {
			mosi,
			cs,
			csActiveHigh: false,
			mode: 0,
			lsb: false,
		});
	assert.deepEqual(decode(32, 272), []);
	assert.deepEqual(decode(31, 272), [bursts[0].row]);
	assert.deepEqual(decode(272, 480), []);
	assert.deepEqual(
		decode(0, cs.length),
		bursts.map(({ row }) => row),
	);
});
