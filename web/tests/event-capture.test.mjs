import assert from "node:assert/strict";
import test from "node:test";
import { captureBudget, EventWindow } from "../src/event-capture.ts";
import { matches, validateCondition } from "../src/events.ts";

const hit = { start: 3, end: 4, detail: "Edge" };
async function capture(plan, counts) {
	const w = new EventWindow(plan),
		saved = [];
	for (const [index, count] of counts.entries()) {
		await w.push(
			{ sequence: index + 1 },
			Array(Math.min(w.remaining, count)).fill(hit),
			async (item, events) => {
				saved.push([item.sequence, events?.length ?? 0]);
			},
		);
		if (w.done) break;
	}
	return { saved, w };
}

test("matches in one record consume separate slots and post-context does not restart at extra hits", async () => {
	const { w, saved } = await capture(
		{ count: 3, before: 3, after: 2 },
		[0, 2, 4, 8, 7, 9],
	);
	assert.deepEqual(saved, [
		[1, 0],
		[2, 2],
		[3, 1],
		[4, 0],
		[5, 0],
	]);
	assert.equal(w.matchingFrames, 2);
	assert.equal(w.done, true);
});
test("overlapping windows merge; distant events retain only the last requested unmatched frames", async () => {
	const { saved, w } = await capture(
		{ count: 3, before: 2, after: 1 },
		[0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0],
	);
	assert.deepEqual(saved, [
		[2, 0],
		[3, 0],
		[4, 1],
		[5, 0],
		[6, 0],
		[7, 1],
		[8, 0],
		[11, 0],
		[12, 0],
		[13, 1],
		[14, 0],
	]);
	assert.equal(w.done, true);
});
test("no-match scans write nothing and a partial post-window cannot complete", async () => {
	const plan = { count: 1, before: 0, after: 2 };
	assert.deepEqual((await capture(plan, [0, 0, 0])).saved, []);
	const { w, saved } = await capture(plan, [0, 1, 0]);
	assert.equal(w.done, false);
	assert.deepEqual(saved, [
		[2, 1],
		[3, 0],
	]);
	const single = await capture({ ...plan, after: 0 }, [0, 1, 1]);
	assert.equal(single.w.done, true);
	assert.deepEqual(single.saved, [[2, 1]]);
});
test("a rejected commit cannot consume an event or report success", async () => {
	const w = new EventWindow({ count: 1, before: 1, after: 0 });
	await w.push({ sequence: 1 }, [], async () => assert.fail());
	const committed = [];
	await assert.rejects(
		w.push({ sequence: 2 }, [hit], async (record) => {
			if (record.sequence === 2) throw Error("quota");
			committed.push(record.sequence);
		}),
		/quota/,
	);
	assert.deepEqual(committed, [1]);
	assert.equal(w.done, false);
	assert.equal(w.observed, 0);
});
test("budget includes all worst-case contexts and enforces whole-number and archive limits", () => {
	const plan = { count: 128, before: 7, after: 8 };
	assert.equal(captureBudget(plan, 65536), 128 * 1024 * 1024);
	assert.throws(() => captureBudget({ ...plan, after: 9 }, 65536), /Reduce/);
	assert.throws(
		() => captureBudget({ ...plan, before: 128, after: 128 }, 1024),
		/Reduce/,
	);
	for (const patch of [
		{ count: 0 },
		{ before: -1 },
		{ after: 0.5 },
		{ count: 129 },
		{ before: NaN },
	])
		assert.throws(() => captureBudget({ ...plan, ...patch }, 4096), /Choose/);
});
const jitter = {
	kind: "jitter",
	level: 1,
	channel: 3,
	slope: "rising",
	maxUs: 1,
};
const trace = (values) => ({
	channels: [3],
	values: [Float64Array.from(values)],
	us: 1,
});
test("jitter includes all three crossing brackets and never joins across missing data", () => {
	const samples = [0, 2, 0, 2, 0, 0, 2, 0, 2];
	assert.deepEqual(matches(trace(samples), jitter), []);
	const c = { ...jitter, maxUs: 0.99 };
	assert.deepEqual(
		matches(trace(samples), c).map(({ start, end }) => [start, end]),
		[
			[0, 7],
			[2, 9],
		],
	);
	assert.deepEqual(
		matches(trace(samples.map((v) => 2 - v)), { ...c, slope: "falling" }, 1),
		matches(trace(samples), c, 1),
	);
	samples[4] = NaN;
	assert.deepEqual(matches(trace(samples), c), []);
	assert.throws(
		() => validateCondition({ ...c, maxUs: -1 }, [3]),
		/difference/,
	);
});
test("crossing interpolation detects a change even with equal integer periods", () => {
	const input = trace([0, 2, 0, 4, 0, 2]);
	assert.deepEqual(matches(input, { ...jitter, maxUs: 0.5 }), []);
	assert.match(matches(input, { ...jitter, maxUs: 0.49 })[0].detail, /0.5 µs/);
});
