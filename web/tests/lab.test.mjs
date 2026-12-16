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
		periodJitter,
		cycleToCycle,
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
	assert.deepEqual(periodJitter, { value: 0, count: 4 });
	assert.deepEqual(cycleToCycle, { value: 0, count: 3 });
	close(delay.value, 4);
	close(phase.value, -45);
});

test("one aligned edge yields delay, not phase or period; gaps cannot complete a cycle", () => {
	const one = measureLab(frame(signal(1, 13), signal(0, 13)), 0, 13, 1, 2);
	close(one.delay.value, 2);
	assert.equal(one.period, undefined);
	assert.equal(one.frequency, undefined);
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

test("a fall followed by a rise explains missing high width and cycle measurements", () => {
	const values = Float64Array.from({ length: 1243 }, (_, i) => {
		if (i < 300 || i >= 904) return 1;
		if (i < 304) return 1 - (i - 299) / 4;
		if (i < 900) return 0;
		return (i - 899) / 4;
	});
	const capture = { ...frame(values), us: 0.8 };
	const missing = {};
	const readings = measureLab(capture, 0, values.length, 1, undefined, missing);

	assert.equal(readings.rise.count, 1);
	assert.equal(readings.fall.count, 1);
	assert.equal(readings.low.count, 1);
	assert.deepEqual(missing, {
		high: "high-pulse",
		duty: "cycle",
		period: "cycle",
		frequency: "cycle",
		periodJitter: "two-periods",
		cycleToCycle: "adjacent-periods",
		overshoot: "high-pulse",
		phase: "reference",
		delay: "reference",
	});

	const stats = new FrameStats();
	for (let i = 0; i < 90; i++) {
		const observed = { ...capture };
		const reasons = {};
		const estimates = measureLab(
			observed,
			0,
			values.length,
			1,
			undefined,
			reasons,
		);
		stats.add(observed, "gate", estimates, undefined, reasons);
	}
	assert.equal(stats.points.length, 90);
	assert.equal(stats.summary(), undefined);
	assert.equal(stats.points[89].missing.period, "cycle");
	stats.select("low");
	assert.equal(stats.summary().count, 90);
});

test("phase and delay distinguish missing evidence from isolated or unstable alignment", () => {
	const one = frame(signal(1, 13), signal(0, 13));
	const missing = {};
	const readings = measureLab(one, 0, 13, 1, 2, missing);
	assert.equal(readings.delay.value, 2);
	assert.equal(missing.delay, undefined);
	assert.equal(missing.phase, "reference-cycles");

	const flat = {};
	measureLab(frame(signal(), new Float64Array(80)), 0, 80, 1, 2, flat);
	assert.equal(flat.phase, "reference-levels");
	assert.equal(flat.delay, "reference-levels");

	const different = Float64Array.from({ length: 80 }, (_, i) =>
		i % 20 < 10 ? 0 : 1,
	);
	const unstable = {};
	measureLab(frame(signal(), different), 0, 80, 1, 2, unstable);
	assert.equal(unstable.phase, "reference-periods");
	assert.equal(unstable.delay, "reference-periods");
});

test("an unresolved edge and an unsettled plateau give different recovery hints", () => {
	const sharp = {};
	const edge = Float64Array.of(0, 0, 0, 1, 1, 1);
	measureLab(frame(edge), 0, edge.length, 1, undefined, sharp);
	assert.equal(sharp.rise, "rise");
	assert.equal(sharp.risingSlew, "rise");

	const plateau = Float64Array.of(0, 0, 0, 0, 1, 1, 0, 0, 0, 0);
	const unsettled = {};
	const readings = measureLab(
		frame(plateau),
		0,
		plateau.length,
		1,
		undefined,
		unsettled,
	);
	assert.equal(readings.high.count, 1);
	assert.equal(unsettled.high, undefined);
	assert.equal(unsettled.overshoot, "high-settling");
});

test("amplitude and settled excursions use robust levels inside the gate", () => {
	const values = signal();
	values[9] = 1.2;
	values[17] = -0.3;
	values[48] = 200;
	const { amplitude, overshoot, undershoot } = measureLab(
		frame(values),
		0,
		48,
		1,
	);
	close(amplitude.value, 1);
	assert.equal(amplitude.count, 1);
	close(overshoot.value, 20);
	assert.equal(overshoot.count, 2);
	close(undershoot.value, 30);
	assert.equal(undershoot.count, 2);
});

const pulseTrain = (...cycles) =>
	cycles.flatMap(([high, period]) => [
		...Array(high).fill(1),
		...Array(period - high).fill(0),
	]);
const baseline = [0, 0, 0, 0];
const finalRise = [1, 1, 1, 1];

test("frequency weights complete periods by elapsed time and excludes gaps", () => {
	const values = Float64Array.of(
		...baseline,
		...pulseTrain([4, 8]),
		...finalRise,
		NaN,
		...baseline,
		...pulseTrain([6, 12]),
		...finalRise,
	);
	const { frequency, duty } = measureLab(frame(values), 0, values.length, 1);
	assert.deepEqual(frequency, { value: 50000, count: 2 });
	assert.deepEqual(duty, { value: 50, count: 2 });
});
test("duty and period variation use complete cycles, not partial pulses", () => {
	const values = Float64Array.of(
		...baseline,
		...pulseTrain([4, 8], [6, 10], [7, 14]),
		...finalRise,
	);
	const { duty, periodJitter, cycleToCycle } = measureLab(
		frame(values),
		0,
		values.length,
		1,
	);
	close(duty.value, 160 / 3);
	assert.equal(duty.count, 3);
	close(periodJitter.value, (2 * Math.sqrt(56)) / 3);
	assert.equal(periodJitter.count, 3);
	assert.deepEqual(cycleToCycle, { value: 8, count: 2 });
});

test("period jitter can use intact cycles from both sides of a gap without comparing them as adjacent", () => {
	const beforeGap = [...baseline, ...pulseTrain([4, 8]), ...finalRise];
	const values = Float64Array.of(
		...beforeGap,
		NaN,
		...baseline,
		...pulseTrain([7, 14]),
		...finalRise,
	);
	const capture = frame(values);
	const separated = measureLab(capture, 0, values.length, 1);
	assert.deepEqual(separated.duty, { value: 50, count: 2 });
	assert.deepEqual(separated.periodJitter, { value: 6, count: 2 });
	assert.equal(separated.cycleToCycle, undefined);
	const one = measureLab(capture, 0, beforeGap.length, 1);
	assert.deepEqual(one.duty, { value: 50, count: 1 });
	assert.equal(one.periodJitter, undefined);
	assert.equal(one.cycleToCycle, undefined);
});

test("cycle-to-cycle jitter does not skip an unresolved pulse to make a pair", () => {
	const values = Float64Array.of(
		...baseline,
		...pulseTrain([4, 8], [1, 8], [7, 14]),
		...finalRise,
	);
	const { periodJitter, cycleToCycle } = measureLab(
		frame(values),
		0,
		values.length,
		1,
	);
	assert.deepEqual(periodJitter, { value: 6, count: 2 });
	assert.equal(cycleToCycle, undefined);
});

test("a gate with too few valid samples gives a different remedy than an unresolved swing", () => {
	const missing = {};
	const sparse = Float64Array.of(0, NaN, 1, NaN, NaN, 0);
	measureLab(frame(sparse), 0, sparse.length, 1, undefined, missing);
	assert.equal(missing.amplitude, "samples");
	const flat = new Float64Array(6);
	measureLab(frame(flat), 0, flat.length, 1, undefined, missing);
	assert.equal(missing.amplitude, "levels");
	const reference = new Float64Array(80).fill(NaN);
	reference[10] = 0;
	reference[14] = 1;
	measureLab(frame(signal(), reference), 0, 80, 1, 2, missing);
	assert.equal(missing.delay, "reference-samples");
});

test("partial and unsettled pulses leave advanced timing and excursion readings unresolved", () => {
	const values = Float64Array.of(0, 0, 0, 1, 1, 0, 0, NaN, 0, 0, 0, 1, 1);
	const reading = measureLab(frame(values), 0, values.length, 1);
	assert.deepEqual(reading.amplitude, { value: 1, count: 1 });
	for (const key of ["duty", "periodJitter", "cycleToCycle", "undershoot"])
		assert.equal(reading[key], undefined);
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

test("amplitude does not drift with plateau duration, but a voltage change is retained", () => {
	const stats = new FrameStats();
	stats.select("amplitude");
	for (const n of [500, 700, 1400, 2000, 2100]) {
		const capture = frame(
			Float64Array.from({ length: 4096 }, (_, i) => (i < n ? 0.01 : 2.13)),
		);
		stats.add(capture, "unchanged", measureLab(capture, 0, 4096, 1));
	}
	assert.equal(stats.summary().deviation, 0);
	assert.equal(stats.summary().outliers.size, 0);
	const changed = frame(
		Float64Array.from({ length: 4096 }, (_, i) => (i < 500 ? 0.01 : 2.15)),
	);
	stats.add(changed, "unchanged", measureLab(changed, 0, 4096, 1));
	assert.deepEqual(
		[...stats.summary().outliers].map((p) => p.ordinal),
		[6],
	);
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

const reading = (value, count = 1) => ({
	period: { value, count },
	phase: { value, count },
});

test("bounded frame statistics deduplicate redraws and reset the measurement context", () => {
	const stats = new FrameStats(3);
	const first = frame(signal());
	stats.add(first, "gate A", reading(10));
	stats.add(first, "gate A", reading(10));
	stats.add(frame(signal()), "gate A", {});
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
	const { count, min, max, mean, deviation } = stats.summary();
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
	assert.equal(stats.summary(), undefined);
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
			value === undefined ? {} : reading(value, i + 1),
			(10 - i) * 1_000,
		);
	}
	const summary = stats.summary();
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
	stats.add(frame(signal()), "gate", {}, 1000);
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
	assert.equal(stats.summary().outliers.size, 0);
	for (const value of [-179, -179, -179]) {
		stats.add(frame(signal()), "gate", reading(value));
	}
	assert.equal(stats.summary().outliers.size, 1);
	stats.select("phase");
	assert.equal(stats.summary().outliers.size, 0);
	assert.equal(stats.summary().max.ordinal, 3);
});

test("switching metrics preserves the gated window and skips unresolved frames per metric", () => {
	const stats = new FrameStats(4);
	for (const [i, v] of [1, 3, 7, 9].entries()) {
		stats.add(frame(signal()), "scope", {
			period: { value: v, count: 3 },
			...(i === 1 ? { rise: { value: 0.25, count: 4 } } : {}),
		});
	}
	const p = stats.summary().percentiles;
	close(p.p05, 1.3);
	close(p.median, 5);
	close(p.p95, 8.7);
	stats.select("rise");
	assert.equal(stats.summary().count, 1);
	assert.equal(stats.summary().min.ordinal, 2);
	assert.deepEqual(
		stats.points.map((p) => p.value),
		[undefined, 0.25, undefined, undefined],
	);
	stats.select("period");
	assert.equal(stats.summary().count, 4);
	stats.add(frame(signal()), "new gate", {});
	assert.equal(stats.summary(), undefined);
});

test("phase across the wrap uses circular statistics and opposing phases have no mean", () => {
	const stats = new FrameStats();
	stats.select("phase");
	for (const value of [-179, 179])
		stats.add(frame(signal()), "wrapped", reading(value));
	close(Math.abs(stats.summary().mean), 180);
	assert.ok(Math.abs(stats.summary().deviation - 1) < 0.001);
	assert.equal(stats.summary().percentiles, undefined);
	for (const value of [-90, 90])
		stats.add(frame(signal()), "opposite", reading(value));
	assert.equal(stats.summary().mean, undefined);
	assert.equal(stats.summary().deviation, undefined);
});

test("histogram retains endpoints and handles a constant distribution", () => {
	assert.deepEqual(histogram([0, 1, 2, 3], 3)?.counts, [1, 1, 2]);
	assert.deepEqual(histogram([2, 2], 3), { min: 2, max: 2, counts: [2] });
});
