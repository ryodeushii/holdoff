export const failureLimit = 32;

export class FailureQuota {
	readonly limit: number;
	readonly extra: number;
	failures = 0;
	private after = 0;
	constructor(limit: number, extra: number) {
		this.limit = limit;
		this.extra = extra;
	}
	observe(firstFailure: number | undefined) {
		let sample: number | undefined;
		if (this.failures === this.limit) {
			if (this.after < this.extra) this.after++;
		} else if (firstFailure !== undefined && firstFailure >= 0) {
			sample = firstFailure;
			this.failures++;
		}
		return {
			sample,
			after: this.after,
			done: this.failures === this.limit && this.after === this.extra,
		};
	}
}
