// A short unanimous batch suffices far from the transition. Near it, collect
// a fixed 16 frames before classifying. No polling until a desired outcome.
export const screeningFrames = 4;
export const boundaryFrames = 16;
export function nearBoundary(frames: readonly number[]) {
	return frames.some(
		(x) => Math.abs(x - 0.5) <= 0.25 || Math.abs(x - 254.6) <= 0.25,
	);
}

// The middle order statistics describe observed variation, not a confidence
// guarantee: adjacent acquisitions can share interference or thermal drift.
export function railEstimate(frames: readonly number[], high: boolean) {
	if (frames.length !== screeningFrames && frames.length !== boundaryFrames)
		throw Error("Incomplete rail measurement.");
	const sorted = frames.toSorted((a, b) => a - b);
	const trim = sorted.length === boundaryFrames ? 3 : 0;
	const mid = sorted.length / 2;
	const median = (sorted[mid - 1] + sorted[mid]) / 2;
	const low = sorted[trim],
		upper = sorted[sorted.length - 1 - trim];
	const spread = sorted[sorted.length - 1] - sorted[0];
	const threshold = high ? 254.6 : 0.5;
	let clipped: boolean | undefined;
	if (
		spread <= 1 &&
		(frames.length === boundaryFrames || !nearBoundary(frames))
	) {
		if (upper < threshold) clipped = !high;
		else if (low > threshold) clipped = high;
	}
	return { median, low, upper, spread, clipped };
}
