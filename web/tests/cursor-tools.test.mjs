import assert from "node:assert/strict";
import test from "node:test";
import { shiftGroup, timeGate } from "../src/cursor-tools.ts";
import { demo, load, serialize } from "../src/record.ts";

test("gates round to nearest sample and only B may equal record end", () => {
	assert.deepEqual(timeGate("800 ns", "3.2768 ms", 0.8, 4096), {
		start: 1,
		end: 4096,
	});
	assert.deepEqual(timeGate("1.2 µs", "", 0.8, 4096), {
		start: 2,
		end: undefined,
	});
	assert.deepEqual(timeGate("0.001s", "1001", 0.8, 4096), {
		start: 1250,
		end: 1251,
	});
	for (const pair of [
		["1", "1.1"],
		["100", "99"],
		["3276.8", ""],
		[".1", "4ms"],
		["-1", "1"],
		["4 Hz", ""],
	])
		assert.throws(() => timeGate(...pair, 0.8, 4096));
});
test("linked movement preserves spacing and inactive traces with in-place keyboard edits", () => {
	const base = [-0.25, 0.75, 0, 0, 0];
	shiftGroup(base, base, -1, 0.5, 2);
	assert.deepEqual(base, [0, 1, 0, 0, 0]);
	shiftGroup(base, base, 1, -0.5, 2);
	assert.deepEqual(base, [0, 0.5, 0, 0, 0]);
});
test("math cursors survive replay but cannot be restored without math", () => {
	const frame = demo(),
		view = {
			first: 0,
			span: 4096,
			cursor: 0,
			shifts: [0, 0, 0, 0, 0],
			math: "0-1",
			voltage: { channel: "M", y1: -0.1, y2: 1, locked: true },
		};
	assert.deepEqual(
		load(serialize(frame, view), "math").view.voltage,
		view.voltage,
	);
	assert.throws(() => load(serialize(frame, { ...view, math: "" }), "orphan"));
});
