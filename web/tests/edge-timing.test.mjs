import assert from "node:assert/strict";
import test from "node:test";
import {
	displayTiming,
	edgeTiming,
	nearestCrossing,
} from "../src/edge-timing.ts";
import { plotMetadata } from "../src/plot-export-data.ts";

const frame = {
	name: "CH4 edge",
	us: 0.002,
	channels: [3, 4],
	values: [Float64Array.of(0, 0, 0, 0, 0), Float64Array.of(0, 2, 2, 0, 0)],
	ranges: [1, 1],
	triggered: true,
	trigger: { channel: 4, level: 0.5, falling: false, sample: 2 },
};

test("measured threshold comes from the recorded channel and slope, not its midpoint", () => {
	assert.deepEqual(edgeTiming(frame), { sample: 0.25, offsetUs: -0.0035 });
	assert.deepEqual(
		edgeTiming({ ...frame, trigger: { ...frame.trigger, falling: true } }),
		{ sample: 2.75, offsetUs: 0.0015 },
	);
	const result = plotMetadata(
		frame,
		{ first: 0, span: 5, cursor: 2, math: "" },
		{ interval: "5 pts", channels: [], processing: "" },
	);
	assert.match(
		result.details.join(" "),
		/nominal T 0.004 µs.*Nearest recorded crossing 0.0005 µs · edge − T -3.5 ns · sample interval 2 ns/,
	);
});
test("displayed edge offsets use the sample interval for an interpolated crossing", () => {
	const capture = { ...frame, trigger: { ...frame.trigger, level: 0.4 } };
	assert.equal(
		displayTiming(edgeTiming(capture).offsetUs, capture.us),
		"−4 ns",
	);
});
test("selects by interpolated distance and takes earlier edge on a tie", () => {
	const v = Float64Array.of(0, 2, 0, 2, 0, 2);
	assert.equal(nearestCrossing(v, 3.5, 1, false), 2.5);
	assert.equal(nearestCrossing(v, 3.6, 1, false), 4.5);
	assert.equal(nearestCrossing(v, 0, 1, false), 0.5);
	assert.equal(nearestCrossing(v, 5, 1, false), 4.5);
});
test("no inferred crossing across gaps, missing inputs, auto, pulse or video records", () => {
	assert.equal(
		nearestCrossing(Float64Array.of(0, NaN, 2), 1, 1, false),
		undefined,
	);
	assert.equal(edgeTiming({ ...frame, channels: [1, 2] }), undefined);
	assert.equal(edgeTiming({ ...frame, triggered: false }), undefined);
	for (const kind of ["pulse", "video"])
		assert.equal(
			edgeTiming({ ...frame, acquisition: { settings: { mode: { kind } } } }),
			undefined,
		);
});
