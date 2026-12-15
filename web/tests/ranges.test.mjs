import assert from "node:assert/strict";
import test from "node:test";
import { rangeReadings, rangeResultsCsv } from "../src/range-data.ts";

const samples = Float64Array.of(-3, 0, 3, 8, NaN, 10);

test("adjacent ranges measure only their own finite samples", () => {
	const first = rangeReadings(samples, { start: 0, end: 3 }, 1, "A");
	const next = rangeReadings(samples, { start: 3, end: 6 }, 1, "A");
	assert.equal(first.valid, 3);
	assert.equal(first.mean, 0);
	assert.ok(Math.abs(first.rms - Math.sqrt(6)) < 1e-12);
	assert.equal(first.min, -3);
	assert.equal(first.max, 3);
	assert.equal(next.valid, 2);
	assert.equal(next.mean, 9);
	assert.equal(next.min, 8);
	assert.equal(next.max, 10);
	assert.equal(next.energyJ, undefined);
});

test("power integrates separate finite runs without assuming power in gaps", () => {
	const power = Float64Array.of(2, 4, NaN, -4, -2, Infinity, 100);
	const gate = { start: 0, end: 6 };
	const reading = rangeReadings(power, gate, 2, "W");
	assert.equal(reading.valid, 4);
	assert.equal(reading.energyJ, 0);
	assert.equal(reading.energyCoverageUs, 4);
	const firstPair = rangeReadings(power, { start: 0, end: 2 }, 2, "W");
	assert.ok(Math.abs(firstPair.energyJ - 6e-6) < 1e-15);
	const acrossGap = rangeReadings(power, { start: 1, end: 4 }, 2, "W");
	assert.equal(acrossGap.energyJ, undefined);
});

test("cursor and missing-sample gates export bounds and trace units without invented energy", () => {
	const data = Float64Array.of(9, NaN, NaN, 4);
	const cursor = { start: 3, end: 4, text: '=point, "start"' };
	const missing = { start: 1, end: 3, text: "Missing" };
	const results = [missing, cursor].map((note) => ({
		note,
		traces: [{ label: "M2", unit: "W", ...rangeReadings(data, note, 2, "W") }],
	}));
	assert.deepEqual(rangeResultsCsv(results, 2).split("\r\n"), [
		"name,kind,start_sample,end_sample_exclusive,start_us,end_us_exclusive,trace,unit,valid_samples,missing_samples,mean,rms,min,max,energy_j,energy_coverage_us",
		'"Missing","range",1,3,2,6,"M2","W",0,2,,,,,,0',
		'"\'=point, ""start""","cursor",3,4,6,8,"M2","W",1,0,4,4,4,4,,0',
		"",
	]);
});
