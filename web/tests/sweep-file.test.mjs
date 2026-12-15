import assert from "node:assert/strict";
import test from "node:test";
import { loadSweep, saveSweep } from "../src/sweep-file.ts";

const plan = {
	start: 100,
	end: 1000,
	count: 4,
	dwellMs: 100,
	log: false,
	reference: 2,
	response: 4,
};
const point = {
	hz: 100,
	elapsedMs: 107,
	gainDb: -6,
	phaseDeg: -45,
	referenceVpp: 1,
	responseVpp: 0.5,
};
const record = {
	plan,
	points: [point, { hz: 400, elapsedMs: 109, issue: "Reference clipped" }],
	vpp: 1,
	offset: 0,
};
test("partial sweep playback preserves order and gaps", () =>
	assert.deepEqual(loadSweep(saveSweep(record)), record));
test("replay rejects inconsistent frequency, levels and measurements", () => {
	for (const patch of [
		{ vpp: 9 },
		{ points: [] },
		{ points: [{ ...point, hz: 101 }] },
		{ points: [{ ...point, phaseDeg: 181 }] },
		{ points: [{ ...point, issue: "no signal" }] },
		{ points: [{ hz: 100, elapsedMs: 1, issue: "=1+1" }] },
	])
		assert.throws(() => loadSweep(saveSweep({ ...record, ...patch })));
});
