import { type Generator, voltage } from "./burst.ts";
import { arithmetic } from "./measure.ts";

// Integrate a whole number of measured cycles. Fractional endpoints avoid
// leaking the fundamental into the harmonics on non-coherent records.
function sineThd(
	samples: Float64Array,
	start: number,
	end: number,
	cycles: number,
) {
	const steps = Math.round(end - start);
	let fundamental = 0,
		harmonics = 0;
	for (let h = 1; h <= 5; h++) {
		let re = 0,
			im = 0;
		for (let i = 0; i < steps; i++) {
			const x = start + (i * (end - start)) / steps,
				j = Math.floor(x);
			const v = samples[j] + (samples[j + 1] - samples[j]) * (x - j);
			const angle = (2 * Math.PI * h * cycles * i) / steps;
			re += v * Math.cos(angle);
			im += v * Math.sin(angle);
		}
		const power = re * re + im * im;
		if (h === 1) fundamental = power;
		else harmonics += power;
	}
	return fundamental > 0 ? 100 * Math.sqrt(harmonics / fundamental) : undefined;
}

export function compareBurst(g: Generator, samples: Float64Array, us: number) {
	const period = 1e6 / (us * g.hz);
	if (period < 16 || samples.length < period) return;
	let min = Infinity,
		max = -Infinity;
	for (const v of samples) {
		min = Math.min(min, v);
		max = Math.max(max, v);
	}
	const swing = max - min;
	if (!(swing >= g.vpp * 0.5)) return;
	const mid = (max + min) / 2,
		margin = swing * 0.1;
	let armed = false,
		crossing = -1;
	const edges: number[] = [];
	for (let i = 0; i < samples.length; i++) {
		const v = samples[i];
		if (v < mid - margin) armed = true;
		if (!armed || v < mid) continue;
		if (samples[i - 1] < mid)
			crossing = i - 1 + (mid - samples[i - 1]) / (v - samples[i - 1]);
		if (v >= mid + margin) {
			edges.push(crossing);
			armed = false;
		}
	}
	if (!edges.length) return;
	const anchor = edges.reduce((a, b) =>
		Math.abs(a - samples.length / 2) <= Math.abs(b - samples.length / 2)
			? a
			: b,
	);
	const phase = g.shape === "Triangle" ? 0.25 : g.shape === "Ramp" ? 0.5 : 0;
	const ideal = Float64Array.from(samples, (_, i) => {
		const p = (i - anchor) / period + phase;
		return voltage(g, p - Math.floor(p));
	});
	const difference = arithmetic(samples, ideal, "-");
	let sum = 0;
	for (const v of difference) sum += v * v;
	const cycles = edges.length - 1,
		first = edges[0],
		last = edges[cycles];
	// A missed edge or truncated train is not evidence of a frequency change.
	const regular =
		cycles > 0 &&
		edges.every(
			(edge, i) => !i || Math.abs((edge - edges[i - 1]) / period - 1) < 0.2,
		);
	return {
		ideal,
		difference,
		amplitudeError: swing - g.vpp,
		rms: Math.sqrt(sum / samples.length),
		frequencyError: regular
			? (1e6 * cycles) / ((last - first) * us) - g.hz
			: undefined,
		drift: regular ? 360 * (cycles - (last - first) / period) : undefined,
		thd:
			regular && g.shape === "Sine"
				? sineThd(samples, first, last, cycles)
				: undefined,
	};
}
