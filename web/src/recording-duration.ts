export const recordingStopLabel = {
	duration: "Time limit reached",
	bytes: "Disk limit reached",
	frames: "Test frame limit reached",
	user: "Stopped manually",
	comparison: "Comparison stopped acquisition",
	failure: "Recording interrupted",
} as const;

export type RecordingStopReason = keyof typeof recordingStopLabel;

export type RecordingTiming = {
	requestedSeconds?: number;
	elapsedSeconds: number;
	stopReason: RecordingStopReason;
};

export function validRecordingSeconds(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 1 &&
		value <= 86400
	);
}

export function durationRun(startedMs: number, requestedSeconds?: number) {
	const budgetMs =
		requestedSeconds === undefined ? Infinity : requestedSeconds * 1000;
	return {
		remainingMs: (nowMs: number) => Math.max(0, budgetMs - (nowMs - startedMs)),
		finish(nowMs: number, stopReason: RecordingStopReason): RecordingTiming {
			return {
				...(requestedSeconds !== undefined && { requestedSeconds }),
				elapsedSeconds: (nowMs - startedMs) / 1000,
				stopReason,
			};
		},
	};
}
