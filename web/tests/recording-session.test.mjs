import assert from "node:assert/strict";
import test from "node:test";
import { recordingSession } from "../src/recording-session.ts";

test("an idle trigger wait stops even when no frames arrive", async () => {
	const controller = new AbortController();
	const times = [0, 999.5, 1000];
	const stopped = new Promise((resolve) =>
		controller.signal.addEventListener("abort", resolve, { once: true }),
	);
	const session = recordingSession(controller, 1, () => times.shift() ?? 1000);
	await stopped;
	assert.deepEqual(session.finish(), {
		requestedSeconds: 1,
		elapsedSeconds: 1,
		stopReason: "duration",
	});
});
test("frame admission enforces a throttled timer, without charging cleanup time", () => {
	let now = 250;
	const controller = new AbortController();
	const clock = recordingSession(controller, 2, () => now);
	now = 2249.9;
	assert.equal(clock.expired(), false);
	now = 2250;
	assert.equal(clock.expired(), true);
	now = 2300;
	clock.stop("bytes");
	assert.deepEqual(clock.finish(), {
		requestedSeconds: 2,
		elapsedSeconds: 2,
		stopReason: "duration",
	});
});
test("a manual, byte or comparison stop retains the original reason through a late commit", () => {
	for (const reason of ["user", "bytes", "comparison"]) {
		let now = 100;
		const c = new AbortController();
		const session = recordingSession(c, 1, () => now);
		now = 600;
		if (reason === "user") c.abort();
		else session.stop(reason);
		now = 1200;
		assert.ok(session.expired());
		assert.equal(session.finish().stopReason, reason);
		assert.equal(session.finish().elapsedSeconds, 0.5);
	}
});
