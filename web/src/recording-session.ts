import {
	durationRun,
	type RecordingStopReason,
	type RecordingTiming,
} from "./recording-duration.ts";

// Storage commits are never interrupted. The timer stops an idle trigger wait;
// the frame check covers delayed timers when the browser throttles a tab.
export function recordingSession(
	controller: AbortController,
	seconds?: number,
	now = () => performance.now(),
	lifecycle?: EventTarget,
) {
	const clock = durationRun(now(), seconds);
	let result: RecordingTiming | undefined;
	let reason: RecordingStopReason = "user";
	let timer: ReturnType<typeof setTimeout> | undefined;
	let interrupted = false;
	function stopped() {
		clearTimeout(timer);
		result = clock.finish(now(), reason);
	}
	function stop(cause: RecordingStopReason) {
		if (controller.signal.aborted) return;
		reason = cause;
		controller.abort();
	}
	function interrupt() {
		// Acquisition may have stopped while a storage commit is still settling.
		interrupted = true;
		stop("failure");
	}
	function expired() {
		if (controller.signal.aborted) return true;
		if (clock.remainingMs(now()) > 0) return false;
		stop("duration");
		return true;
	}
	function arm() {
		const left = clock.remainingMs(now());
		if (left <= 0) stop("duration");
		else timer = setTimeout(arm, Math.ceil(left));
	}
	if (controller.signal.aborted) stopped();
	else {
		controller.signal.addEventListener("abort", stopped, { once: true });
		// A window listener also catches the document's non-bubbling freeze.
		lifecycle?.addEventListener("freeze", interrupt, { capture: true });
		lifecycle?.addEventListener("pagehide", interrupt, { capture: true });
		if (seconds !== undefined) arm();
	}
	return {
		expired,
		stop,
		get interrupted() {
			return interrupted;
		},
		finish() {
			clearTimeout(timer);
			controller.signal.removeEventListener("abort", stopped);
			lifecycle?.removeEventListener("freeze", interrupt, { capture: true });
			lifecycle?.removeEventListener("pagehide", interrupt, { capture: true });
			return result ?? clock.finish(now(), reason);
		},
	};
}
