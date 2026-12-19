import assert from "node:assert/strict";
import test from "node:test";
import { matches, validateCondition } from "../src/events.ts";
import { displayTransient, displayTransientMatch } from "../src/transient.ts";
import {
	characterization,
	summarize,
	transientCsv,
} from "../src/transient-report.ts";

const c = {
	kind: "bounce",
	channel: 4,
	activeLow: true,
	low: 0.5,
	high: 2,
	direction: "both",
	maxUs: 3000,
	holdUs: 5000,
	glitchUs: 0,
	maxBreakUs: 2000,
	maxReversals: 2,
	faultsOnly: false,
};
const frame = (samples, us = 1000) => ({
	name: "=contact",
	channels: [4],
	values: [Float64Array.from(samples)],
	us,
});
const press = frame([3, 0, 3, 3, 0, 0, 0, 0, 0, 0, 3, 3, 3, 3, 3, 3]);
test("transient rules scale editable values only in their read-only description", () => {
	assert.equal(
		displayTransient(c),
		"CH4 both · contact 500.0 mV to 2.000 V · active low · stable 5.000 ms · confirmed events",
	);
});

test("transient match display stays at sample resolution without changing stored match detail", () => {
	const [hit] = matches(press, c);
	assert.match(
		displayTransientMatch(hit.transient, c, press.us),
		/Press · 3 ms to settle · confirmed at \d+ ms · Pass/,
	);
	assert.match(hit.detail, /Press · 3000 µs to settle/);
});
test("contact thresholds are inclusive, failures select raw sample brackets, and polarity changes labels only", () => {
	const faults = { ...c, faultsOnly: true };
	assert.deepEqual(matches(press, faults), []);
	for (const [limit, reason] of [
		[{ maxReversals: 1 }, "Reversals"],
		[{ maxBreakUs: 1999 }, "Interruption"],
		[{ maxUs: 2999 }, "Too slow"],
	]) {
		const [hit] = matches(press, { ...faults, ...limit });
		assert.deepEqual([hit.start, hit.end], [1, 10]);
		assert.ok(hit.detail.includes(reason));
		assert.match(hit.detail, /Press · 3000/);
	}
	assert.match(
		matches(press, { ...c, activeLow: false }, 1)[0].detail,
		/Release/,
	);
	assert.equal(matches(press, { ...c, direction: "rising" })[0].start, 10);
});
test("batch summaries never count truncated or filtered pulses as passes; CSV preserves source, timestamps and settings", () => {
	const r = characterization({ ...c, glitchUs: 2000, maxUs: 1 });
	r.add({
		...frame([3, 0, 3, 3, 0, 0, 3, 3, 0, 0, 0, 0, 0, 0, 3, 3]),
		acquisition: { usbCompletedMs: 1000 },
	});
	r.add(press);
	const groups = summarize(r.rows);
	const p = groups.find((g) => g.label === "Press");
	assert.equal(p.count, 2);
	assert.equal(p.excluded, 2);
	assert.equal(p.failed, 1);
	assert.equal(p.median, 2000);
	assert.equal(p.p95, 3800);
	const release = groups.find((g) => g.label === "Release");
	assert.equal(release.incomplete, 1);
	assert.equal(release.count, 1);
	const csv = transientCsv(r);
	assert.match(csv, /1970-01-01T00:00:01.000Z/);
	assert.match(csv, /"'=contact"/);
	assert.match(csv, /""glitchUs"":2000/);
	assert.match(csv, /Incomplete/);
});
test("analog failures skip clean gates, search past nonmatches and never count post-confirmation gaps as passing", () => {
	const spec = {
		kind: "settling",
		channel: 4,
		source: 4,
		direction: "rising",
		level: 1,
		holdUs: 2,
		maxUs: 0,
		percent: false,
		tolerance: 0.1,
		strict: false,
		target: 3,
		tailUs: 2,
		faultsOnly: true,
	};
	const input = frame([0, 3, 3, 3, 0, 0, 0, 2, 3, 3, 3], 1);
	assert.equal(matches(input, spec, 1)[0].start, 7);
	const gapped = frame([0, 3, 3, 3, NaN], 1);
	assert.deepEqual(matches(gapped, { ...spec, faultsOnly: false }), []);
	const r = characterization(spec);
	r.add(gapped);
	assert.equal(summarize(r.rows)[0].incomplete, 1);
	assert.throws(() => validateCondition({ ...spec, source: 2 }, [4]), /CH2/);
	assert.throws(
		() => validateCondition({ ...spec, tolerance: 0 }, [4]),
		/tolerance/,
	);
	assert.throws(
		() => validateCondition({ ...c, glitchUs: 6000 }, [4]),
		/Glitch/,
	);
	assert.throws(() => validateCondition({ ...c, low: 3 }, [4]), /threshold/);
});
