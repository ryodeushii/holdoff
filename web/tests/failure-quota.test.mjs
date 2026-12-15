import assert from "node:assert/strict";
import test from "node:test";
import { FailureQuota } from "../src/failure-quota.ts";

test("first failing sample can be zero, absent overlap is not a failure", () => {
	const run = new FailureQuota(1, 0);
	for (const sample of [undefined, -1])
		assert.equal(run.observe(sample).done, false);
	assert.deepEqual(run.observe(0), { sample: 0, after: 0, done: true });
});
test("only failing records count until the quota, then every record counts as context", () => {
	const run = new FailureQuota(2, 2);
	const frames = [10, -1, 22, 0, undefined].map((sample) =>
		run.observe(sample),
	);
	assert.deepEqual(
		frames.map((f) => f.sample),
		[10, undefined, 22, undefined, undefined],
	);
	assert.deepEqual(
		frames.map((f) => f.after),
		[0, 0, 0, 1, 2],
	);
	assert.deepEqual(
		frames.map((f) => f.done),
		[false, false, false, false, true],
	);
});
test("the last available marker still admits all post-event records", () => {
	const run = new FailureQuota(32, 32);
	for (let i = 0; i < 63; i++) assert.equal(run.observe(i).done, false);
	assert.deepEqual(run.observe(20), {
		sample: undefined,
		after: 32,
		done: true,
	});
	assert.equal(run.failures, 32);
});
