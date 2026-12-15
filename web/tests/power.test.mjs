import assert from "node:assert/strict";
import test from "node:test";
import { previewExpression } from "../src/expressions.ts";
import {
	analyzePower,
	powerCsv,
	powerFormulas,
	preparePower,
} from "../src/power-data.ts";

const circuit = {
	voltage: 4,
	high: 3,
	low: 0,
	ohms: 1,
	reversed: false,
};

function frame(voltage, high, us = 1e6) {
	return {
		name: "Power test",
		us,
		channels: [4, 3],
		values: [Float64Array.from(voltage), Float64Array.from(high)],
		triggered: false,
		ranges: [1, 1],
	};
}

const capture = frame([2, 2, 2, 2, 2, 2, 2], [-2, 1, -1, NaN, 2, 1, 1]);

test("gate excludes both neighboring edges and splits a power zero crossing", () => {
	const setup = preparePower(capture, circuit);
	const stats = analyzePower(setup, 1, 6);
	assert.equal(stats.rmsAmps, Math.sqrt(1.75));
	assert.equal(stats.meanWatts, 1.5);
	assert.equal(stats.netJoules, 3);
	assert.equal(stats.positiveJoules, 3.5);
	assert.equal(stats.negativeJoules, -0.5);
	assert.equal(stats.powerSamples, 4);
	assert.equal(stats.intervals, 2);
});

test("isolated power samples contribute to means but not energy", () => {
	const setup = preparePower(frame([2, NaN, 4], [1, 2, 3]), circuit);
	const stats = analyzePower(setup, 0, 3);
	assert.equal(stats.currentSamples, 3);
	assert.equal(stats.powerSamples, 2);
	assert.ok(Math.abs(stats.rmsAmps - Math.sqrt(14 / 3)) < 1e-12);
	assert.equal(stats.meanWatts, 7);
	assert.equal(stats.intervals, 0);
	assert.equal(stats.netJoules, undefined);
});

test("CSV preserves absolute timestamps and empty fields and resets energy at gaps", () => {
	const setup = preparePower(
		frame([0, 2, 2, NaN, 2, 2, 2], [0, 1, -1, 3, 2, 1, 1]),
		circuit,
	);
	assert.equal(
		powerCsv(setup, 1, 6),
		[
			"time_ns,voltage_ch4_volts,shunt_high_ch3_volts,shunt_low_ground_volts,shunt_drop_volts,current_amps,power_watts,segment_energy_joules",
			"1000000000,2,1,0,1,1,2,0",
			"2000000000,2,-1,0,-1,-1,-2,0",
			"3000000000,,3,0,3,3,,",
			"4000000000,2,2,0,2,2,4,0",
			"5000000000,2,1,0,1,1,2,3",
			"",
		].join("\n"),
	);
});

test("reverse polarity and a channel on shunt low agree with evaluable plot formulas", () => {
	const input = frame([2, 4, NaN, 2, 2], [4, 8, 8, 4, 4]);
	const configuration = { ...circuit, low: 4, ohms: 1e-7, reversed: true };
	const setup = preparePower(input, configuration);
	const [i, p, e] = powerFormulas(configuration).map((text) =>
		previewExpression(text, input),
	);
	assert.equal(i.unit, "A");
	assert.equal(p.unit, "W");
	assert.deepEqual([...i.values], [-2e7, -4e7, NaN, -2e7, -2e7]);
	assert.deepEqual([...p.values], [-4e7, -16e7, NaN, -4e7, -4e7]);
	assert.deepEqual([...e.values], [0, -1e8, NaN, 0, -4e7]);
	const stats = analyzePower(setup, 0, 5);
	assert.equal(stats.positiveJoules, 0);
	assert.equal(stats.negativeJoules, -14e7);
	assert.equal(stats.netJoules, -14e7);
});

test("unavailable lanes, equal shunt leads and invalid resistance reject setup", () => {
	assert.match(preparePower(capture, { ...circuit, low: 1 }).error, /CH1/);
	assert.match(
		preparePower(capture, { ...circuit, low: 3 }).error,
		/different/,
	);
	for (const ohms of [0, -1, NaN, Infinity]) {
		assert.match(preparePower(capture, { ...circuit, ohms }).error, /positive/);
	}
});
