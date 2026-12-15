import assert from "node:assert/strict";
import test from "node:test";
import {
	characterize,
	contactStats,
	suggestRails,
} from "../src/switch-contact.ts";
import { candidates, compact, fastest, score } from "../src/switch-score.ts";

const t = { activeLow: true, low: 0.6, high: 1.6, holdUs: 3000 };
const repeat = (v, n = 24) => Array(n).fill(v);
function trace(...a) {
	return {
		review: "accepted",
		values: Float64Array.from(a.flat()),
		us: 1000,
		id: "a",
	};
}
const contact = trace(repeat(3), 0.6, 1.6, 0, 1.1, repeat(0), repeat(3));
const policy = { kind: "lockout", hz: 1000, press: 0, release: 0 };
test("closed hysteresis thresholds, mid-band analog rebound and polarity", () => {
	const row = characterize(contact, t, 0.1);
	assert.deepEqual(row.trial.edges, [24, 25, 26, 52]);
	assert.equal(row.pressAnalog, 4000);
	assert.equal(row.releaseAnalog, 0);
	const inverted = trace(Array.from(contact.values, (v) => 3 - v));
	assert.deepEqual(
		characterize(
			inverted,
			{ ...t, activeLow: false, low: 3 - 1.6, high: 3 - 0.6 },
			0.1,
		).trial.edges,
		row.trial.edges,
	);
	const stats = contactStats(
		[row, { ...row, trace: { ...contact, review: "excluded" } }],
		"press",
	);
	assert.deepEqual(stats.digital, {
		median: 2000,
		p95: 2000,
		worst: 2000,
		count: 1,
	});
	assert.equal(stats.reversals, 2);
	assert.equal(stats.broken, 1000);
});
test("no continuity across gaps, missing baseline, truncated confirmation or two taps", () => {
	for (const [input, reason] of [
		[trace(3, 0, NaN, repeat(3)), /gap/],
		[trace(0, 0, 3), /baseline/],
		[trace(3, repeat(0), 3, 3, 3), /release/],
		[trace(3, repeat(0), repeat(3), repeat(0), repeat(3)), /Multiple/],
		[trace(3, 0, 0, 3, 3), /press/],
	]) {
		const row = characterize(input, t, 0.1);
		assert.equal(row.trial, undefined);
		assert.match(row.reason, reason);
	}
	assert.equal(
		suggestRails([{ ...contact, clipped: true }, trace(repeat(1))]),
		undefined,
	);
	assert.deepEqual(suggestRails([contact]), { low: 0, high: 3, count: 1 });
});
test("five milliseconds of chatter, release interruption and no invented short pulses", () => {
	const row = characterize(
		trace(repeat(3), 0, 3, 3, 3, 3, repeat(0), 3, 0, 0, repeat(3)),
		t,
		0.1,
	);
	assert.equal(contactStats([row], "press").digital.worst, 5000);
	assert.equal(contactStats([row], "release").digital.worst, 3000);
});
test("error budget, incomplete tails and phase-dependent evidence stay distinct", () => {
	const input = compact(characterize(contact, t, 0.1).trial);
	const run = { slot: 0, trials: [{ index: 17, input }] };
	const failed = score(run, policy, 4),
		clean = score(run, { ...policy, press: 2 }, 4),
		pending = score(run, { ...policy, press: 100 }, 4);
	assert.equal(failed.errors, 4);
	assert.equal(failed.extraPress, 4);
	assert.equal(failed.extraRelease, 4);
	assert.equal(failed.evidence.index, 17);
	assert.equal(clean.errors, 0);
	assert.equal(clean.press.median, 375);
	assert.equal(pending.unresolved, 4);
	assert.equal(pending.wrongFinal, 4);
	assert.equal(fastest([failed, pending], 0), undefined);
	assert.equal(fastest([failed, pending], 4), failed);
	assert.equal(fastest([failed, clean, pending], 4), clean);
	assert.deepEqual(candidates(policy, "single"), [policy]);
	assert.ok(
		candidates(
			{ ...policy, kind: "consecutive", press: 1, release: 1 },
			"both",
		).every((p) => Number.isInteger(p.press) && p.press > 0),
	);
});
