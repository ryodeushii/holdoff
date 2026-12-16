import { nearestCrossing } from "./edge-timing.ts";
import type { Frame } from "./record.ts";

export type Alignment = "start" | "trigger" | "rise" | "fall";
export type EnvelopePoint = { us: number; below: number; above: number };
export type ComparisonSettings = {
	input: number;
	reference: number;
	alignment: Alignment;
	shiftUs: number;
	tolerance: number;
	envelope?: EnvelopePoint[];
};

export function validEnvelope(value: unknown, lastUs: number): boolean {
	if (value === undefined) return true;
	if (
		!Array.isArray(value) ||
		value.length < 2 ||
		value.length > 64 ||
		!Number.isFinite(lastUs) ||
		lastUs < 0 ||
		Reflect.ownKeys(value).length !== value.length + 1
	)
		return false;
	// A decimal endpoint can round differently from (sample count - 1) × dt.
	const roundoff = 4 * Number.EPSILON * lastUs;
	let previous = -Infinity;
	for (let i = 0; i < value.length; i++) {
		const point = value[i];
		if (
			!Object.hasOwn(value, i) ||
			!point ||
			typeof point !== "object" ||
			Array.isArray(point) ||
			Reflect.ownKeys(point).length !== 3 ||
			!Object.hasOwn(point, "us") ||
			!Object.hasOwn(point, "below") ||
			!Object.hasOwn(point, "above")
		)
			return false;
		const { us, below, above } = point;
		if (
			!nonnegative(us) ||
			us <= previous ||
			!nonnegative(below) ||
			!nonnegative(above)
		)
			return false;
		if (
			us > lastUs &&
			(i !== value.length - 1 || previous >= lastUs || us - lastUs > roundoff)
		)
			return false;
		previous = us;
	}
	return true;
}

function nonnegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function allowanceAt(
	points: EnvelopePoint[],
	us: number,
	endUs: number,
	side: "below" | "above",
) {
	const last = points.length - 1;
	let lower = 0;
	let upper = last;
	if (us <= points[lower].us) return points[lower][side];
	if (us >= endUs) return points[last][side];
	while (upper - lower > 1) {
		const middle = (lower + upper) >> 1;
		if (us < points[middle].us) upper = middle;
		else lower = middle;
	}
	const a = points[lower],
		b = points[upper];
	const fraction = (us - a.us) / ((upper === last ? endUs : b.us) - a.us);
	return a[side] + fraction * (b[side] - a[side]);
}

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
			belowAt(sample: number): number;
			aboveAt(sample: number): number;
	  };

export function prepareComparison(
	reference: Frame,
	s: ComparisonSettings,
): AlignComparison {
	const source = reference.values[reference.channels.indexOf(s.reference)];
	const b = source && anchor(reference, source, s.alignment);
	const { envelope, tolerance } = s;
	const lastUs = source ? (source.length - 1) * reference.us : NaN;
	const valid = validEnvelope(envelope, lastUs);
	// Clamp a knot accepted by endpoint roundoff to the actual trace end.
	const endUs =
		envelope && valid
			? Math.min(lastUs, envelope[envelope.length - 1].us)
			: lastUs;
	const flat = () => tolerance;
	return (frame: Frame) => {
		const lane = frame.channels.indexOf(s.input);
		const measured = frame.values[lane];
		if (!measured || !source)
			return { error: "Choose an available channel on each trace." } as const;
		if (!Number.isFinite(s.shiftUs) || !nonnegative(tolerance))
			return {
				error: "Enter a finite shift and a nonnegative tolerance.",
			} as const;
		if (!valid)
			return {
				error:
					"Enter 2–64 ordered tolerance points within the reference trace.",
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
			belowAt: envelope
				? (sample: number) =>
						allowanceAt(envelope, sample * frame.us - shift, endUs, "below")
				: flat,
			aboveAt: envelope
				? (sample: number) =>
						allowanceAt(envelope, sample * frame.us - shift, endUs, "above")
				: flat,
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
	const { lane, measured, shift, valueAt, belowAt, aboveAt } = comparison;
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
		const magnitude = Math.abs(d);
		peak = Math.max(peak, magnitude);
		squares += d * d;
		if (magnitude > (d < 0 ? belowAt(i) : aboveAt(i))) {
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
		flatTolerance: s.envelope ? undefined : s.tolerance,
		belowAt,
		aboveAt,
	} as const;
}
export type Comparison = ReturnType<typeof compareSignals>;
