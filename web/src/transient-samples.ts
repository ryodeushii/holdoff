import type { Transient } from "./transient.ts";

// Snap decimal roundoff only. Never count a fraction of a sample as a full hold.
export function intervals(duration: number, us: number) {
	const steps = duration / us;
	const nearest = Math.round(steps);
	return Math.abs(steps - nearest) <= 2 * Number.EPSILON * steps
		? nearest
		: Math.ceil(steps);
}

export function stats(values: Float64Array, start: number, end: number) {
	let min = Infinity,
		max = -Infinity,
		mean = 0,
		m2 = 0;
	for (let i = start; i < end; i++) {
		const value = values[i];
		min = Math.min(min, value);
		max = Math.max(max, value);
		const delta = value - mean;
		mean += delta / (i - start + 1);
		m2 += delta * (value - mean);
	}
	return { min, max, mean, m2 };
}

export function measureNoise(
	values: Float64Array,
	event: Transient,
	start: number,
	end: number,
) {
	if (end - start < 2) return;
	const noise = stats(values, start, end);
	event.noiseStart = start;
	event.noiseEnd = end;
	event.rms = Math.sqrt(noise.m2 / (end - start));
	event.pkpk = noise.max - noise.min;
}
