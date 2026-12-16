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
});

test("time measurements use Lab interpolation, not the rounded selection boundaries", () => {
	const frame = capture([
		0, 0, 0, 0.25, 1, 1, 1, 1, 0.25, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1,
	]);
	const gate = { channel: 1, start: 2, end: 22, metric: "period" };
	const period = measureGate(frame, gate);
	const duty = measureGate(frame, { ...gate, metric: "duty" });
	const lab = measureLab(frame, gate.start, gate.end, gate.channel);

	assert.deepEqual(
		period.rows.map(({ start, end }) => [start, end]),
		[[4, 20]],
	);
	close(period.rows[0].value, 97 / 3);
	close(duty.rows[0].value, 2600 / 97);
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
		for (const metric of ["period", "duty"]) {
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
