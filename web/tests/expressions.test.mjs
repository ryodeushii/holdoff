import assert from "node:assert/strict";
import test from "node:test";
import { evaluate, previewExpression } from "../src/expressions.ts";

function record(channels, samples, us = 1) {
	return {
		name: "Expression test",
		us,
		channels,
		values: samples.map((values) => Float64Array.from(values)),
		triggered: false,
		ranges: channels.map(() => 1),
	};
}

function check(text, frame, unit, expected, reference) {
	const result = evaluate(text, frame, reference);
	assert.equal(result.unit, unit);
	assert.equal(result.values.length, expected.length);
	for (const [i, value] of result.values.entries()) {
		if (Number.isNaN(expected[i]))
			assert.ok(Number.isNaN(value), `${text}: sample ${i}`);
		else
			assert.ok(
				Math.abs(value - expected[i]) < 1e-10,
				`${text}: sample ${i}: ${value}`,
			);
	}
}

const twoChannels = record(
	[2, 1],
	[
		[1, 0, NaN, 2],
		[4, -2, 6, 8],
	],
);

test("channel identifiers are independent of frame order and units cancel algebraically", () => {
	check("-(CH1 - CH2) * 2", twoChannels, "V", [-6, 4, NaN, -12]);
	check("abs(CH1) + 500mV", twoChannels, "V", [4.5, 2.5, 6.5, 8.5]);
	check("CH1 * CH2", twoChannels, "V²", [4, 0, NaN, 16]);
	check("CH1 / CH2", twoChannels, "", [4, NaN, NaN, 4]);
	check("CH1 / 0.1Ω", twoChannels, "A", [40, -20, 60, 80]);
	check("CH1 * CH2 / 2Ω", twoChannels, "W", [2, 0, NaN, 8]);
});

test("engineering literals round once after scaling to SI", () => {
	const frame = record([1], [[0]]);
	for (const [text, unit, expected] of [
		["1.1nV", "V", 1.1e-9],
		["4k7Ω", "Ω", 4700],
		["4R7", "Ω", 4.7],
		["R47", "Ω", 0.47],
		["2n2 F", "F", 2.2e-9],
		["1e309 mV", "V", 1e306],
		["1e-325 TV", "V", 1e-313],
		["5e-324 V", "V", Number.MIN_VALUE],
	]) {
		const result = evaluate(text, frame);
		assert.equal(result.unit, unit, text);
		assert.equal(result.values[0], expected, text);
	}
});

test("explicit compound units propagate dimensions without filling gaps", () => {
	check("CH1 / 500[mV/A]", twoChannels, "A", [8, -4, 12, 16]);
	check("CH1 * CH2 + 1[V^2]", twoChannels, "V²", [5, 1, NaN, 17]);
	check("1[V²/(A·s)]", twoChannels, "V²/(A·s)", [1, 1, 1, 1]);
	check("lowpass(CH1, 100[1/s])", record([1], [[0, 4, NaN, 3]], 1000), "V", [
		0,
		1.866047635635587,
		NaN,
		3,
	]);
});

test("malformed units and unrepresentable engineering literals fail closed", () => {
	for (const text of [
		"1e500 mV",
		"1e-500 TV",
		"CH1 / 1[__proto__]",
		"CH1 / 1[V^999]",
		"CH1 / 1[V^2.5]",
		"CH1 / 1[V/]",
		"CH1 / 1[((V^12)^12)^12]",
		"CH1 / 4k7mΩ",
	]) {
		const result = previewExpression(text, twoChannels);
		assert.ok(result.error, text);
		assert.ok(result.values.every(Number.isNaN), text);
	}
});

test("reference subtraction preserves gaps and uses channel identity", () => {
	const reference = [
		Float64Array.of(10, 20, 30, 40),
		Float64Array.of(3, -3, 5),
	];
	check("CH1 - REF1", twoChannels, "V", [1, 1, 1, NaN], reference);
	check("CH2 - REF2", twoChannels, "V", [-9, -20, NaN, -38], reference);
	check("CH1 - REF1", twoChannels, "V", [NaN, NaN, NaN, NaN]);
	check("CH1 - CH4", twoChannels, "V", [NaN, NaN, NaN, NaN]);
});

test("calculus uses seconds and restarts at gaps", () => {
	const frame = record([1], [[2, 4, 8, NaN, 2, 8]], 1000);
	check("integrate(CH1)", frame, "V·s", [0, 0.003, 0.009, NaN, 0, 0.005]);
	check("diff(CH1)", frame, "V/s", [NaN, 2000, 4000, NaN, NaN, 6000]);
});

test("shunt power integrates in joules and restarts after missing samples", () => {
	const frame = record(
		[3, 4],
		[
			[0.1, 0.2, NaN, -0.1, -0.1],
			[2, 4, 1, 1, 1],
		],
		1000,
	);
	check("integrate(CH4 * (CH3 / 0.1Ω)) + 1mJ", frame, "J", [
		0.001,
		0.006,
		NaN,
		0.001,
		0,
	]);
});
test("filters reset history and keep constant sections constant", () => {
	const frame = record([1], [[0, 4, NaN, 3, 3]], 1000);
	check("lowpass(CH1, 100Hz)", frame, "V", [0, 1.866047635635587, NaN, 3, 3]);
	check("highpass(CH1, 100Hz)", frame, "V", [0, 2.133952364364413, NaN, 0, 0]);
});

test("fractional delay interpolates only between adjacent valid samples", () => {
	const frame = record([2], [[2, 4, NaN, 8, 10]], 0.04);
	check("delay(CH2, 20ns)", frame, "V", [NaN, 3, NaN, NaN, 9]);
	check("delay(CH2, -40ns)", frame, "V", [4, NaN, 8, 10, NaN]);
	check("delay(CH2, -20ns)", frame, "V", [3, NaN, NaN, 9, NaN]);
	check("delay(CH2 * 2, 20ns)", frame, "V", [NaN, 6, NaN, NaN, 18]);
	check("delay(CH2 * 2, -20ns)", frame, "V", [6, NaN, NaN, 18, NaN]);
});

test("deskew can align a delayed channel without extrapolating or filling gaps", () => {
	const frame = record(
		[1, 2],
		[
			[2, 4, 6, 8, 10],
			[0, 2, 4, NaN, 8],
		],
		0.04,
	);
	check("CH1 - delay(CH2, -40ns)", frame, "V", [0, 0, NaN, 0, NaN]);
	check("delay(CH2, 40ns)", frame, "V", [NaN, 0, 2, 4, NaN]);
	check("delay(CH2, 0s)", frame, "V", [0, 2, 4, NaN, 8]);
	assert.deepEqual([...frame.values[1]], [0, 2, 4, NaN, 8]);
});

test("RMS uses complete trailing windows and retains the input unit", () => {
	const frame = record([1], [[-3, 4, 0, Infinity, -6, 8, 0, 0]]);
	check("rms(CH1 / 1Ω, 2us)", frame, "A", [
		NaN,
		Math.sqrt(12.5),
		Math.sqrt(8),
		NaN,
		NaN,
		Math.sqrt(50),
		Math.sqrt(32),
		0,
	]);
	check("RMS(CH1, 2.5us)", frame, "V", [
		NaN,
		NaN,
		Math.sqrt(25 / 3),
		NaN,
		NaN,
		NaN,
		Math.sqrt(100 / 3),
		Math.sqrt(64 / 3),
	]);
	check("rms(CH1, 500ns)", frame, "V", [3, 4, 0, NaN, 6, 8, 0, 0]);
	assert.deepEqual([...frame.values[0]], [-3, 4, 0, Infinity, -6, 8, 0, 0]);
});

test("RMS handles large and tiny finite samples without letting old peaks leak", () => {
	const max = Number.MAX_VALUE;
	const min = Number.MIN_VALUE;
	const frame = record([1], [[max, max, 3, 4, min, min]]);
	const { values } = evaluate("rms(CH1, 2us)", frame);
	assert.ok(Number.isNaN(values[0]));
	assert.equal(values[1], max);
	assert.ok(Math.abs(values[2] / max - Math.SQRT1_2) < 1e-15);
	assert.ok(Math.abs(values[3] - Math.sqrt(12.5)) < 1e-15);
	assert.ok(Math.abs(values[4] - Math.sqrt(8)) < 1e-15);
	assert.equal(values[5], min);
});

test("RMS rejects invalid windows and respects shorter references", () => {
	const frame = record([1], [[0, 0, 0, 0]], 0.04);
	for (const text of [
		"rms(CH1)",
		"rms(CH1, CH1 * 1[s/V])",
		"rms(CH1, 2)",
		"rms(CH1, 2Hz)",
		"rms(CH1, 0s)",
		"rms(CH1, -40ns)",
		"rms(CH1, 161ns)",
	]) {
		const result = previewExpression(text, frame);
		assert.match(result.error ?? "", /RMS window/, text);
		assert.ok(result.values.every(Number.isNaN), text);
	}
	check("rms(CH1, 160ns)", frame, "V", [NaN, NaN, NaN, 0]);
	check(
		"rms(REF1, 80ns)",
		frame,
		"V",
		[NaN, 3, Math.sqrt(17), NaN],
		[Float64Array.of(3, -3, 5)],
	);
	const missing = previewExpression("rms(CH2, 80ns)", frame);
	assert.equal(missing.missing, "CH2");
	assert.ok(missing.values.every(Number.isNaN));

	const invalidTiming = previewExpression("rms(CH1, 80ns)", {
		...frame,
		us: 0,
	});
	assert.match(invalidTiming.error ?? "", /sample interval/);
	assert.ok(invalidTiming.values.every(Number.isNaN));
});

test("invalid formulas fail closed and do not poison other evaluations", () => {
	for (const text of [
		"CH1 + 1s",
		"CH1 +",
		"CH1 CH2",
		"CH1#",
		"CH5",
		"lowpass(CH1, CH2)",
		"lowpass(CH1, 0Hz)",
		"lowpass(CH1, 1MHz)",
		"delay(CH1, 1V)",
		"integrate(CH1, 1s)",
		"(CH1).constructor",
		`${"(".repeat(130)}CH1${")".repeat(130)}`,
		`${"+".repeat(97)}CH1`,
	]) {
		check(text, twoChannels, "", [NaN, NaN, NaN, NaN]);
	}
	check("CH1", twoChannels, "V", [4, -2, 6, 8]);
	assert.deepEqual([...twoChannels.values[0]], [1, 0, NaN, 2]);
});

test("nested operations preserve finite runs without changing source samples", () => {
	const frame = record([1], [[-1, -3, Infinity, -2, -5]], 1000);
	check("diff(invert(CH1) + abs(CH1))", frame, "V/s", [
		NaN,
		4000,
		NaN,
		NaN,
		6000,
	]);
	check("abs(CH1)", frame, "V", [1, 3, NaN, 2, 5]);
	assert.deepEqual([...frame.values[0]], [-1, -3, Infinity, -2, -5]);
});
