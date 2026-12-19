import assert from "node:assert/strict";
import test from "node:test";
import { defaults, intervalUs } from "../src/settings.ts";
import { measureSweepPoint, switchCapture } from "../src/sweep.ts";
import { loadSweep, saveSweep } from "../src/sweep-file.ts";
import {
	defaultSwitching,
	displaySwitching,
	measureSwitching,
	validateSwitching,
} from "../src/switching.ts";
import { summarizeSwitching, switchingCsv } from "../src/switching-plots.ts";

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

const sampledDrive = waveform(
	...Array.from({ length: 64 }, (_, i) => (i % 20 >= 2 && i % 20 < 12 ? 3 : 0)),
);
const rampedCycle = [
	0, 0, 0, 0, 0.5, 1.5, 2.5, 3, 3, 3, 3, 3, 3, 3, 2.5, 1.5, 0.5, 0, 0, 0,
];
const sampledOutput = sampledDrive.map((_, i) => rampedCycle[i % 20]);

test("displayed limit failures use sample resolution without reformatting sweep evidence", () => {
	const spec = { ...direct, limits: { maxDelayUs: 3137 } };
	const display = displaySwitching(sampledDrive, sampledOutput, 1200, spec);
	const original = measureSwitching(sampledDrive, sampledOutput, 1200, spec);
	assert.equal(display.verdict, "fail");
	assert.equal(
		display.assessment,
		"Max selected delay: measured 4 ms, limit 3.137 ms.",
	);
	assert.equal(
		original.assessment,
		"Max selected delay: measured 4200 µs, limit 3137 µs.",
	);
});
test("checks inclusive timing and high duty limits independently of logic", () => {
	const limits = {
		maxDelayUs: 3.5,
		maxOppositeDelayUs: 3.5,
		maxRiseUs: 2,
		maxFallUs: 2,
		minDutyPct: 50,
		maxDutyPct: 50,
	};
	const measure = (overrides) =>
		measureSwitching(sampledDrive, sampledOutput, 1, {
			...direct,
			limits: { ...limits, ...overrides },
		});
	const atLimits = measure({});
	assert.equal(atLimits.verdict, "pass");
	assert.equal(atLimits.drivePeriodUs, 20);
	for (const [key, value, metric] of [
		["maxDelayUs", 3, "selected delay"],
		["maxOppositeDelayUs", 3, "opposite delay"],
		["maxRiseUs", 1.9, "rise"],
		["maxFallUs", 1.9, "fall"],
	]) {
		const result = measure({ [key]: value });
		assert.equal(result.logic, "pass");
		assert.equal(result.verdict, "fail");
		assert.match(result.assessment, new RegExp(metric));
	}
	for (const duty of [
		{ minDutyPct: 51, maxDutyPct: undefined },
		{ minDutyPct: undefined, maxDutyPct: 49 },
	]) {
		assert.equal(measure(duty).verdict, "fail");
	}
});

test("keeps nominal measurements when a configured check lacks resolution or samples", () => {
	const fast = measureSwitching(sampledDrive, sampledDrive, 1, {
		...direct,
		limits: { maxDelayUs: 0, maxRiseUs: 2 },
	});
	assert.equal(fast.logic, "pass");
	assert.equal(fast.verdict, "incomplete");
	near(fast.riseUs, 2 / 3);
	assert.match(fast.assessment, /rise is under-resolved/);
	assert.match(fast.warning, /fall is under-resolved/);

	const brief = measureSwitching(
		sampledDrive,
		sampledOutput,
		1,
		{
			...direct,
			limits: { maxDelayUs: 10 },
		},
		0,
		24,
	);
	assert.equal(brief.logic, "pass");
	assert.equal(brief.verdict, "incomplete");
	near(brief.delayUs, 3.5);
	assert.match(
		brief.warning,
		/Selected delay needs at least 2 unambiguous pairs \(1 found\)/,
	);

	const missing = measureSwitching(sampledDrive, sampledOutput, 1, {
		...direct,
		output: { ...thresholds, low: -1, high: 4 },
		limits: { maxFallUs: 3 },
	});
	assert.equal(missing.logic, "pass");
	assert.equal(missing.verdict, "incomplete");
	assert.equal(missing.fallUs, undefined);
	assert.match(missing.warning, /Missing output .*crossings/);
});

test("gives a definite failure precedence and retains logic-only behavior when limits are omitted", () => {
	const noLimits = measureSwitching(sampledDrive, sampledDrive, 1, direct);
	assert.equal(noLimits.verdict, "pass");
	assert.match(noLimits.assessment, /Logic only/);
	assert.match(noLimits.warning, /under-resolved/);
	const failed = measureSwitching(sampledDrive, sampledDrive, 1, {
		...direct,
		limits: { maxRiseUs: 2, minDutyPct: 75 },
	});
	assert.equal(failed.verdict, "fail");
	assert.match(failed.assessment, /Min high duty/);
	assert.match(failed.warning, /under-resolved/);
	const flat = measureSwitching(
		sampledDrive,
		new Float64Array(sampledDrive.length),
		1,
		{
			...direct,
			output: { mode: "percent", low: 10, mid: 50, high: 90 },
			limits: { maxFallUs: 1 },
		},
	);
	assert.equal(flat.drivePeriodUs, 20);
	assert.equal(flat.verdict, "fail");
	assert.match(flat.warning, /Output percent thresholds could not be resolved/);
});

test("validates optional bounds without treating zero or one-sided duty as missing", () => {
	validateSwitching({ ...direct, limits: { maxDelayUs: 0, maxDutyPct: 0 } });
	for (const limits of [
		null,
		[],
		{ maxDelayUs: -0.1 },
		{ maxOppositeDelayUs: Infinity },
		{ maxRiseUs: "2" },
		{ maxFallUs: null },
		{ minDutyPct: -1 },
		{ maxDutyPct: 101 },
		{ minDutyPct: 70, maxDutyPct: 50 },
	]) {
		assert.throws(
			() => validateSwitching({ ...direct, limits }),
			/limit|delay|duty|rise|fall/i,
		);
	}
});

test("summarizes the low-end passing run with failures, gaps and descending partial sweeps", () => {
	const pass = measureSwitching(sampledDrive, sampledOutput, 1, direct);
	const fail = measureSwitching(sampledDrive, sampledOutput, 1, {
		...direct,
		limits: { maxDelayUs: 3 },
	});
	const points = [
		{ hz: 60, switching: pass },
		{ hz: 50, switching: fail },
		{ hz: 40, switching: pass },
		{ hz: 30, issue: "No usable capture" },
		{ hz: 20, switching: pass },
		{ hz: 10, switching: pass },
	];
	const grid = [60, 50, 40, 30, 20, 10];
	const complete = summarizeSwitching(grid, points);
	assert.equal(complete.passingHz, 20);
	assert.equal(complete.firstBlockHz, 30);
	assert.equal(complete.nonmonotonic, true);
	assert.equal(complete.passBeyondGap, true);
	assert.equal(complete.incomplete, 1);

	const partial = summarizeSwitching(grid, points.slice(0, 3));
	assert.equal(partial.passingHz, undefined);
	assert.equal(partial.firstBlockHz, 10);
	assert.equal(partial.untested, 3);
	assert.equal(partial.passBeyondGap, true);

	const sparse = summarizeSwitching(
		grid,
		points.filter((p) => p.hz !== 20),
	);
	assert.equal(sparse.passingHz, 10);
	assert.equal(sparse.firstBlockHz, 20);
	assert.equal(sparse.untested, 1);

	const allPassing = summarizeSwitching([10, 20], points.slice(-2).reverse());
	assert.equal(allPassing.passingHz, 20);
	assert.equal(allPassing.firstBlockHz, undefined);
});

const plan = {
	start: 1000,
	end: 2000,
	count: 2,
	log: false,
	dwellMs: 100,
	minimumCycles: 4,
	reference: 4,
	response: 3,
	switching: { spec: direct, duty: 50, phase: 0 },
};

test("exports verdict, uncertainty, active bounds and tested-only sweep context", () => {
	const spec = { ...direct, limits: { maxDelayUs: 0, maxRiseUs: 2 } };
	const result = measureSwitching(sampledDrive, sampledDrive, 1, spec);
	const csv = switchingCsv([{ hz: 1000, elapsedMs: 200, switching: result }], {
		...plan,
		switching: { ...plan.switching, spec },
	});
	const [header, row] = csv.split("\r\n").map((line) => line.split(","));
	const cell = (field) => row[header.indexOf(field)];
	assert.equal(cell("logic"), '"pass"');
	assert.equal(cell("verdict"), '"incomplete"');
	assert.match(cell("assessment"), /under-resolved/);
	assert.match(cell("warning"), /under-resolved/);
	assert.equal(cell("max_delay_us"), "0");
	assert.equal(cell("max_opposite_delay_us"), "");
	assert.equal(cell("contiguous_passing_hz"), "");
	assert.equal(cell("sweep_untested_count"), "1");
});

test("saved optional limits are reapplied to evidence, and old files without limits still open", () => {
	const hz = plan.start;
	const spec = { ...direct, limits: { maxDelayUs: 50 } };
	const settings = {
		...defaults,
		...switchCapture(hz, plan.minimumCycles, plan.switching.duty),
		channels: defaults.channels.map((channel) => ({ ...channel, volts: 1 })),
	};
	const raw = new DataView(new ArrayBuffer(settings.samples * 2));
	const us = intervalUs(settings);
	for (let i = 0; i < settings.samples; i++) {
		const t = i * us;
		raw.setUint8(i * 2, (t + 900) % 1000 < 500 ? 200 : 128);
		raw.setUint8(i * 2 + 1, t % 1000 < 500 ? 200 : 128);
	}
	const point = {
		hz,
		elapsedMs: 200,
		...measureSweepPoint(raw, settings, false, hz, plan.minimumCycles, spec),
	};
	const file = JSON.parse(
		saveSweep({
			plan: { ...plan, switching: { ...plan.switching, spec } },
			points: [point],
			vpp: 3,
			offset: 1.5,
		}),
	);
	file.points[0].switching.verdict = "pass";
	const limited = loadSweep(JSON.stringify(file));
	assert.deepEqual(limited.plan.switching.spec.limits, { maxDelayUs: 50 });
	assert.equal(limited.points[0].switching.logic, "pass");
	assert.equal(limited.points[0].switching.verdict, "fail");
	delete file.plan.switching.spec.limits;
	delete file.points[0].switching.verdict;
	delete file.points[0].switching.assessment;
	const legacy = loadSweep(JSON.stringify(file));
	assert.equal(legacy.points[0].switching.verdict, "pass");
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
