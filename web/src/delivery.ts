const field = (n: number) => n.toFixed(1).padStart(6, "\u2007");

// Read latency excludes storage; completion-to-completion throughput includes it.
export class DeliveryStats {
	private readonly times: number[] = [];
	private frames = 0;
	private skipped = 0;
	private started = 0;
	private last = 0;
	private lastReport = "";
	observe(now: number, elapsed: number, skip: boolean) {
		if (!this.frames) this.started = now - elapsed;
		if (this.times.length === 100) {
			this.started = this.last;
			this.times.length = 0;
		}
		this.last = now;
		this.frames++;
		if (skip) this.skipped++;
		this.times.push(elapsed);
		if (this.frames === 1 || this.times.length % 10 === 0) return this.report();
		this.lastReport = "";
	}
	finish() {
		return this.lastReport || this.report();
	}
	private report() {
		const sorted = this.times.toSorted((a, b) => a - b),
			n = sorted.length;
		if (!n) return "";
		const range = `${this.frames - n + 1}–${this.frames}`.padEnd(15, "\u2007");
		const rate =
			this.last > this.started
				? field((1000 * n) / (this.last - this.started))
				: "     —";
		const median = (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2;
		const p95 = sorted[Math.ceil(n * 0.95) - 1];
		this.lastReport = `Frames ${range} · ${rate} fps · p50 ${field(median)} / p95 ${field(p95)} ms · ${String(this.skipped).padStart(7, "\u2007")} display skips`;
		return this.lastReport;
	}
}
