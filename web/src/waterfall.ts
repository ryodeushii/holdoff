import { type FftWindow, fftPlan } from "./spectrum.ts";

const MAX_SLICES = 192;
export const waterfallSizes = [64, 128, 256, 512, 1024, 2048] as const;

interface Slice {
	start: number;
	volts?: Float64Array;
}

export interface Waterfall {
	start: number;
	end: number;
	size: number;
	hop: number;
	binHz: number;
	slices: Slice[];
	valid: number;
	peakVolts: number;
}

export function waterfall(
	samples: Float64Array,
	start: number,
	end: number,
	us: number,
	size: number,
	taper: FftWindow,
): Waterfall | undefined {
	start = Math.max(0, start);
	end = Math.min(end, samples.length);
	if (
		!Number.isFinite(us) ||
		us <= 0 ||
		!waterfallSizes.some((value) => value === size) ||
		end - start < size
	)
		return;
	const last = end - size;
	const hop = Math.max(size / 2, Math.ceil((last - start) / (MAX_SLICES - 1)));
	const plan = fftPlan(size, taper);
	const slices: Slice[] = [];
	let valid = 0;
	let peakVolts = 0;
	let checked = start;
	let missing = start - 1;
	for (let at = start; ; at = Math.min(at + hop, last)) {
		// Check each newly covered sample; the last gap also invalidates
		// any overlapping window that still includes it.
		for (let i = Math.max(at, checked); i < at + size; ++i)
			if (!Number.isFinite(samples[i])) missing = i;
		checked = at + size;
		if (missing >= at) {
			slices.push({ start: at });
		} else {
			const { volts } = plan.transform(samples, at);
			for (const value of volts) peakVolts = Math.max(peakVolts, value);
			slices.push({ start: at, volts });
			++valid;
		}
		if (at === last) break;
	}
	return {
		start,
		end,
		size,
		hop,
		binHz: 1e6 / us / size,
		slices,
		valid,
		peakVolts,
	};
}
