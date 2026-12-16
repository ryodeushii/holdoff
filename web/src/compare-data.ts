import { nearestCrossing } from "./edge-timing.ts";
import type { Frame } from "./record.ts";

export type Alignment = "start" | "trigger" | "rise" | "fall";
export type ComparisonSettings = {
	input: number;
	reference: number;
	alignment: Alignment;
	shiftUs: number;
	tolerance: number;
};

// Choose the midpoint crossing nearest nominal T (or the record center).
function anchor(frame: Frame, row: Float64Array, alignment: Alignment) {
	if (alignment === "start") return 0;
	const trigger = frame.triggered ? frame.trigger?.sample : undefined;
	if (alignment === "trigger") return trigger;
	let min = Infinity,
		max = -Infinity;
	for (const v of row)
		if (Number.isFinite(v)) {
			min = Math.min(v, min);
			max = Math.max(v, max);
		}
	if (!(max > min)) return;
	const level = (min + max) / 2,
		center = trigger ?? row.length / 2;
	return nearestCrossing(row, center, level, alignment === "fall");
}

export type AlignComparison = (frame: Frame) =>
	| { error: string }
	| {
			error?: undefined;
			lane: number;
			measured: Float64Array;
			shift: number;
			readonly interpolated: boolean;
			valueAt(sample: number): number;
	  };

export function prepareComparison(
	reference: Frame,
	s: ComparisonSettings,
): AlignComparison {
	const source = reference.values[reference.channels.indexOf(s.reference)];
	const b = source && anchor(reference, source, s.alignment);
	return (frame: Frame) => {
		const lane = frame.channels.indexOf(s.input);
		const measured = frame.values[lane];
		if (!measured || !source)
			return { error: "Choose an available channel on each trace." } as const;
		if (
			!Number.isFinite(s.shiftUs) ||
			!Number.isFinite(s.tolerance) ||
			s.tolerance < 0
		)
			return {
				error: "Enter a finite shift and a nonnegative tolerance.",
			} as const;
		const a = anchor(frame, measured, s.alignment);
		if (a === undefined || b === undefined)
			return {
				error:
					s.alignment === "trigger"
						? "Both records need trigger positions. Choose Start or an edge."
						: "No matching edge in both signals.",
			} as const;
		const shift = a * frame.us - b * reference.us + s.shiftUs;
		let interpolated = false;
		return {
			lane,
			measured,
			shift,
			get interpolated() {
				return interpolated;
			},
			valueAt(sample: number) {
				const index = (sample * frame.us - shift) / reference.us;
				const nearest = Math.round(index);
				if (Math.abs(index - nearest) < 1e-8) return source[nearest] ?? NaN;
				if (!(index >= 0 && index < source.length - 1)) return NaN;
				const j = Math.floor(index);
				interpolated = true;
				return source[j] + (index - j) * (source[j + 1] - source[j]);
			},
		} as const;
	};
}

export function compareSignals(
	frame: Frame,
	reference: Frame,
	s: ComparisonSettings,
) {
	const comparison = prepareComparison(reference, s)(frame);
	if (comparison.error !== undefined)
		return { error: comparison.error } as const;
	const { lane, measured, shift, valueAt } = comparison;
	const aligned = new Float64Array(measured.length),
		delta = new Float64Array(measured.length);
	let compared = 0,
		failures = 0,
		firstFailure = -1,
		peak = 0,
		squares = 0;
	for (let i = 0; i < measured.length; i++) {
		const value = valueAt(i);
		aligned[i] = value;
		const d = measured[i] - value;
		delta[i] = d;
		if (!Number.isFinite(d)) continue;
		compared++;
		peak = Math.max(peak, Math.abs(d));
		squares += d * d;
		if (Math.abs(d) > s.tolerance) {
			if (!failures) firstFailure = i;
			failures++;
		}
	}
	return {
		measured,
		aligned,
		delta,
		shift,
		compared,
		failures,
		firstFailure,
		peak,
		rms: Math.sqrt(squares / compared),
		interpolated: comparison.interpolated,
		lane,
		tolerance: s.tolerance,
	} as const;
}
export type Comparison = ReturnType<typeof compareSignals>;
