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
	let best: number | undefined;
	for (let i = 1; i < row.length; i++) {
		const a = row[i - 1],
			b = row[i];
		if (
			alignment === "rise" ? a < level && b >= level : a > level && b <= level
		) {
			const index = i - 1 + (level - a) / (b - a);
			if (
				best === undefined ||
				Math.abs(index - center) < Math.abs(best - center)
			)
				best = index;
		}
	}
	return best;
}

export function compareSignals(
	frame: Frame,
	reference: Frame,
	s: ComparisonSettings,
) {
	const lane = frame.channels.indexOf(s.input),
		measured = frame.values[lane],
		source = reference.values[reference.channels.indexOf(s.reference)];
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
	const a = anchor(frame, measured, s.alignment),
		b = anchor(reference, source, s.alignment);
	if (a === undefined || b === undefined)
		return {
			error:
				s.alignment === "trigger"
					? "Both records need trigger positions. Choose Start or an edge."
					: "No matching edge in both signals.",
		} as const;
	const shift = a * frame.us - b * reference.us + s.shiftUs;
	const aligned = new Float64Array(measured.length),
		delta = new Float64Array(measured.length);
	let compared = 0,
		failures = 0,
		firstFailure = -1,
		peak = 0,
		squares = 0,
		interpolated = false;
	for (let i = 0; i < measured.length; i++) {
		const index = (i * frame.us - shift) / reference.us,
			nearest = Math.round(index);
		let value = NaN;
		if (Math.abs(index - nearest) < 1e-8) {
			value = source[nearest] ?? NaN;
		} else if (index >= 0 && index < source.length - 1) {
			const j = Math.floor(index);
			value = source[j] + (index - j) * (source[j + 1] - source[j]);
			interpolated = true;
		}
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
		interpolated,
		lane,
		tolerance: s.tolerance,
	} as const;
}
export type Comparison = ReturnType<typeof compareSignals>;
