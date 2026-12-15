import assert from "node:assert/strict";
import test from "node:test";
import {
	FrameStats,
	histogram,
	measureLab,
	measurementCsv,
	testMask,
	trendAxis,
	trendRows,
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

const reading = (value, count = 1) => ({ value, count });

test("bounded frame statistics deduplicate redraws and reset the measurement context", () => {
	const stats = new FrameStats(3);
	const first = frame(signal());
	stats.add(first, "gate A", reading(10));
	stats.add(first, "gate A", reading(10));
	stats.add(frame(signal()), "gate A", undefined);
	stats.add(frame(signal()), "gate A", reading(3));
	stats.add(frame(signal()), "gate A", reading(5));
	stats.add(first, "gate A", reading(10));
	assert.deepEqual(
		stats.points.map((row) => [row.ordinal, row.value]),
		[
			[2, undefined],
			[3, 3],
			[4, 5],
		],
	);
	const { count, min, max, mean, deviation } = stats.summary("period");
	assert.deepEqual(
		[count, min.value, max.value, mean, deviation],
		[2, 3, 5, 4, 1],
	);
	stats.add(first, "gate B", reading(2));
	assert.deepEqual(
		stats.points.map((row) => [row.ordinal, row.value]),
		[[1, 2]],
	);
	stats.clear();
	assert.equal(stats.summary("period"), undefined);
});

test("a revisited stored frame has the same identity after decoding again", () => {
	const stats = new FrameStats();
	const record = { ...frame(signal()), name: "Frame 7" };
	stats.add(record, "scope", reading(1), 1_000);
	stats.add({ ...record }, "scope", reading(1), 1_000);
	stats.add(record, "other gate", reading(2), 1_000);
	stats.add({ ...record, name: "Frame 8" }, "other gate", reading(3), 1_000);
	assert.deepEqual(
		stats.points.map((row) => row.value),
		[2, 3],
	);
});

test("trend evidence retains extreme frame identities and event counts beside unresolved estimates", () => {
	const stats = new FrameStats();
	for (const [i, value] of [
		2,
		undefined,
		2,
		2,
		2,
		8,
		2,
		8,
		2,
		2,
		2,
	].entries()) {
		const name = i === 5 ? '=frame, "6"' : `Frame ${i + 1}`;
		stats.add(
			{ ...frame(signal()), name },
			"gate",
			value === undefined ? undefined : reading(value, i + 1),
			(10 - i) * 1_000,
		);
	}
	const summary = stats.summary("period");
	assert.deepEqual([summary.min.ordinal, summary.max.ordinal], [1, 6]);
	assert.deepEqual(
		[...summary.outliers].map(({ ordinal }) => ordinal),
		[6, 8],
	);
	const csv = measurementCsv(trendRows(stats.points, "period", "µs", summary));
	assert.ok(
		csv.includes(
			`"trend","period",,"µs",,2,"Frame 2","1970-01-01T00:00:09.000Z","Unresolved"\r\n`,
		),
	);
	assert.ok(
		csv.includes(
			`"trend","period",8,"µs",6,6,"'=frame, ""6""","1970-01-01T00:00:05.000Z","Maximum; Outlier"\r\n`,
		),
	);
	assert.ok(
		csv.includes(
			`"trend","period",8,"µs",8,8,"Frame 8","1970-01-01T00:00:03.000Z","Outlier"\r\n`,
		),
	);
});

test("trend axes use elapsed capture time regardless of replay order, or observed ordinals without distinct times", () => {
	const stats = new FrameStats();
	stats.add(frame(signal()), "gate", reading(4), 3000);
	stats.add(frame(signal()), "gate", reading(7), 2200);
	stats.add(frame(signal()), "gate", undefined, 1000);
	assert.deepEqual(trendAxis(stats.points), {
		origin: 1000,
		first: 0,
		last: 2,
	});
	stats.add(frame(signal()), "gate", reading(3));
	assert.deepEqual(trendAxis(stats.points), { first: 1, last: 4 });

	stats.clear();
	stats.add(frame(signal()), "gate", reading(4), 3000);
	stats.add(
		{ ...frame(signal()), name: "Other frame" },
		"gate",
		reading(7),
		3000,
	);
	assert.deepEqual(trendAxis(stats.points), { first: 1, last: 2 });
});

test("trend outliers need enough resolved estimates and exclude wrapped phase", () => {
	const stats = new FrameStats();
	for (const value of [-179, -179, 179]) {
		stats.add(frame(signal()), "gate", reading(value));
	}
	assert.equal(stats.summary("period").outliers.size, 0);
	for (const value of [-179, -179, -179]) {
		stats.add(frame(signal()), "gate", reading(value));
	}
	assert.equal(stats.summary("period").outliers.size, 1);
	assert.equal(stats.summary("phase").outliers.size, 0);
	assert.equal(stats.summary("phase").max.ordinal, 3);
});

test("histogram retains endpoints and handles a constant distribution", () => {
	assert.deepEqual(histogram([0, 1, 2, 3], 3)?.counts, [1, 1, 2]);
	assert.deepEqual(histogram([2, 2], 3), { min: 2, max: 2, counts: [2] });
});
