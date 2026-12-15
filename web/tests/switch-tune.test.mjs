import assert from "node:assert/strict";
import test from "node:test";
import {
	dataset,
	parseLabels,
	shortestWindows,
	tune,
} from "../src/switch-tune.ts";

test("separate windows minimize total intervals, count policies include the first scan", async () => {
	const noisy = tap("press", 0);
	noisy.trace.values[21] = 3;
	const b = tap("late", 0);
	b.trace.values.fill(3, 22, 24);
	const { searches } = await shortestWindows({
		...job,
		a: run(noisy),
		b: run(b),
	});
	assert.deepEqual(
		searches.map((s) => [
			s.kind,
			s.winner.policy.press,
			s.winner.policy.release,
		]),
		[
			["lockout", 2, 0],
			["deferred", 0, 1],
			["asymmetric", 0, 1],
			["consecutive", 1, 2],
			["integrator", 1, 2],
		],
	);
	for (const { winner, validation, tested } of searches) {
		assert.equal(winner.errors, 0);
		assert.deepEqual(validation.policy, winner.policy);
		assert.ok(tested[0].errors > 0);
	}
	assert.equal(searches[0].validation.errors, 4);
	assert.equal(searches[1].validation.errors, 4);
});
test("release-only chatter, budget and incomplete references retain the full cohort", async () => {
	const noisy = tap("release", 0);
	noisy.trace.values[51] = 0;
	const options = { ...job, a: run(noisy) };
	const strict = await shortestWindows(options);
	assert.equal(strict.searches[0].winner.policy.release, 2);
	assert.equal(strict.searches[0].winner.policy.press, 0);
	const permissive = await shortestWindows({
		...options,
		budget: 4,
		b: run(noisy),
	});
	assert.match(permissive.blocked, /share voltage/);
	assert.equal(permissive.searches[0].winner.policy.release, 0);
	noisy.label = undefined;
	const incomplete = await shortestWindows(options);
	assert.ok(
		incomplete.searches.every(
			(s) => !s.winner && s.tested.every((r) => r.unresolved === 4),
		),
	);
});
const reference = { low: 0.6, high: 1.6 };
function tap(id = "a", level = 0.8) {
	const values = new Float64Array(80).fill(3);
	values.fill(level, 20, 23);
	values.fill(0, 23, 50);
	return {
		trace: { id, review: "accepted", values, us: 1000 },
		index: 0,
		label: { press: 20, release: 50 },
	};
}
const run = (...taps) => ({ activeLow: true, taps });
const job = {
	reference,
	a: run(tap()),
	policy: { kind: "lockout", hz: 1000, press: 0, release: 0 },
	phases: 4,
	budget: 0,
};
test("delay uses frozen onset, holdout cannot choose its own threshold", async () => {
	const training = await tune(job);
	const other = tap("b", 1.1);
	other.trace.values[21] = 3;
	const result = await tune({ ...job, b: run(other) });
	assert.deepEqual(result.results, training.results);
	assert.equal(result.winner, training.winner);
	assert.equal(result.results[0].press.p95, 3712.5);
	const best = result.results[result.winner];
	assert.ok(Math.abs(best.press.p95 - 712.5) < 1e-8);
	assert.deepEqual(result.validation.pair, best.pair);
	assert.equal(result.validation.press.p95, 3712.5);
	assert.equal(result.validation.slot, 1);
	assert.equal(result.validation.total, 4);
});
test("an unseen rebound fails validation instead of retuning", async () => {
	const b = tap("new", 0);
	b.trace.values[21] = 3;
	const { validation } = await tune({ ...job, b: run(b) });
	assert.equal(validation.errors, 4);
	assert.equal(validation.extraPress, 4);
	assert.equal(validation.evidence.index, 0);
});
test("unreachable thresholds are misses, missing labels, gaps, clips and absent baselines cannot shrink the denominator", async () => {
	const missed = await tune({ ...job, reference: { ...reference, low: -1 } });
	assert.equal(missed.results[0].missedPress, 4);
	assert.equal(missed.results[0].missedRelease, 4);
	for (const fault of ["gap", "clipped", "baseline", "label"]) {
		const bad = tap("bad");
		bad.index = 1;
		if (fault === "label") bad.label = undefined;
		else if (fault === "gap") bad.trace.values[12] = NaN;
		else if (fault === "baseline") bad.trace.values[0] = 0;
		else bad.trace.clipped = true;
		const result = await tune({ ...job, a: run(tap(), bad) });
		assert.equal(result.winner, -1);
		assert.ok(
			result.results.every(
				(r) => r.total === 8 && r.unresolved === 4 && r.evidence.index === 1,
			),
		);
	}
});
test("renamed and re-timed sample copies and inverted fixtures do not validate", async () => {
	const duplicate = tap("different");
	duplicate.trace.us = 500;
	const result = await tune({ ...job, b: run(duplicate) });
	assert.match(result.blocked, /share voltage/);
	assert.equal(result.validation, undefined);
	assert.ok(result.winner >= 0);
	assert.match(
		(await tune({ ...job, b: { ...run(tap()), activeLow: false } })).blocked,
		/Polarity/,
	);
});
test("external labels match by ID, never by order or an unreviewed record", () => {
	const rows = [tap(), tap("b"), tap("c")];
	rows[2].trace.review = "pending";
	const a = { id: "a", press: 18, release: 50 },
		b = { id: "b", press: 19, release: 51 };
	const labels = parseLabels(rows, [b, a]);
	const d = dataset(rows, true, labels);
	assert.deepEqual(
		d.taps.map((t) => t.label.press),
		[18, 19],
	);
	for (const bad of [
		[a],
		[a, a],
		[a, { ...b, id: "c" }],
		[a, { ...b, press: 51 }],
		[a, { ...b, release: 80 }],
		[a, { ...b, press: 0.5 }],
	])
		assert.throws(() => parseLabels(rows, bad));
});
