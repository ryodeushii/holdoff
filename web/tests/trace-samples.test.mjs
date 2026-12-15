import assert from "node:assert/strict";
import test from "node:test";
import { snapSample, tracePath } from "../src/trace-samples.ts";

test("compressed trace retains extrema in time order and breaks at missing samples", () => {
	const points = [];
	const samples = Float64Array.of(0, 1, 7, 2, -9, 3, NaN, 4, 0);
	tracePath(
		{
			beginPath() {},
			stroke() {},
			moveTo(_, v) {
				points.push(["start", v]);
			},
			lineTo(_, v) {
				points.push(v);
			},
		},
		samples,
		0,
		samples.length,
		0,
		1,
		(x) => x,
	);
	assert.deepEqual(points, [["start", 0], 7, -9, 3, ["start", 4], 0]);
});
test("snap ignores crossings across gaps and outside the visible interval", () => {
	const s = Float64Array.of(-1, 1, -1, NaN, 1, -1, 2, -1);
	assert.equal(snapSample(s, "rise", 4, 2, 8), 6);
	assert.equal(snapSample(s, "rise", 4, 2, 6), 4);
	assert.equal(snapSample(s, "fall", 4, 2, 8), 5);
	assert.equal(snapSample(s, "peak", 4, 2, 8), 6);
});
