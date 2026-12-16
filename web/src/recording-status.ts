export function recordingFailure(error: unknown, committed?: number) {
	const full = error instanceof Error && error.name === "QuotaExceededError";
	const message = full
		? "Storage is full. Free space or reduce the recording limit."
		: error instanceof Error
			? error.message
			: String(error);
	const recovery =
		committed === undefined
			? "Check History for committed frames."
			: committed === 0
				? "No frames were committed."
				: `History: ${committed} committed ${committed === 1 ? "frame" : "frames"}. Open History to replay or export.`;
	return `Recording interrupted. ${message} ${recovery}`;
}

// Track host delivery spacing, not trigger times or inferred missing samples.
export class RecordingStatus {
	private last?: number;
	private longest = 0;
	private slowest = 0;
	observe(completedMs: number, writeMs: number) {
		if (this.last !== undefined)
			this.longest = Math.max(this.longest, completedMs - this.last);
		this.last = completedMs;
		this.slowest = Math.max(this.slowest, writeMs);
	}
	summary() {
		if (this.last === undefined) return "";
		const interval = this.longest
			? ` · longest USB interval ${this.longest.toFixed(1)} ms`
			: "";
		return ` · longest write ${this.slowest.toFixed(1)} ms${interval}`;
	}
}
