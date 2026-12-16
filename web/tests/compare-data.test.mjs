import assert from "node:assert/strict";
import test from "node:test";
import {
	compareSignals,
	prepareComparison,
	validEnvelope,
} from "../src/compare-data.ts";

const frame = (values, us = 1, sample = 0) => ({
	values: [Float64Array.from(values)],
	channels: [4],
	us,
	triggered: true,
	trigger: { sample },
});
const options = {
	alignment: "start",
	input: 4,
	reference: 4,
	shiftUs: 0,
	tolerance: 0.5,
};
test("physical time resampling excludes gaps and never extrapolates", () => {
	const actual = frame([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	const result = compareSignals(actual, frame([0, 2, NaN, 6, 8], 2), options);
	assert.deepEqual([...result.aligned], [0, 1, 2, NaN, NaN, NaN, 6, 7, 8, NaN]);
	assert.equal(result.compared, 6);
	assert.equal(result.interpolated, true);
	assert.equal(result.failures, 0);
});
test("trigger alignment uses timestamps, positive shift moves saved reference later", () => {
	const a = frame([1, 2, 3, 4, 5, 6], 1, 3),
		b = frame([3, 5], 2, 1);
	const result = compareSignals(a, b, {
		...options,
		alignment: "trigger",
		shiftUs: 1,
	});
	assert.deepEqual([...result.delta], [NaN, NaN, 0, 0, 0, NaN]);
	assert.match(
		compareSignals({ ...a, triggered: false }, b, {
			...options,
			alignment: "trigger",
		}).error,
		/trigger positions/,
	);
});
test("nearest same-slope edges align without matching across missing samples", () => {
	for (const alignment of ["rise", "fall"]) {
		const r = compareSignals(frame([0, 0, 0, 2, 2, 0]), frame([0, 2, 2, 0]), {
			...options,
			alignment,
		});
		assert.equal(r.shift, 2);
		assert.equal(r.rms, 0);
		assert.match(
			compareSignals(frame([0, NaN, 2]), frame([0, 2]), {
				...options,
				alignment,
			}).error,
			/edge/,
		);
	}
});
test("first failure includes sample zero, excludes equality and absent channels", () => {
	const result = compareSignals(
		frame([-1, 0.5, -0.5, 0.75]),
		frame([0, 0, 0, 0]),
		options,
	);
	assert.equal(result.firstFailure, 0);
	assert.equal(result.failures, 2);
	assert.equal(result.peak, 1);
	assert.equal(result.belowAt(0), 0.5);
	assert.equal(result.aboveAt(3), 0.5);
	assert.match(
		compareSignals(frame([0, 1]), frame([0, 1]), { ...options, input: 3 })
			.error,
		/channel/,
	);
});

test("envelope follows the aligned reference clock, interpolates, and clamps", () => {
	const current = frame([100, 100, 1.25, 2.25, 4.5, 5.75, 7, 100], 1, 3);
	const saved = frame([2, 4, 6], 2, 1);
	const settings = {
		...options,
		alignment: "trigger",
		shiftUs: 1,
		tolerance: 0,
		envelope: [
			{ us: 1, below: 0.75, above: 0.25 },
			{ us: 3, below: 0.25, above: 0.75 },
		],
	};
	const aligned = prepareComparison(saved, settings)(current);
	assert.equal(aligned.shift, 2);
	assert.equal(aligned.valueAt(3), 3);
	assert.equal(aligned.aboveAt(4), 0.5);
	assert.equal(aligned.belowAt(2), 0.75);
	assert.equal(aligned.aboveAt(6), 0.75);

	const result = compareSignals(current, saved, settings);
	assert.deepEqual(
		[...result.delta],
		[NaN, NaN, -0.75, -0.75, 0.5, 0.75, 1, NaN],
	);
	assert.equal(result.compared, 5);
	assert.equal(result.interpolated, true);
	assert.equal(result.failures, 1);
	assert.equal(result.firstFailure, 6);
	assert.equal(result.belowAt(4), 0.5);
	assert.equal(result.aboveAt(2), 0.25);
});

test("negative shift brings intermediate reference knots earlier", () => {
	const result = compareSignals(frame([1, 1, 1]), frame([0, 0, 0, 0, 0]), {
		...options,
		shiftUs: -1,
		envelope: [
			{ us: 0, below: 0, above: 0.25 },
			{ us: 2, below: 0, above: 1 },
			{ us: 4, below: 0, above: 0.5 },
		],
	});
	assert.deepEqual(
		[result.aboveAt(0), result.aboveAt(1), result.aboveAt(2)],
		[0.625, 1, 0.75],
	);
	assert.equal(result.firstFailure, 0);
	assert.equal(result.failures, 2);
});

test("endpoint roundoff does not turn an exact limit into a violation", () => {
	const result = compareSignals(
		frame([0, 0, 0, 0.5], 0.3),
		frame([0, 0, 0, 0], 0.3),
		{
			...options,
			envelope: [
				{ us: 0, below: 0, above: 0 },
				{ us: 0.9, below: 0, above: 0.5 },
			],
		},
	);
	assert.equal(result.aboveAt(3), 0.5);
	assert.equal(result.failures, 0);
});

test("envelope counts asymmetric violations without counting gaps", () => {
	const result = compareSignals(
		frame([NaN, 9, -0.25, 0.25, 0.75, 9]),
		frame([0, NaN, 0, 0, 0, NaN]),
		{
			...options,
			envelope: [
				{ us: 0, below: 0.125, above: 0.5 },
				{ us: 5, below: 0.125, above: 0.5 },
			],
		},
	);
	assert.equal(result.compared, 3);
	assert.equal(result.failures, 2);
	assert.equal(result.firstFailure, 2);
	assert.equal(result.peak, 0.75);
});

test("envelope validation enforces size, exact fields, and reference time bounds", () => {
	const point = (us) => ({ us, below: 0, above: 0.25 });
	const first = point(0);
	const lastUs = 3 * 0.3;
	assert.equal(validEnvelope(undefined, lastUs), true);
	assert.equal(validEnvelope([first, point(0.9)], lastUs), true);
	const sixtyFour = Array.from({ length: 64 }, (_, i) => point(i));
	assert.equal(validEnvelope(sixtyFour, 64), true);
	assert.equal(validEnvelope([...sixtyFour, point(64)], 64), false);
	for (const invalid of [
		null,
		[first],
		Array(2),
		[point(0.8), first],
		[first, point(0)],
		[point(-0.1), first],
		[first, point(0.900001)],
		[point(lastUs), point(0.9)],
		[first, point(NaN)],
		[first, { ...point(0.6), extra: 0 }],
		[first, { us: 0.6, below: 0 }],
		[first, { ...point(0.6), above: Infinity }],
		[first, { ...point(0.6), below: -0.1 }],
		[first, { ...point(0.6), above: "0.5" }],
	]) {
		assert.equal(validEnvelope(invalid, lastUs), false);
	}
	assert.match(
		compareSignals(frame([0, 0]), frame([0, 0]), {
			...options,
			envelope: [first, point(2)],
		}).error,
		/within the reference trace/,
	);
});
