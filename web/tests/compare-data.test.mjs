import assert from "node:assert/strict";
import test from "node:test";
import { compareSignals } from "../src/compare-data.ts";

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
	assert.match(
		compareSignals(frame([0, 1]), frame([0, 1]), { ...options, input: 3 })
			.error,
		/channel/,
	);
});
