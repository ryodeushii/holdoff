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
) {
	const clock = durationRun(now(), seconds);
	let result: RecordingTiming | undefined;
	let reason: RecordingStopReason = "user";
	let timer: ReturnType<typeof setTimeout> | undefined;
	function stopped() {
		clearTimeout(timer);
		result = clock.finish(now(), reason);
	}
	function stop(cause: RecordingStopReason) {
		if (controller.signal.aborted) return;
		reason = cause;
		controller.abort();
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
		if (seconds !== undefined) arm();
	}
	return {
		expired,
		stop,
		finish() {
			clearTimeout(timer);
			controller.signal.removeEventListener("abort", stopped);
			return result ?? clock.finish(now(), reason);
		},
	};
}
