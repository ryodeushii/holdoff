import { bounce } from "./bounce.ts";
import type { Frame } from "./record.ts";
import { settling } from "./settling.ts";
import { quantity } from "./units.ts";

type Base = {
	channel: number;
	holdUs: number;
	direction: "rising" | "falling" | "both";
	maxUs: number;
	faultsOnly: boolean;
};
export type Digital = Base & {
	kind: "bounce";
	low: number;
	high: number;
	activeLow: boolean;
	glitchUs: number;
	maxReversals: number;
	maxBreakUs: number;
};
export type Analog = Base & {
	kind: "settling";
	source: number;
	level: number;
	target: number | null;
	tailUs: number;
	tolerance: number;
	percent: boolean;
	strict: boolean;
};
export type TransientSpec = Digital | Analog;
// Sample indices belong to a single raw record. End indices are exclusive.
export type Transient = {
	start: number;
	end: number;
	rising: boolean;
	settled?: number;
	confirmed?: number;
	reason?: string;
	reversals?: number;
	longestUs?: number;
	shortestUs?: number;
	excluded?: number;
	excludedOnly?: boolean;
	target?: number;
	band?: number;
	overshoot?: number;
	undershoot?: number;
	ringCount?: number;
	late?: number;
	rms?: number;
	pkpk?: number;
	noiseStart?: number;
	noiseEnd?: number;
};

export function validateTransient(
	c: TransientSpec,
	channel: (id: number) => void,
) {
	channel(c.channel);
	if (!Number.isFinite(c.holdUs) || c.holdUs <= 0)
		throw Error("Enter a positive stable window in µs.");
	if (!Number.isFinite(c.maxUs) || c.maxUs < 0)
		throw Error("Enter a nonnegative settling limit in µs.");
	if (c.kind === "bounce") {
		if (!Number.isFinite(c.low) || !Number.isFinite(c.high) || c.low >= c.high)
			throw Error("Set two finite thresholds with low below high.");
		if (!Number.isFinite(c.glitchUs) || c.glitchUs < 0 || c.glitchUs > c.holdUs)
			throw Error("Glitch width must be between zero and the stable window.");
		if (
			!Number.isSafeInteger(c.maxReversals) ||
			c.maxReversals < 0 ||
			!Number.isFinite(c.maxBreakUs) ||
			c.maxBreakUs < 0
		)
			throw Error(
				"Use a nonnegative whole reversal count and nonnegative interruption limit.",
			);
	} else {
		channel(c.source);
		if (!Number.isFinite(c.level))
			throw Error("Enter a start threshold in volts.");
		if (!Number.isFinite(c.tolerance) || c.tolerance <= 0)
			throw Error("Enter a positive tolerance.");
		if (
			c.target === null
				? !Number.isFinite(c.tailUs) || c.tailUs <= 0
				: !Number.isFinite(c.target)
		)
			throw Error("Enter a finite target or a positive tail duration.");
	}
}
function transientDescription(c: TransientSpec, display: boolean) {
	let rule: string;
	if (c.kind === "bounce") {
		const contact = display
			? `${quantity(c.low, "V")} to ${quantity(c.high, "V")}`
			: `${c.low}–${c.high} V`;
		rule = `contact ${contact} · ${c.activeLow ? "active low" : "active high"}`;
	} else {
		const level = display ? quantity(c.level, "V") : `${c.level} V`;
		const target =
			c.target === null
				? "tail estimate"
				: display
					? quantity(c.target, "V")
					: `${c.target} V`;
		const tolerance = display
			? quantity(c.tolerance, c.percent ? "%" : "V")
			: `${c.tolerance}${c.percent ? "%" : " V"}`;
		rule = `start CH${c.source} at ${level} · ${target} ±${tolerance}`;
	}
	const hold = display ? quantity(c.holdUs, "µs") : `${c.holdUs} µs`;
	return `CH${c.channel} ${c.direction} · ${rule} · stable ${hold} · ${c.faultsOnly ? "failures only" : "confirmed events"}`;
}

export function describeTransient(c: TransientSpec) {
	return transientDescription(c, false);
}

export function displayTransient(c: TransientSpec) {
	return transientDescription(c, true);
}
export function transitions(
	frame: Pick<Frame, "channels" | "values" | "us">,
	c: TransientSpec,
	limit = Infinity,
) {
	return c.kind === "bounce"
		? bounce(frame, c, limit)
		: settling(frame, c, limit);
}
export function transitionLabel(c: TransientSpec, rising: boolean) {
	return c.kind === "bounce"
		? rising !== c.activeLow
			? "Press"
			: "Release"
		: rising
			? "Rising"
			: "Falling";
}
export function duration(t: Transient, us: number) {
	return t.settled === undefined ? undefined : (t.settled - t.start) * us;
}
function exceeds(value: number, limit: number) {
	return value - limit > 4 * Number.EPSILON * Math.max(value, limit);
}
export function verdict(t: Transient, c: TransientSpec, us: number) {
	if (t.excludedOnly) return "Excluded";
	const elapsed = duration(t, us);
	if (t.reason || elapsed === undefined || t.confirmed === undefined)
		return "Incomplete";
	if (exceeds(elapsed, c.maxUs)) return "Too slow";
	if (c.kind === "bounce") {
		if ((t.reversals ?? 0) > c.maxReversals) return "Reversals";
		if (exceeds(t.longestUs ?? 0, c.maxBreakUs)) return "Interruption";
	}
	return "Pass";
}
export function displayTransientMatch(
	event: Transient,
	spec: TransientSpec,
	us: number,
) {
	const { settled, confirmed } = event;
	if (settled === undefined || confirmed === undefined) return "";
	const options = { resolution: us };
	return `${transitionLabel(spec, event.rising)} · ${quantity((settled - event.start) * us, "µs", options)} to settle · confirmed at ${quantity(confirmed * us, "µs", options)} · ${verdict(event, spec, us)}`;
}

export const fmt = (v: number) => Number(v.toPrecision(7));
export function transientMatches(
	frame: Pick<Frame, "channels" | "values" | "us">,
	c: TransientSpec,
	limit: number,
) {
	const hits = [];
	for (const t of transitions(frame, c)) {
		if (t.settled === undefined || t.confirmed === undefined || t.reason)
			continue;
		const status = verdict(t, c, frame.us);
		if (c.faultsOnly && status === "Pass") continue;
		const detail = `${transitionLabel(c, t.rising)} · ${fmt((t.settled - t.start) * frame.us)} µs to settle · confirmed at ${fmt(t.confirmed * frame.us)} µs · ${status}`;
		hits.push({ start: t.start, end: t.end, detail, transient: t });
		if (hits.length >= limit) break;
	}
	return hits;
}
