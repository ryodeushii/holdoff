import assert from "node:assert/strict";
import test from "node:test";
import {
	durationRun,
	validRecordingSeconds,
} from "../src/recording-duration.ts";

test("a timed run reaches its deadline from acquisition start, with or without frames", () => {
	const run = durationRun(47_500.25, 2);
	assert.equal(run.remainingMs(47_500.25), 2000);
	assert.equal(run.remainingMs(49_500), 0.25);
	assert.equal(run.remainingMs(49_500.25), 0);
	assert.equal(run.remainingMs(49_500.5), 0);
	assert.deepEqual(run.finish(49_515.875, "duration"), {
		requestedSeconds: 2,
		elapsedSeconds: 2.015625,
		stopReason: "duration",
	});
});

test("an earlier byte stop preserves the requested limit and actual elapsed time", () => {
	const run = durationRun(13_000, 30);
	assert.deepEqual(run.finish(13_625, "bytes"), {
		requestedSeconds: 30,
		elapsedSeconds: 0.625,
		stopReason: "bytes",
	});
});

test("an indefinite run has no deadline and can report a manual stop", () => {
	const run = durationRun(3000);
	assert.equal(run.remainingMs(100_000_000), Infinity);
	assert.deepEqual(run.finish(5500, "user"), {
		elapsedSeconds: 2.5,
		stopReason: "user",
	});
});

test("a requested limit is a whole number of seconds in the supported range", () => {
	for (const seconds of [0, -1, 0.5, 86401, Infinity, NaN, "10", null])
		assert.equal(validRecordingSeconds(seconds), false);
	assert.equal(validRecordingSeconds(1), true);
	assert.equal(validRecordingSeconds(86400), true);
});
