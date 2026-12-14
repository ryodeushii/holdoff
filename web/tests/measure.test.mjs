import assert from "node:assert/strict";
import test from "node:test";
import { arithmetic, measure } from "../src/measure.ts";

test("B is a point reading, not included in gated statistics", () => {
	const stats = measure(Float64Array.of(9, -1, 1, 7), 1, 3, 0.8);
	assert.deepEqual(stats, {
		a: -1,
		b: 7,
		delta: 8,
		slope: 5,
		min: -1,
		max: 1,
		mean: 0,
		rms: 1,
		deviation: 1,
		peak: 2,
	});
});
test("end of record has no invented B, slope or cycle", () => {
	const result = measure(Float64Array.of(0, 1, 1, 0), 0, 4, 0.8);
	assert.equal(result.mean, 0.5);
	assert.ok(Number.isNaN(result.b));
	assert.ok(Number.isNaN(result.slope));
	assert.equal(result.frequency, undefined);
});
test("idle ADC chatter has an amplitude but no period or duty reading", () => {
	const samples = Float64Array.of(0, 0, 0.017, 0.017, 0, 0, 0.017, 0.017, 0, 0);
	const idle = measure(samples, 0, samples.length, 0.8, 0.05);
	assert.equal(idle.peak, 0.017);
	assert.equal(idle.frequency, undefined);
	assert.equal(idle.duty, undefined);
	assert.equal(
		measure(new Float64Array(4096).fill(0.005), 0, 4096, 0.8).deviation,
		0,
	);
});
test("cycle measurements ignore incomplete leading and trailing periods", () => {
	const result = measure(
		Float64Array.of(4, 4, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 4, 0),
		0,
		14,
		2,
	);
	assert.equal(result.frequency, 125000);
	assert.equal(result.duty, 25);
});
test("aligned math preserves sign, operands and missing ratios", () => {
	const a = Float64Array.of(-1, 4),
		b = Float64Array.of(2, 0);
	for (const [op, expected] of [
		["+", [1, 4]],
		["-", [-3, 4]],
		["*", [-2, 0]],
		["/", [-0.5, NaN]],
	])
		assert.deepEqual([...arithmetic(a, b, op)], expected);
	assert.equal(measure(arithmetic(a, b, "/"), 0, 2, 1).mean, undefined);
	assert.deepEqual([...a], [-1, 4]);
	assert.deepEqual([...b], [2, 0]);
});
