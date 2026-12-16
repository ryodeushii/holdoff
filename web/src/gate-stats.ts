export const gateHistoryLimit = 128;

export class GateStats {
	private scope = "";
	private seen = new WeakSet<object>();
	private captures = new Set<string>();
	private values = new Float64Array(gateHistoryLimit);
	private length = 0;
	private next = 0;

	reset(frame?: object, capture?: string) {
		this.length = this.next = 0;
		this.seen = new WeakSet();
		this.captures.clear();
		if (frame) this.seen.add(frame);
		if (capture !== undefined) this.captures.add(capture);
	}

	add(
		frame: object,
		scope: string,
		value: number | undefined,
		capture?: string,
	) {
		if (scope !== this.scope) {
			this.reset();
			this.scope = scope;
		}
		if (this.seen.has(frame)) return;
		this.seen.add(frame);
		if (capture !== undefined) {
			if (this.captures.has(capture)) return;
			this.captures.add(capture);
			if (this.captures.size > gateHistoryLimit * 2) {
				const oldest = this.captures.values().next();
				if (!oldest.done) this.captures.delete(oldest.value);
			}
		}
		this.values[this.next] = value ?? NaN;
		this.next = (this.next + 1) % gateHistoryLimit;
		this.length = Math.min(this.length + 1, gateHistoryLimit);
	}

	summary() {
		let resolved = 0;
		let min = Infinity;
		let max = -Infinity;
		for (let i = 0; i < this.length; i++) {
			const value = this.values[i];
			if (!Number.isFinite(value)) continue;
			resolved++;
			min = Math.min(min, value);
			max = Math.max(max, value);
		}
		const total = this.length;
		if (!resolved) return { total, resolved };
		if (min === max)
			return { total, resolved, min, max, mean: min, deviation: 0 };
		// Center on the minimum to preserve small spreads. Fall back to zero
		// when computing offsets from the minimum would overflow.
		const span = max - min;
		const finiteSpan = Number.isFinite(span);
		const origin = finiteSpan ? min : 0;
		const scale = finiteSpan ? span : Math.max(-min, max);
		let count = 0;
		let mean = 0;
		let m2 = 0;
		for (let i = 0; i < total; i++) {
			const value = (this.values[i] - origin) / scale;
			if (!Number.isFinite(value)) continue;
			const delta = value - mean;
			mean += delta / ++count;
			m2 += delta * (value - mean);
		}
		return {
			total,
			resolved,
			min,
			max,
			mean: Math.min(max, Math.max(min, origin + mean * scale)),
			deviation: Math.sqrt(Math.min(1, m2 / resolved)) * scale,
		};
	}
}
