import type { SweepEvidence, SweepPoint } from "./sweep.ts";
import type { SweepRecord } from "./sweep-file.ts";

export const plotLeft = 44,
	plotRight = 10;
export function frequencyScale(plan: SweepRecord["plan"]) {
	const scale = plan.log ? Math.log10 : (v: number) => v;
	const lo = scale(Math.min(plan.start, plan.end)),
		hi = scale(Math.max(plan.start, plan.end));
	return (hz: number) => (hi === lo ? 0.5 : (scale(hz) - lo) / (hi - lo));
}
/** Steps a zoomable frequency axis is counted in; a step is far smaller than a pixel. */
export const FREQUENCY_STEPS = 1 << 16;
/** The closest zoom shows this many steps: 1/64 of the planned range. */
export const FREQUENCY_MINIMUM = FREQUENCY_STEPS / 64;
/** The frequency at `fraction` of the way along the plan's axis; the inverse of `frequencyScale`. */
export function frequencyAt(plan: SweepRecord["plan"], fraction: number) {
	const lo = Math.min(plan.start, plan.end),
		hi = Math.max(plan.start, plan.end);
	return plan.log ? lo * (hi / lo) ** fraction : lo + (hi - lo) * fraction;
}
/** The part of a frequency axis a zoomed chart shows, counted in `FREQUENCY_STEPS` across the whole plan. */
type FrequencyRange = { first: number; span: number };
/** Where a point at `fraction` across a zoomed chart sits along the whole plan, as `frequencyScale` counts it. */
export const planFraction = (view: FrequencyRange, fraction: number) =>
	(view.first + fraction * view.span) / FREQUENCY_STEPS;
export function frequencyView(plan: SweepRecord["plan"], view: FrequencyRange) {
	const scale = frequencyScale(plan);
	return {
		/** Where `hz` sits across the chart: 0 at its left edge, 1 at its right. */
		across: (hz: number) =>
			(scale(hz) * FREQUENCY_STEPS - view.first) / view.span,
		/** The frequency at `fraction` across the chart. */
		at: (fraction: number) => frequencyAt(plan, planFraction(view, fraction)),
	};
}
export function phaseDifference(a: number, b: number) {
	return ((a - b + 540) % 360) - 180;
}
export function sameInput(
	a: SweepEvidence["reference"],
	b: SweepEvidence["reference"],
) {
	return (
		a.channel === b.channel &&
		a.volts === b.volts &&
		a.probe === b.probe &&
		a.ac === b.ac &&
		(a.bandwidth ?? false) === (b.bandwidth ?? false) &&
		(a.position ?? 128) === (b.position ?? 128)
	);
}
export function sameConversion(a: SweepEvidence, b: SweepEvidence) {
	return (
		a.conversionVersion === b.conversionVersion &&
		(a.calibration === b.calibration ||
			JSON.stringify(a.calibration) === JSON.stringify(b.calibration))
	);
}
export function normalized(
	record: SweepRecord,
	base: SweepRecord,
): SweepPoint[] {
	if (
		!record.plan.reference ||
		record.plan.reference !== base.plan.reference ||
		record.plan.response !== base.plan.response
	)
		throw Error("Use the same reference and response channels.");
	if (record.vpp !== base.vpp || record.offset !== base.offset)
		throw Error("Use the same requested Vpp and DC offset.");
	const index = new Map(base.points.map((p) => [p.hz, p]));
	return record.points.map((point) => {
		const ref = index.get(point.hz);
		const missing = (issue: string) => ({
			...point,
			gainDb: undefined,
			phaseDeg: undefined,
			issue,
		});
		if (point.issue) return point;
		if (!ref) return missing("No exact baseline frequency");
		if (ref.issue) return missing("Flagged baseline point");
		const a = point.evidence,
			b = ref.evidence;
		if (!a || !b || !a.fittedSamples || !b.fittedSamples)
			return missing("Missing fit evidence");
		if (
			a.timeUs !== b.timeUs ||
			!sameConversion(a, b) ||
			!sameInput(a.reference, b.reference) ||
			!sameInput(a.response, b.response)
		)
			return missing("Input settings or timebase differ");
		if (
			point.gainDb === undefined ||
			point.phaseDeg === undefined ||
			ref.gainDb === undefined ||
			ref.phaseDeg === undefined
		)
			return missing("Missing measurement");
		return {
			...point,
			gainDb: point.gainDb - ref.gainDb,
			phaseDeg: phaseDifference(point.phaseDeg, ref.phaseDeg),
		};
	});
}

// Search outward from the chosen passband sample, never across an invalid fit.
export function cutoff(points: SweepPoint[], anchor: number, log: boolean) {
	const start = points[anchor]?.gainDb;
	if (start === undefined) return;
	const target = start - 3;
	function crossing(step: number) {
		for (let i = anchor + step; points[i]; i += step) {
			const prev = points[i - step],
				next = points[i];
			const a = prev.gainDb,
				b = next.gainDb;
			if (a === undefined || b === undefined) return;
			if (b > target) continue;
			const f = (target - a) / (b - a);
			return log
				? prev.hz * (next.hz / prev.hz) ** f
				: prev.hz + (next.hz - prev.hz) * f;
		}
	}
	const direction = points[0].hz < points[points.length - 1].hz ? 1 : -1;
	return { target, lower: crossing(-direction), upper: crossing(direction) };
}
