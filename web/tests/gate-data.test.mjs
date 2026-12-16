import assert from "node:assert/strict";
import test from "node:test";
import { gatesCsv, measureGate } from "../src/gate-data.ts";
import { measureLab } from "../src/lab-data.ts";

function capture(...inputs) {
	return {
		name: "Capture",
		channels: inputs.map((_, i) => i + 1),
		values: inputs.map((input) => Float64Array.from(input)),
		us: 2,
		triggered: null,
		ranges: inputs.map(() => 1),
	};
}

const close = (actual, expected) =>
	assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≠ ${expected}`);

function brokenMiddleFixture() {
	const burst = Array.from({ length: 56 }, (_, i) =>
		i % 16 >= 4 && i % 16 < 12 ? 1 : 0,
	);
	burst[26] = NaN;
	return capture([...burst, 99, 3, NaN, -4, 99]);
}

test("independent raw gates resolve two cycles, retain the broken middle, and export coverage", () => {
	const frame = brokenMiddleFixture();
	const period = { channel: 1, start: 0, end: 56, metric: "period" };
	const rms = { channel: 1, start: 57, end: 60, metric: "rms" };
	const timing = measureGate(frame, period);
	const voltage = measureGate(frame, rms);

	assert.equal(timing.valid, 55);
	assert.equal(timing.value, 32);
	assert.deepEqual(
		timing.rows.map(({ start, end, value }) => [start, end, value]),
		[
			[4, 20, 32],
			[20, 36, undefined],
			[36, 52, 32],
		],
	);
	assert.match(timing.rows[1].reason, /gap/i);
	assert.equal(voltage.valid, 2);
	close(voltage.value, Math.sqrt(25 / 2));
	assert.deepEqual(voltage.rows, []);

	const [header, ...lines] = gatesCsv([timing, voltage], frame.us)
		.trimEnd()
		.split("\r\n");
	const fields = header.split(",");
	const rows = lines.map((line) =>
		Object.fromEntries(
			line
				.split(",")
				.map((value, i) => [fields[i], value.replace(/^"|"$/g, "")]),
		),
	);
	assert.deepEqual(
		rows.map((row) => [
			row.gate_index,
			row.observation_index,
			row.start_sample,
			row.end_sample_exclusive,
			row.start_us,
			row.end_us_exclusive,
			row.unit,
			row.status,
			row.value,
			row.gate_valid_samples,
			row.gate_missing_samples,
		]),
		[
			["1", "1", "4", "20", "8", "40", "µs", "resolved", "32", "55", "1"],
			["1", "2", "20", "36", "40", "72", "µs", "unresolved", "", "55", "1"],
			["1", "3", "36", "52", "72", "104", "µs", "resolved", "32", "55", "1"],
			[
				"2",
				"",
				"57",
				"60",
				"114",
				"120",
				"V",
				"resolved",
				String(voltage.value),
				"2",
				"1",
			],
		],
	);
	assert.deepEqual(
		rows.map((row) => [row.channel, row.trace_label, row.trace_context]),
		Array.from({ length: 4 }, () => ["1", "Raw CH1", ""]),
	);
});

test("time measurements use Lab interpolation, not the rounded selection boundaries", () => {
	const frame = capture([
		0, 0, 0, 0.25, 1, 1, 1, 1, 0.25, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1,
	]);
	const gate = { channel: 1, start: 2, end: 22, metric: "period" };
	const period = measureGate(frame, gate);
	const duty = measureGate(frame, { ...gate, metric: "duty" });
	const high = measureGate(frame, { ...gate, metric: "high" });
	const low = measureGate(frame, { ...gate, metric: "low" });
	const lab = measureLab(frame, gate.start, gate.end, gate.channel);

	assert.deepEqual(
		period.rows.map(({ start, end }) => [start, end]),
		[[4, 20]],
	);
	close(period.rows[0].value, 97 / 3);
	close(duty.rows[0].value, 2600 / 97);
	close(high.value, 26 / 3);
	close(low.value, 71 / 3);
	close(period.value, lab.period.value);
	close(duty.value, lab.duty.value);
	assert.equal(measureGate(frame, { ...gate, end: 20 }).value, undefined);
});

test("a half-cycle shorter than two samples cannot resolve period or duty", () => {
	for (const values of [
		[0, 0, 0, 1, 0, 0, 0, 1, 1],
		[0, 0, 0, 1, 1, 1, 0, 1, 1],
	]) {
		const frame = capture(values);
		for (const metric of ["period", "duty", "frequency", "high", "low"]) {
			const result = measureGate(frame, {
				channel: 1,
				start: 0,
				end: 9,
				metric,
			});
			assert.equal(result.value, undefined);
			assert.equal(result.rows.length, 1);
			assert.equal(result.rows[0].value, undefined);
			assert.match(result.rows[0].reason, /short/i);
		}
	}
});

test("unavailable inputs and invalid bounds do not silently substitute another range", () => {
	const frame = capture([NaN, Infinity, -Infinity, 0, 1e308, -1e308]);
	const gate = { channel: 1, start: 0, end: 6, metric: "rms" };
	for (const overrides of [
		{ channel: 4 },
		{ start: 0.5 },
		{ start: -1 },
		{ start: 3, end: 3 },
		{ end: 7 },
		{ end: 3 },
	]) {
		const result = measureGate(frame, { ...gate, ...overrides });
		assert.equal(result.value, undefined);
		assert.equal(result.valid, 0);
		assert.ok(result.reason);
	}
	const result = measureGate(frame, gate);
	assert.equal(result.valid, 3);
	close(result.value / 1e308, Math.sqrt(2 / 3));
	assert.equal(measureGate(frame, { ...gate, start: 3, end: 4 }).value, 0);
});

test("named traces use their own samples and units for all amplitude metrics", () => {
	const frame = capture([50, 50, 50, 50, 50, 50, 50]);
	const traces = {
		labels: ["CH1", "M"],
		units: ["A", "V²"],
		values: [
			Float64Array.of(0, 3, 5, NaN, 7, 9, 0),
			Float64Array.of(99, -3, NaN, 1, 5, -3, -99),
		],
		context: '{"math":"CH1 * CH1"}',
	};
	const gate = { channel: "M", start: 1, end: 6 };
	for (const [metric, expected, sample] of [
		["mean", 0, undefined],
		["rms", Math.sqrt(11), undefined],
		["min", -3, 1],
		["max", 5, 4],
		["vpp", 8, undefined],
		["stdev", Math.sqrt(11), undefined],
	]) {
		const result = measureGate(frame, { ...gate, metric }, traces);
		assert.equal(result.label, "M");
		assert.equal(result.unit, "V²");
		assert.equal(result.valid, 4);
		close(result.value, expected);
		assert.equal(result.sample, sample);
		assert.deepEqual(result.rows, []);
	}
	const displayed = measureGate(
		frame,
		{ ...gate, channel: "CH1", metric: "max" },
		traces,
	);
	assert.equal(displayed.label, "Display CH1");
	assert.equal(displayed.unit, "A");
	assert.equal(displayed.value, 9);
	assert.equal(displayed.sample, 5);

	for (const result of [
		measureGate(frame, { ...gate, channel: "CH1", metric: "rms" }),
		measureGate(frame, { ...gate, channel: "CH4", metric: "rms" }, traces),
		measureGate(frame, { ...gate, channel: "M2", metric: "rms" }, traces),
	]) {
		assert.equal(result.valid, 0);
		assert.equal(result.value, undefined);
		assert.match(result.reason, /trace.*not available/i);
	}
});

test("timing measurements on a derived trace preserve gaps and use full cycles", () => {
	const frame = capture(Array.from({ length: 56 }, () => 99));
	const values = Float64Array.from({ length: 56 }, (_, i) =>
		i % 16 >= 4 && i % 16 < 10 ? -1e-10 : -2e-10,
	);
	values[25] = NaN;
	const traces = {
		labels: ["M2"],
		units: ["V²"],
		values: [values],
		context: '{"math":"CH1 / CH2"}',
	};
	const gate = { channel: "M2", start: 0, end: 56 };
	for (const [metric, unit, expected] of [
		["high", "µs", 12],
		["low", "µs", 20],
		["frequency", "Hz", 31250],
	]) {
		const result = measureGate(frame, { ...gate, metric }, traces);
		assert.equal(result.valid, 55);
		assert.equal(result.unit, unit);
		close(result.value, expected);
		assert.deepEqual(
			result.rows.map(({ start, end }) => [start, end]),
			[
				[4, 20],
				[20, 36],
				[36, 52],
			],
		);
		close(result.rows[0].value, expected);
		assert.equal(result.rows[1].value, undefined);
		assert.match(result.rows[1].reason, /gap/i);
		close(result.rows[2].value, expected);
	}
});

test("gate frequency uses elapsed cycle time rather than averaging rates", () => {
	const frame = capture(
		Array.from({ length: 44 }, (_, i) =>
			(i >= 4 && i < 10) || (i >= 16 && i < 22) || (i >= 36 && i < 42) ? 1 : 0,
		),
	);
	const result = measureGate(frame, {
		channel: 1,
		start: 0,
		end: 44,
		metric: "frequency",
	});
	close(result.rows[0].value, 1e6 / 24);
	close(result.rows[1].value, 1e6 / 40);
	close(result.value, 31250);
	close(result.value, measureLab(frame, 0, 44, 1).frequency.value);
});

test("statistics stay finite for large samples when the result is representable", () => {
	const frame = capture([1e308, -1e308, -Infinity]);
	const gate = { channel: 1, start: 0, end: 3 };
	assert.equal(measureGate(frame, { ...gate, metric: "mean" }).value, 0);
	assert.equal(measureGate(frame, { ...gate, metric: "stdev" }).value, 1e308);
	const vpp = measureGate(frame, { ...gate, metric: "vpp" });
	assert.equal(vpp.valid, 2);
	assert.equal(vpp.value, undefined);
	assert.match(vpp.reason, /representable/i);

	const offset = 2 ** 500;
	const step = offset * Number.EPSILON;
	const positive = capture([offset, offset + step]);
	const stdev = measureGate(positive, { ...gate, end: 2, metric: "stdev" });
	close(stdev.value / step, 0.5);
});

test("CSV distinguishes display and math provenance and links extrema to samples", () => {
	const frame = brokenMiddleFixture();
	const traces = {
		labels: ["CH1", "M3"],
		units: ["A", "ratio"],
		values: [frame.values[0], frame.values[0]],
		context: '{"math":"CH1 / CH2","processing":"AC"}',
	};
	const display = measureGate(
		frame,
		{ channel: "CH1", start: 56, end: 61, metric: "min" },
		traces,
	);
	const math = measureGate(
		frame,
		{ channel: "M3", start: 0, end: 56, metric: "high" },
		traces,
	);
	const [header, displayRow, mathFirst, mathGap, mathLast] = gatesCsv(
		[display, math],
		frame.us,
	)
		.trimEnd()
		.split("\r\n");
	assert.match(header, /,trace_label,trace_context,sample$/);
	assert.match(displayRow, /^1,,(?:"CH1"|CH1),/);
	assert.ok(
		displayRow.endsWith(
			'"Display CH1","{""math"":""CH1 / CH2"",""processing"":""AC""}",59',
		),
	);
	assert.match(mathFirst, /^2,1,(?:"M3"|M3),/);
	assert.ok(
		mathFirst.endsWith(
			'"M3","{""math"":""CH1 / CH2"",""processing"":""AC""}",',
		),
	);
	assert.ok(mathGap.endsWith('"M3",,'));
	assert.ok(mathLast.endsWith('"M3",,'));
});
