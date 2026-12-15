import assert from "node:assert/strict";
import test from "node:test";
import { compensation } from "../src/lesson.ts";
import { load, serialize } from "../src/record.ts";

test("CH4 compensation measures a millisecond and changes only volts with probe factor", () => {
	const a = compensation(),
		b = compensation(10);
	assert.equal(a.rails, 0);
	assert.deepEqual(a.frame.channels, [4]);
	assert.ok(Math.abs((a.second - a.first) * a.frame.us - 1000) < 2);
	assert.equal(a.first, b.first);
	assert.equal(a.second, b.second);
	assert.deepEqual(a.frame.raw, b.frame.raw);
	assert.ok(Math.abs(a.frame.values[0][2048] - 2.119) < 0.002);
	assert.ok(
		Math.abs(b.frame.values[0][2048] - 10 * a.frame.values[0][2048]) < 1e-10,
	);
});
test("overload exercise leaves source intact and remains labeled in saved sessions", () => {
	const a = compensation(1, true);
	assert.ok(a.rails > 1000);
	assert.equal(compensation().rails, 0);
	const saved = serialize(a.frame, {
		first: 0,
		span: 4096,
		cursor: 0,
		shifts: [0, 0, 0, 0, 0],
		math: "",
	});
	const { frame } = load(saved, "clip.json");
	assert.match(frame.setup, /Simulated ADC overload/);
	assert.deepEqual(frame.raw, a.frame.raw);
});
