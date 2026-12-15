import assert from "node:assert/strict";
import test from "node:test";
import {
	defaultSwitching,
	measureSwitching,
	validateSwitching,
} from "../src/switching.ts";

const waveform = (...samples) => Float64Array.from(samples);
const thresholds = { mode: "volts", low: 0.5, mid: 1.5, high: 2.5 };
const direct = {
	drive: thresholds,
	output: thresholds,
	driveEdge: "rising",
	outputEdge: "rising",
	vil: 0.5,
	vih: 2.5,
	inverted: false,
};
const near = (actual, expected) =>
	assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test("interpolates independent propagation edges, transition times, and high duty", () => {
	const drive = waveform(
		0,
		0,
		3,
		3,
		3,
		0,
		0,
		0,
		3,
		3,
		3,
		0,
		0,
		0,
		3,
		3,
		3,
		0,
		0,
		0,
	);
	const output = waveform(
		0,
		0,
		0,
		3,
		3,
		3,
		1,
		0,
		0,
		3,
		3,
		3,
		1,
		0,
		0,
		3,
		3,
		3,
		1,
		0,
	);
	const result = measureSwitching(drive, output, 2, direct);
	assert.equal(result.logic, "pass");
	near(result.delayUs, 2);
	near(result.oppositeDelayUs, 2.5);
	near(result.riseUs, 4 / 3);
	near(result.fallUs, 2.5);
	near(result.duty, (3.25 / 6) * 100);
	assert.equal(result.minV, 0);
	assert.equal(result.maxV, 3);
});

test("uses a half-open gate without borrowing edges from outside", () => {
	const drive = waveform(0, 0, 3, 3, 0, 0, 3, 3);
	const output = waveform(0, 0, 3, 0, 0, 3, 3, 30);
	const result = measureSwitching(drive, output, 1, direct, 2, 7);
	assert.equal(result.maxV, 3);
	assert.equal(result.logic, "incomplete");
	assert.equal(result.delayUs, undefined);
	near(result.riseUs, 2 / 3);
});

test("uses each channel's robust swing and supports independently chosen inverted edges", () => {
	const drive = waveform(
		...Array.from({ length: 60 }, (_, i) => (i % 12 < 6 ? 1 : 5)),
	);
	const output = waveform(
		...Array.from({ length: 60 }, (_, i) => ((i + 11) % 12 < 6 ? 8 : 2)),
	);
	output[0] = 90;
	drive[0] = -70;
	const percent = { mode: "percent", low: 10, mid: 50, high: 90 };
	const spec = {
		...direct,
		drive: percent,
		output: percent,
		driveEdge: "falling",
		outputEdge: "rising",
		vil: 2,
		vih: 8,
		inverted: true,
	};
	const result = measureSwitching(drive, output, 1, spec);
	assert.equal(result.driveMid, 3);
	assert.equal(result.outputMid, 5);
	assert.equal(result.maxV, 90);
	near(result.delayUs, 1);
	near(result.oppositeDelayUs, 1);
	assert.equal(result.logic, "pass");
});

test("ignores midpoint chatter but not multiple qualified output edges in one causal window", () => {
	const drive = waveform(0, 0, 3, 3, 3, 3, 3, 0, 0, 0, 0, 0, 3);
	const noisy = waveform(0, 0, 1.42, 1.53, 1.47, 1.55, 3, 3, 0, 0, 0, 0, 0);
	assert.equal(measureSwitching(drive, noisy, 1, direct).pairs, 1);
	const double = waveform(0, 0, 0, 3, 0, 3, 3, 3, 0, 0, 0, 0, 0);
	const ambiguous = measureSwitching(drive, double, 1, direct);
	assert.equal(ambiguous.pairs, 0);
	assert.equal(ambiguous.delayUs, undefined);
});

test("does not construct edges across gaps or treat missing states as passing", () => {
	const drive = waveform(0, 0, 3, 3, 0, 0, 3, 3, 0, 0);
	const output = waveform(0, NaN, 3, 3, NaN, 0, NaN, 3, NaN, 0);
	const result = measureSwitching(drive, output, 1, direct);
	assert.equal(result.logic, "incomplete");
	assert.match(result.reason, /gap|missing/i);
	assert.equal(result.delayUs, undefined);
	assert.equal(result.riseUs, undefined);
	assert.equal(result.fallUs, undefined);
});

test("checks each complete state instead of record extrema; reports 0% duty for a flat low output", () => {
	const drive = waveform(0, 0, 3, 3, 0, 0, 3, 3, 0, 0);
	const missed = waveform(0, 0, 3, 3, 0, 0, 0, 0, 0, 0);
	assert.equal(measureSwitching(drive, missed, 1, direct).logic, "fail");
	const flat = measureSwitching(
		drive,
		new Float64Array(drive.length),
		1,
		direct,
	);
	assert.equal(flat.logic, "fail");
	assert.match(flat.reason, /high|VIH/i);
	assert.equal(flat.duty, 0);
	assert.equal(flat.riseUs, undefined);
	assert.equal(flat.fallUs, undefined);
});

test("partial swing can have midpoint duty without reaching either transition limit", () => {
	const drive = waveform(0, 3, 3, 0, 0, 3, 3, 0, 0);
	const output = waveform(1, 2, 2, 1, 1, 2, 2, 1, 1);
	const result = measureSwitching(drive, output, 1, direct);
	assert.equal(result.logic, "fail");
	assert.equal(result.riseUs, undefined);
	assert.equal(result.fallUs, undefined);
	near(result.duty, 50);
});

test("uses the median of causal pairs, including simultaneous edges", () => {
	const drive = waveform(
		...Array.from({ length: 25 }, (_, i) => (i % 8 >= 2 && i % 8 < 6 ? 3 : 0)),
	);
	const highSamples = new Set([3, 4, 5, 6, 10, 11, 12, 13, 21, 22]);
	const output = waveform(
		...Array.from({ length: 25 }, (_, i) => (highSamples.has(i) ? 3 : 0)),
	);
	const result = measureSwitching(drive, output, 1, direct);
	assert.equal(result.pairs, 3);
	near(result.delayUs, 1);
});

test("duty excludes incomplete cycles and does not bridge gaps", () => {
	const drive = waveform(0, 3, 3, 0, 0, 3, 3, 0, 0, 3, 3, 0, 0);
	const output = waveform(0, 3, NaN, 0, 0, 3, 3, 0, 0, 3, 3, 3, 3);
	const result = measureSwitching(drive, output, 1, direct);
	near(result.duty, 50);
	assert.equal(result.logic, "incomplete");
});

test("an output reaching VIH only at the next drive midpoint misses the high state", () => {
	const drive = waveform(0, 0, 3, 3, 0, 0, 3);
	const output = waveform(0, 0, 1, 2, 3, 0, 0);
	const result = measureSwitching(drive, output, 1, direct);
	assert.equal(result.logic, "fail");
	assert.match(result.reason, /1 of 1 expected high responses missed VIH/);
});

test("validates ordering, percent bounds, and logic limits", () => {
	validateSwitching(defaultSwitching);
	assert.throws(
		() => validateSwitching({ ...direct, inverted: "true" }),
		/polarity/i,
	);
	assert.throws(() => validateSwitching({ ...direct, vil: 3 }), /VIL|VIH/i);
	assert.throws(
		() => validateSwitching({ ...direct, output: { ...thresholds, mid: 0.5 } }),
		/output/i,
	);
	assert.throws(
		() =>
			validateSwitching({
				...direct,
				drive: { mode: "percent", low: 0, mid: 50, high: 101 },
			}),
		/percent/i,
	);
});
