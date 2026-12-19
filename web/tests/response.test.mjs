import assert from "node:assert/strict";
import test from "node:test";
import {
	cutoff,
	FREQUENCY_STEPS,
	frequencyAt,
	frequencyScale,
	frequencyView,
	normalized,
	planFraction,
} from "../src/response.ts";

const channel = { volts: 0.2, probe: 1, ac: false };
const evidence = {
	reference: { ...channel, channel: 3 },
	response: { ...channel, channel: 4 },
	timeUs: 100,
	fittedSamples: 4096,
};
const point = (hz, gainDb, phaseDeg = 0) => ({
	hz,
	gainDb,
	phaseDeg,
	evidence,
});
const record = (...points) => ({
	points,
	vpp: 1,
	offset: 0,
	plan: { reference: 3, response: 4 },
});
test("corrects exact matches independent of order, wraps phase, leaves original samples and fits intact", () => {
	const raw = record(point(100, -5.87, 179), point(1000, -6, -179));
	const baseline = record(point(1000, 0, 179), point(100, 0.14, -179));
	const out = normalized(raw, baseline);
	assert.equal(out[0].gainDb, -6.01);
	assert.equal(out[0].phaseDeg, -2);
	assert.equal(out[1].phaseDeg, 2);
	assert.equal(raw.points[0].gainDb, -5.87);
	assert.equal(out[0].evidence, evidence);
});
test("rejects incompatible stimulus, channels and input profiles; never fills omitted or flagged points", () => {
	const raw = record(point(1, 0), point(2, 0), point(3, 0), point(4, 0));
	for (const patch of [
		{ vpp: 2 },
		{ offset: 0.1 },
		{ plan: { reference: 4, response: 3 } },
	])
		assert.throws(() => normalized(raw, { ...raw, ...patch }), /same/);
	const base = record(
		{ ...point(1, 0), issue: "clip" },
		{ ...point(3, 0), evidence: undefined },
		{
			...point(4, 0),
			evidence: { ...evidence, response: { ...evidence.response, probe: 10 } },
		},
	);
	for (const p of normalized(raw, base)) {
		assert.ok(p.issue);
		assert.equal(p.gainDb, undefined);
		assert.equal(p.phaseDeg, undefined);
	}
});
test("cutoff uses first bracket on either side of passband and declared scale even for descending sweeps", () => {
	const curve = [point(1000, -10), point(100, -4), point(10, -10)];
	assert.deepEqual(cutoff(curve, 1, false), {
		target: -7,
		lower: 55,
		upper: 550,
	});
	const log = cutoff(curve, 1, true);
	assert.ok(Math.abs(log.lower - Math.sqrt(1000)) < 1e-10);
	assert.ok(Math.abs(log.upper - Math.sqrt(100000)) < 1e-10);
	assert.equal(frequencyScale({ start: 1000, end: 10, log: true })(100), 0.5);
	assert.equal(frequencyScale({ start: 100, end: 100, log: false })(100), 0.5);
});
test("a zoomed frequency axis maps points, ticks and presses consistently on linear and log plans", () => {
	// The middle quarter of the plan, so a point a quarter of the way in sits at the left edge.
	const view = { first: FREQUENCY_STEPS * 0.25, span: FREQUENCY_STEPS * 0.5 };
	for (const [plan, quarter, middle] of [
		[{ start: 100, end: 500, log: false }, 200, 300],
		[{ start: 10000, end: 1, log: true }, 10, 100],
	]) {
		const shown = frequencyView(plan, view);
		assert.ok(Math.abs(shown.across(quarter)) < 1e-12);
		assert.ok(Math.abs(shown.across(middle) - 0.5) < 1e-12);
		assert.ok(Math.abs(shown.at(0) - quarter) < 1e-9);
		assert.ok(Math.abs(shown.at(0.5) - middle) < 1e-9);
		// A press halfway across the chart lands where `frequencyScale` puts the middle frequency.
		assert.equal(planFraction(view, 0.5), 0.5);
		assert.ok(Math.abs(frequencyScale(plan)(middle) - 0.5) < 1e-12);
	}
	// The unzoomed view reproduces the plan's ends exactly on a linear axis, which whole-hertz labels rely on.
	const full = frequencyView(
		{ start: 1000, end: 1010, log: false },
		{ first: 0, span: FREQUENCY_STEPS },
	);
	assert.equal(full.at(0), 1000);
	assert.equal(full.at(1), 1010);
	assert.equal(frequencyAt({ start: 50, end: 50, log: true }, 0.7), 50);
});
test("no extrapolated cutoff or crossing through a measurement gap", () => {
	const curve = [point(1, 0), point(2, undefined), point(3, -9)];
	assert.equal(cutoff(curve, 0, false).upper, undefined);
	assert.equal(cutoff(curve, 1, false), undefined);
	assert.equal(cutoff([point(1, 0), point(2, -3)], 0, true).upper, 2);
});
