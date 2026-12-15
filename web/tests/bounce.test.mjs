import assert from "node:assert/strict";
import test from "node:test";
import { bounce } from "../src/bounce.ts";

const config = {
	kind: "bounce",
	channel: 3,
	direction: "both",
	activeLow: false,
	low: 0.5,
	high: 2,
	holdUs: 5,
	glitchUs: 0,
	maxUs: 10,
	maxReversals: 10,
	maxBreakUs: 10,
	faultsOnly: false,
};

function analyze(values, options, us = 1, limit) {
	return bounce(
		{
			channels: [1, 3],
			values: [Float64Array.of(3), Float64Array.from(values)],
			us,
		},
		{ ...config, ...options },
		limit,
	);
}

function timing({ start, settled, confirmed, end, rising }) {
	return { start, settled, confirmed, end, rising };
}

test("measures the last entry separately from confirmation and counts both edges of an interruption", () => {
	const [event] = analyze([0, 3, 0, 0, 3, 3, 3, 3, 3, 3]);
	assert.deepEqual(timing(event), {
		start: 1,
		settled: 4,
		confirmed: 9,
		end: 10,
		rising: true,
	});
	assert.equal(event.reversals, 2);
	assert.equal(event.longestUs, 2);
	assert.equal(event.shortestUs, 1);
});

test("uses hysteresis, reports zero bounce on clean edges, and selects electrical direction", () => {
	const samples = [1, 0, 2, 1, 1.5, 1, 1, 1, 0.5, 1, 1, 1, 1, 1];
	assert.deepEqual(analyze(samples).map(timing), [
		{ start: 2, settled: 2, confirmed: 7, end: 8, rising: true },
		{ start: 8, settled: 8, confirmed: 13, end: 14, rising: false },
	]);
	assert.deepEqual(
		analyze(samples, { direction: "falling", activeLow: true }).map(timing),
		[{ start: 8, settled: 8, confirmed: 13, end: 14, rising: false }],
	);
	assert.deepEqual(analyze(samples, { channel: 2 }), []);
	assert.deepEqual(
		analyze(samples, undefined, 1, 1).map(({ start }) => start),
		[2],
	);
});

test("filter suppresses only resolved pulses strictly narrower than the minimum", () => {
	const samples = [0, 3, 0, 3, 3, 0, 0, 3, 3, 3, 0, 3, 3];
	const [glitch, event] = analyze(samples, { glitchUs: 2 });
	assert.deepEqual(glitch, {
		start: 1,
		end: 3,
		rising: true,
		excluded: 1,
		excludedOnly: true,
		reason: "Excluded glitch",
	});
	assert.deepEqual(timing(event), {
		start: 3,
		settled: 7,
		confirmed: 12,
		end: 13,
		rising: true,
	});
	assert.equal(event.excluded, 1);
	assert.equal(event.reversals, 2);
	assert.equal(event.longestUs, 2);
	assert.equal(event.shortestUs, 2);
	const [raw] = analyze(samples);
	assert.equal(raw.start, 1);
	assert.equal(raw.reversals, 6);
	assert.equal(raw.shortestUs, 1);
});

test("reports incomplete evidence at a gap or record end without inferring an initial state", () => {
	const samples = [1, 3, 3, NaN, 0, 3, 3, NaN, 3, 3, 0, 0];
	const [beforeGap, atEnd] = analyze(samples, { glitchUs: 3 });
	assert.equal(beforeGap.start, 5);
	assert.equal(beforeGap.end, 7);
	assert.equal(beforeGap.excluded, 0);
	assert.match(beforeGap.reason, /gap/);
	assert.equal(beforeGap.confirmed, undefined);
	assert.equal(atEnd.start, 10);
	assert.equal(atEnd.end, 12);
	assert.match(atEnd.reason, /ended/);
	assert.equal(atEnd.settled, undefined);
	assert.deepEqual(analyze([3, 3, NaN, 0, 0]), []);
});

test("honors decimal-period boundaries and never confirms on the sample that reverses", () => {
	const options = { holdUs: 2.1, glitchUs: 2.1 };
	const [clean] = analyze([0, 3, 3, 3, 3], options, 0.7);
	assert.equal(clean.confirmed, 4);
	const [reversed] = analyze([0, 3, 3, 3, 0], options, 0.7);
	assert.equal(reversed.confirmed, undefined);
	assert.equal(reversed.excluded, 0);
	assert.equal(reversed.start, 1);
});

test("residual noise is AC RMS and peak-to-peak over a labeled stable interval", () => {
	const [event] = analyze([0, 3, 5, 3, 5], { holdUs: 3 });
	assert.equal(event.noiseStart, 1);
	assert.equal(event.noiseEnd, 5);
	assert.equal(event.rms, 1);
	assert.equal(event.pkpk, 2);
});

test("a pending possible glitch cannot establish a pass until its closing edge is observed", () => {
	const options = { glitchUs: 2 };
	const samples = [0, 3, 3, 3, 3, 3, 0, 3];
	const [incomplete] = analyze(samples.slice(0, -1), options);
	assert.equal(incomplete.confirmed, undefined);
	assert.equal(incomplete.excluded, 0);
	const [complete] = analyze(samples, options);
	assert.equal(complete.confirmed, 6);
	assert.equal(complete.end, 8);
	assert.equal(complete.excluded, 1);
	assert.equal(complete.noiseStart, undefined);
});

test("a return that is still in progress at record end is not a resolved interruption width", () => {
	const [event] = analyze([0, 3, 0, 0, 0, 0, 0, 0]);
	assert.equal(event.reversals, 1);
	assert.equal(event.shortestUs, 1);
	assert.equal(event.longestUs, 0);
	assert.equal(event.confirmed, undefined);
	assert.match(event.reason, /ended/);
});
