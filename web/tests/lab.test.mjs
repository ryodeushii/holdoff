import assert from "node:assert/strict";
import test from "node:test";
import {
	FrameStats,
	histogram,
	measureLab,
	testMask,
} from "../src/lab-data.ts";

const cycle = [0, 0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1, 1, 0.75, 0.5, 0.25];
const signal = (first = 0, length = 80) =>
	Float64Array.from(
		{ length },
		(_, i) => cycle[(((i - first) % 16) + 16) % 16],
	);
const frame = (...values) => ({
	name: "Capture",
	channels: values.map((_, i) => i + 1),
	values,
	us: 2,
	triggered: null,
	ranges: values.map(() => 1),
});
const close = (actual, expected) =>
	assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≠ ${expected}`);

test("timing uses interpolated thresholds and same-record rising edges", () => {
	const {
		rise,
		fall,
		high,
		low,
		period,
		risingSlew,
		fallingSlew,
		delay,
		phase,
	} = measureLab(frame(signal(2), signal()), 0, 80, 1, 2);
	close(rise.value, 6.4);
	close(fall.value, 6.4);
	close(risingSlew.value, 0.125);
	close(fallingSlew.value, -0.125);
	close(high.value, 16);
	close(low.value, 16);
	close(period.value, 32);
	close(delay.value, 4);
	close(phase.value, -45);
});

test("one aligned edge yields delay, not phase or period; gaps cannot complete a cycle", () => {
	const one = measureLab(frame(signal(1, 13), signal(0, 13)), 0, 13, 1, 2);
	close(one.delay.value, 2);
	assert.equal(one.period, undefined);
	assert.equal(one.phase, undefined);
	const gapped = signal(0, 16);
	close(measureLab(frame(signal(5, 16), gapped), 0, 16, 1, 2).delay.value, 10);
	gapped[9] = NaN;
	assert.equal(
		measureLab(frame(signal(5, 16), gapped), 0, 16, 1, 2).delay,
		undefined,
	);
	const broken = signal(0, 25);
	broken[12] = NaN;
	assert.equal(measureLab(frame(broken), 0, 25, 1).period, undefined);
	assert.equal(measureLab(frame(signal()), 0, 22, 1).period, undefined);
});

test("rare peaks do not set the upper level, and the gate excludes B", () => {
	const values = signal();
	values[9] = 1.2;
	values[48] = 200;
	const { overshoot } = measureLab(frame(values), 0, 48, 1);
	close(overshoot.value, 20);
});

test("phase and delay are withheld for unrelated periods", () => {
	const other = Float64Array.from(
		{ length: 80 },
		(_, i) => cycle[Math.floor(((i % 20) * 16) / 20)],
	);
	const result = measureLab(frame(signal(), other), 0, 80, 1, 2);
	close(result.period.value, 32);
	assert.equal(result.delay, undefined);
	assert.equal(result.phase, undefined);
});

test("insufficient swing and sub-sample edges are not reported as rise time", () => {
	const small = Float64Array.from(signal(), (v) => v * 0.01);
	assert.deepEqual(
		measureLab(
			{ ...frame(small), raw: new DataView(new ArrayBuffer(80)) },
			0,
			80,
			1,
		),
		{},
	);
	const step = Float64Array.from(signal(), (v) => Number(v >= 0.5));
	const result = measureLab(frame(step), 0, 80, 1);
	assert.equal(result.rise, undefined);
	close(result.period.value, 32);
});

test("mask checks interpolated contact, never passes missing coverage", () => {
	const mask = { startUs: 0.5, endUs: 1.5, minV: 0.5, maxV: 0.75 };
	const capture = frame(Float64Array.of(0, 2, NaN, 0));
	assert.deepEqual(testMask(capture, 0, 4, 1, mask), { state: "fail", hit: 0 });
	assert.equal(testMask(capture, 1, 4, 1, mask).state, "incomplete");
	const late = { ...mask, startUs: 2.5, endUs: 5 };
	assert.equal(testMask(capture, 0, 4, 1, late).state, "incomplete");
	assert.equal(
		testMask(frame(Float64Array.of(0, 0)), 0, 2, 1, mask).state,
		"pass",
	);
	assert.equal(
		testMask(frame(Float64Array.of(0, 0)), 0, 1, 1, mask).state,
		"incomplete",
	);
	assert.equal(testMask(capture, 0, 4, 1, { ...mask, endUs: 5 }).state, "fail");
});

test("bounded frame statistics deduplicate redraws and reset the measurement context", () => {
	const stats = new FrameStats(3);
	const first = frame(signal());
	stats.add(first, "gate A", 1);
	stats.add(first, "gate A", 1);
	stats.add(frame(signal()), "gate A", undefined);
	stats.add(frame(signal()), "gate A", 3);
	stats.add(frame(signal()), "gate A", 5);
	stats.add(first, "gate A", 1);
	assert.deepEqual(
		stats.points.map((row) => row.value),
		[undefined, 3, 5],
	);
	assert.deepEqual(stats.summary(), {
		count: 2,
		min: 3,
		max: 5,
		mean: 4,
		deviation: 1,
	});
	stats.add(first, "gate B", 2);
	assert.deepEqual(
		stats.points.map((row) => row.value),
		[2],
	);
	stats.clear();
	assert.deepEqual(stats.points, []);
});

test("a revisited stored frame has the same identity after decoding again", () => {
	const stats = new FrameStats();
	const record = { ...frame(signal()), name: "Frame 7" };
	stats.add(record, "scope", 1, 1_000);
	stats.add({ ...record }, "scope", 1, 1_000);
	stats.add(record, "other gate", 2, 1_000);
	stats.add({ ...record, name: "Frame 8" }, "other gate", 3, 1_000);
	assert.deepEqual(
		stats.points.map((row) => row.value),
		[2, 3],
	);
});

test("histogram retains endpoints and handles a constant distribution", () => {
	assert.deepEqual(histogram([0, 1, 2, 3], 3)?.counts, [1, 1, 2]);
	assert.deepEqual(histogram([2, 2], 3), { min: 2, max: 2, counts: [2] });
});
