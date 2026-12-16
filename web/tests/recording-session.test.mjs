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

test("freezing the page aborts an idle trigger wait", (t) => {
	let now = 100;
	const controller = new AbortController();
	const lifecycle = new EventTarget();
	const session = recordingSession(controller, 1, () => now, lifecycle);
	t.after(() => session.finish());

	now = 350;
	lifecycle.dispatchEvent(new Event("freeze"));

	assert.equal(controller.signal.aborted, true);
	assert.equal(session.interrupted, true);
	assert.deepEqual(session.finish(), {
		requestedSeconds: 1,
		elapsedSeconds: 0.25,
		stopReason: "failure",
	});
});

test("pagehide during a frame commit stops capture without charging commit time", async () => {
	let now = 100;
	const controller = new AbortController();
	const lifecycle = new EventTarget();
	const session = recordingSession(controller, undefined, () => now, lifecycle);
	const finishCommit = Promise.resolve().then(() => {
		now = 1100;
		return session.finish();
	});

	now = 400;
	lifecycle.dispatchEvent(new Event("pagehide"));

	assert.equal(session.expired(), true);
	assert.equal(session.interrupted, true);
	assert.deepEqual(await finishCommit, {
		elapsedSeconds: 0.3,
		stopReason: "failure",
	});
});

test("suspension while draining a stopped run does not replace its stop reason", () => {
	for (const stopReason of ["user", "duration"]) {
		let now = 0;
		const controller = new AbortController();
		const lifecycle = new EventTarget();
		const session = recordingSession(controller, 1, () => now, lifecycle);

		now = stopReason === "user" ? 500 : 1000;
		if (stopReason === "user") controller.abort();
		else assert.equal(session.expired(), true);
		now = 2000;
		lifecycle.dispatchEvent(new Event("freeze"));

		assert.equal(session.interrupted, true);
		assert.deepEqual(session.finish(), {
			requestedSeconds: 1,
			elapsedSeconds: stopReason === "user" ? 0.5 : 1,
			stopReason,
		});
	}
});

test("an ordinary hidden page continues recording", () => {
	const controller = new AbortController();
	const lifecycle = Object.assign(new EventTarget(), {
		visibilityState: "hidden",
	});
	const session = recordingSession(controller, undefined, () => 0, lifecycle);

	lifecycle.dispatchEvent(new Event("visibilitychange"));

	assert.equal(session.expired(), false);
	assert.equal(session.interrupted, false);
	session.finish();
});

test("finishing a session detaches both lifecycle listeners", () => {
	const controller = new AbortController();
	const lifecycle = new EventTarget();
	const session = recordingSession(controller, undefined, () => 0, lifecycle);

	session.finish();
	lifecycle.dispatchEvent(new Event("freeze"));
	lifecycle.dispatchEvent(new Event("pagehide"));

	assert.equal(controller.signal.aborted, false);
	assert.equal(session.interrupted, false);
});
