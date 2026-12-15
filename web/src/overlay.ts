import { points, type WaveTable } from "./arb.ts";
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

// Arbitrary tables may cross the midpoint many times. Fit only a cyclic
// shift, using a bounded subset, then measure errors over the full record.
function alignTable(
	g: Generator,
	table: WaveTable,
	samples: Float64Array,
	period: number,
) {
	const count = Math.min(192, samples.length);
	const indices = new Uint16Array(count),
		observed = new Float64Array(count);
	let low = Infinity,
		high = -Infinity;
	for (const value of samples) {
		low = Math.min(low, value);
		high = Math.max(high, value);
	}
	if (!(high - low >= g.vpp / 2)) return;
	for (let i = 0; i < count; i++) {
		// Avoid repeatedly probing the same phase on a coherent record.
		const index = Math.floor(
			((i + ((i * 0.61803398875) % 1)) * samples.length) / count,
		);
		indices[i] = Math.floor((index / period) * points) % points;
		observed[i] = (2 * (samples[index] - g.offset)) / g.vpp;
	}
	let best = Infinity,
		shift = 0;
	for (let k = 0; k < points; k++) {
		let cost = 0;
		for (let i = 0; i < count && cost < best; i++) {
			const delta = observed[i] - table.samples[(indices[i] + k) % points];
			cost += delta * delta;
		}
		if (cost < best) {
			best = cost;
			shift = k;
		}
	}
	const ideal = Float64Array.from(
		samples,
		(_, i) =>
			g.offset +
			(g.vpp / 2) *
				table.samples[(Math.floor((i / period) * points) + shift) % points],
	);
	const difference = arithmetic(samples, ideal, "-");
	let squares = 0;
	for (const v of difference) squares += v * v;
	return {
		ideal,
		difference,
		amplitudeError: high - low - g.vpp,
		rms: Math.sqrt(squares / samples.length),
		frequencyError: undefined,
		drift: undefined,
		thd: undefined,
	};
}

export function compareBurst(g: Generator, samples: Float64Array, us: number) {
	const period = 1e6 / (us * g.hz);
	if (!(period >= 16 && samples.length >= period)) return;
	if (g.shape === "Arbitrary")
		return g.table ? alignTable(g, g.table, samples, period) : undefined;
	let edgePhase = 0,
		jump = false,
		midpointStep = 0;
	switch (g.shape) {
		case "Square": {
			const duty = g.duty ?? 50;
			if ((period * Math.min(duty, 100 - duty)) / 100 < 1) return;
			jump = true;
			break;
		}
		case "Triangle": {
			const symmetry = g.symmetry ?? 50;
			// Interpolation needs a sample on each side of the midpoint
			// within the rising segment, not across the peak or reset.
			if ((period * Math.min(symmetry, 100 - symmetry)) / 100 < 2) return;
			edgePhase = symmetry / 200;
			break;
		}
		case "Ramp":
			edgePhase = 0.5;
			break;
		case "Falling ramp":
			jump = true;
			break;
		case "Staircase": {
			const steps = g.steps ?? 8;
			if (period < steps) return;
			edgePhase = Math.floor(steps / 2) / steps;
			// With an odd number of steps, detect the entrance to the zero
			// plateau using a threshold halfway from the previous level.
			if (steps % 2) midpointStep = 1 / (2 * (steps - 1));
			jump = true;
			break;
		}
	}
	let min = Infinity,
		max = -Infinity;
	for (const v of samples) {
		min = Math.min(min, v);
		max = Math.max(max, v);
	}
	const swing = max - min;
	if (!(swing >= g.vpp * 0.5)) return;
	const mid = (max + min) / 2,
		margin = swing * 0.1,
		threshold = mid - swing * midpointStep,
		rearm = Math.min(mid - margin, threshold);
	let armed = false,
		crossing = -1;
	const edges: number[] = [];
	for (let i = 1; i < samples.length; i++) {
		const prev = samples[i - 1],
			v = samples[i];
		if (prev < rearm) {
			armed = true;
			crossing = -1;
		}
		if (!armed || v < threshold) continue;
		// A jump is only known to occur between its two bracketing samples.
		if (prev < threshold)
			crossing = i - 1 + (jump ? 0.5 : (threshold - prev) / (v - prev));
		if (crossing >= 0 && v >= mid + margin) {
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
	const phase = edgePhase - (g.phase ?? 0) / 360;
	const ideal = Float64Array.from(samples, (_, i) =>
		voltage(g, (i - anchor) / period + phase),
	);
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
