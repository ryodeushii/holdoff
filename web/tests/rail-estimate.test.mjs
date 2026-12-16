import assert from "node:assert/strict";
import test from "node:test";
import { nearBoundary, railEstimate } from "../src/rail-estimate.ts";

for (const high of [false, true]) {
	const edge = high ? 254.6 : 0.5;
	const rail = edge + (high ? 0.02 : -0.02),
		inside = edge + (high ? -0.02 : 0.02);
	const classify = (frames) => railEstimate(frames, high).clipped;
	test(`${high ? "High" : "Low"} rail: require a full batch near threshold and a strict majority on both visits`, () => {
		assert.equal(nearBoundary([rail, rail, inside, inside]), true);
		assert.equal(classify(Array(4).fill(rail)), undefined);
		assert.equal(classify(Array(16).fill(edge)), undefined);
		assert.equal(classify(Array(16).fill(rail).fill(inside, 13)), true);
		assert.equal(classify(Array(16).fill(inside).fill(rail, 13)), false);
		assert.equal(classify(Array(16).fill(rail).fill(inside, 12)), undefined);
		assert.equal(classify(Array(16).fill(rail).fill(inside, 8)), undefined);
		assert.equal(
			classify(
				Array(16)
					.fill(rail)
					.fill(high ? 253 : 2, 15),
			),
			undefined,
		);
		assert.throws(() => classify(Array(15).fill(rail)), /Incomplete/);
	});
}
test("near-threshold median preserves acquisition order and is not pulled by a minority of excursions", () => {
	const means = [0.99, ...Array(13).fill(0.495), 0.97, 0.96];
	const result = railEstimate(means, false);
	assert.equal(result.median, 0.495);
	assert.equal(result.low, 0.495);
	assert.equal(result.upper, 0.495);
	assert.equal(means[0], 0.99);
});
