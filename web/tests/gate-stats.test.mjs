import assert from "node:assert/strict";
import test from "node:test";
import { GateStats, gateHistoryLimit } from "../src/gate-stats.ts";

test("gate statistics count each displayed capture once and exclude unresolved values", () => {
	const stats = new GateStats();
	const first = {};
	stats.add(first, "V", 2, "capture A");
	stats.add(first, "V", 200);
	stats.add({}, "V", 200, "capture A");
	stats.add({}, "V", undefined);
	stats.add({}, "V", 8);
	assert.deepEqual(stats.summary(), {
		total: 3,
		resolved: 2,
		min: 2,
		max: 8,
		mean: 5,
		deviation: 3,
	});
});

test("gate statistics roll over on displayed frames, including unresolved ones", () => {
	const stats = new GateStats();
	stats.add({}, "V", 1000);
	for (let i = 0; i < gateHistoryLimit - 1; i++) stats.add({}, "V", 3);
	stats.add({}, "V", undefined);
	assert.deepEqual(stats.summary(), {
		total: gateHistoryLimit,
		resolved: gateHistoryLimit - 1,
		min: 3,
		max: 3,
		mean: 3,
		deviation: 0,
	});
});

test("large derived values can have a finite mean and population deviation", () => {
	const stats = new GateStats();
	stats.add({}, "derived ratio", -Number.MAX_VALUE);
	stats.add({}, "derived ratio", Number.MAX_VALUE);
	assert.deepEqual(stats.summary(), {
		total: 2,
		resolved: 2,
		min: -Number.MAX_VALUE,
		max: Number.MAX_VALUE,
		mean: 0,
		deviation: Number.MAX_VALUE,
	});
});

test("frame statistics preserve a small spread on a large baseline", () => {
	const stats = new GateStats();
	stats.add({}, "derived ratio", 1e15);
	stats.add({}, "derived ratio", 1e15 + 2);
	const { mean, deviation } = stats.summary();
	assert.equal(mean, 1e15 + 1);
	assert.equal(deviation, 1);
});

test("reset skips the currently displayed capture but a new scope can measure it", () => {
	const stats = new GateStats();
	const frame = {};
	stats.add({}, "raw V", 5);
	stats.add(frame, "raw V", 9, "capture A");
	stats.reset(frame, "capture A");
	stats.add(frame, "raw V", 9);
	stats.add({}, "raw V", 9, "capture A");
	assert.deepEqual(stats.summary(), { total: 0, resolved: 0 });

	stats.add({}, "raw V", 7);
	stats.add(frame, "display A", 1, "capture A");
	assert.deepEqual(stats.summary(), {
		total: 1,
		resolved: 1,
		min: 1,
		max: 1,
		mean: 1,
		deviation: 0,
	});
});
