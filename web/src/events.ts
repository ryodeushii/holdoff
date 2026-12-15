import {
	describeProtocol,
	type ProtocolCondition,
	protocolMatches,
	validateProtocolCondition,
} from "./protocol-events.ts";
import type { Frame } from "./record.ts";
import {
	describeTransient,
	type Transient,
	type TransientSpec,
	transientMatches,
	validateTransient,
} from "./transient.ts";

type Channel = 1 | 2 | 3 | 4;
type Threshold = { channel: Channel; level: number };
type Edge = Threshold & { slope: "rising" | "falling" };
type Level = Threshold & { state: "high" | "low" };
type Polarity = "positive" | "negative";
type Band = { channel: Channel; low: number; high: number };
type TimeRange = { minUs: number; maxUs: number };
type Width =
	| { comparison: "above" | "below"; us: number }
	| ({ comparison: "range" } & TimeRange);

export type Condition =
	| TransientSpec
	| ({ kind: "edge" } & Edge)
	| ({ kind: "pulse"; polarity: Polarity; width: Width } & Threshold)
	| ({ kind: "period" } & Edge & TimeRange)
	| ({ kind: "jitter"; maxUs: number } & Edge)
	| { kind: "logic"; operator: "and"; first: Edge; second: Level }
	| { kind: "logic"; operator: "or"; first: Edge; second: Edge }
	| ({ kind: "sequence"; first: Edge; second: Edge } & TimeRange)
	| ({ kind: "window"; direction: "entry" | "exit" } & Band)
	| ({ kind: "runt"; polarity: Polarity } & Band)
	| ({ kind: "timeout"; durationUs: number } & Level)
	| ProtocolCondition;

/** A half-open interval of sample indices in a single frame. */
export type Match = {
	start: number;
	end: number;
	detail?: string;
	transient?: Transient;
};

export function validateCondition(
	c: Condition,
	channels: readonly number[],
): void {
	if (!channels.length)
		throw new Error(
			"Enable a physical input or open a capture with CH1 to CH4.",
		);
	function channel(id: number) {
		if (!Number.isInteger(id) || id < 1 || id > 4)
			throw new Error("Select a physical input from CH1 to CH4.");
		if (!channels.includes(id))
			throw new Error(
				`CH${id} is not available. Select a channel in the current capture or enable that input.`,
			);
	}
	function volts(value: number, label: string) {
		if (!Number.isFinite(value))
			throw new Error(`Enter a finite voltage for ${label}.`);
	}
	function threshold(input: Threshold, label: string) {
		channel(input.channel);
		volts(input.level, label);
	}
	function time(value: number, label: string, allowZero = false) {
		if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0))
			throw new Error(
				`Enter a ${label} ${allowZero ? "of zero or more" : "greater than zero"} in µs.`,
			);
	}
	function bounds(range: TimeRange, name: string) {
		time(range.minUs, `minimum ${name}`, true);
		time(range.maxUs, `maximum ${name}`);
		if (range.maxUs < range.minUs)
			throw new Error(
				`Set the maximum ${name} to at least the minimum ${name}.`,
			);
	}

	switch (c.kind) {
		case "bounce":
		case "settling":
			validateTransient(c, channel);
			break;
		case "protocol":
			validateProtocolCondition(c, channel);
			break;
		case "edge":
			threshold(c, "the threshold");
			break;
		case "pulse":
			threshold(c, "the threshold");
			if (c.width.comparison === "range") bounds(c.width, "width");
			else time(c.width.us, "pulse width");
			break;
		case "jitter":
			threshold(c, "the threshold");
			time(c.maxUs, "maximum cycle difference", true);
			break;
		case "period":
			threshold(c, "the threshold");
			bounds(c, "period");
			break;
		case "logic":
			threshold(c.first, "the first threshold");
			threshold(c.second, "the second threshold");
			if (c.first.channel === c.second.channel)
				throw new Error("Select different inputs for the logic condition.");
			break;
		case "sequence":
			threshold(c.first, "the first threshold");
			threshold(c.second, "the second threshold");
			bounds(c, "delay");
			break;
		case "window":
		case "runt":
			channel(c.channel);
			volts(c.low, "the lower threshold");
			volts(c.high, "the upper threshold");
			if (c.high <= c.low)
				throw new Error("Set the upper threshold above the lower threshold.");
			break;
		case "timeout":
			threshold(c, "the threshold");
			time(c.durationUs, "hold time");
			break;
	}
}

function edgeText(input: Edge) {
	return `CH${input.channel} ${input.slope} through ${input.level} V`;
}

function stateText(input: Level) {
	const relation = input.state === "high" ? "at or above" : "below";
	return `CH${input.channel} ${relation} ${input.level} V`;
}

export function describeCondition(c: Condition): string {
	switch (c.kind) {
		case "bounce":
		case "settling":
			return describeTransient(c);
		case "protocol":
			return describeProtocol(c);
		case "edge":
			return edgeText(c);
		case "pulse": {
			const { width } = c;
			const duration =
				width.comparison === "range"
					? `${width.minUs}–${width.maxUs} µs inclusive`
					: `${width.comparison === "above" ? "longer" : "shorter"} than ${width.us} µs`;
			return `CH${c.channel} ${c.polarity} pulse at ${c.level} V, ${duration}`;
		}
		case "jitter":
			return `${edgeText(c)}, adjacent periods differ by more than ${c.maxUs} µs`;
		case "period":
			return `${edgeText(c)}, period outside ${c.minUs}–${c.maxUs} µs (inclusive limits)`;
		case "logic":
			return `${edgeText(c.first)} ${c.operator === "and" ? `while ${stateText(c.second)}` : `or ${edgeText(c.second)}`}`;
		case "sequence":
			return `${edgeText(c.second)} after ${edgeText(c.first)}, delay ${c.minUs}–${c.maxUs} µs inclusive`;
		case "window":
			return `CH${c.channel} ${c.direction === "entry" ? "enters" : "leaves"} the ${c.low}–${c.high} V window`;
		case "runt":
			return `CH${c.channel} ${c.polarity} runt: crosses ${c.polarity === "positive" ? c.low : c.high} V and returns without reaching ${c.polarity === "positive" ? c.high : c.low} V`;
		case "timeout":
			return `${stateText(c)} for at least ${c.durationUs} µs`;
	}
}

function crossesLevel(before: number, after: number, edge: Edge) {
	return edge.slope === "rising"
		? before < edge.level && after >= edge.level
		: before >= edge.level && after < edge.level;
}

function crossed(values: Float64Array, i: number, edge: Edge) {
	const before = values[i - 1];
	const after = values[i];
	return (
		Number.isFinite(before) &&
		Number.isFinite(after) &&
		crossesLevel(before, after, edge)
	);
}

function holds(value: number, input: Level) {
	return (
		Number.isFinite(value) &&
		(input.state === "high" ? value >= input.level : value < input.level)
	);
}

// Snap only floating-point roundoff, not a threshold between samples.
function sampleCount(duration: number, us: number) {
	const count = duration / us;
	const nearest = Math.round(count);
	return Math.abs(nearest - count) <= 2 * Number.EPSILON * Math.abs(count)
		? nearest
		: count;
}

/**
 * Find matches in one record.
 *
 * A period interpolates crossing times and includes both sample brackets.
 * A sequence includes both edge samples. A pulse or runt excludes its return
 * sample. A timeout ends after the first sample that confirms the hold.
 */
export function matches(
	frame: Pick<Frame, "channels" | "values" | "us">,
	condition: Condition,
	limit = 512,
): Match[] {
	limit = Math.floor(limit);
	if (!(limit > 0)) return [];
	const c = condition;
	if (c.kind === "protocol") return protocolMatches(frame, c, limit);
	if (c.kind === "bounce" || c.kind === "settling")
		return transientMatches(frame, c, limit);
	const result: Match[] = [];
	const { us } = frame;
	const firstChannel = "first" in c ? c.first.channel : c.channel;
	const values = frame.values[frame.channels.indexOf(firstChannel)];
	if (!values) return result;

	switch (c.kind) {
		case "edge":
			for (let i = 1; i < values.length && result.length < limit; i++)
				if (crossed(values, i, c)) result.push({ start: i, end: i + 1 });
			break;
		case "jitter":
		case "period": {
			let previous = values[0];
			let priorPeriod = 0,
				priorStart = -1;
			let lastCrossing = -1;
			let lastFraction = 0;
			for (let i = 1; i < values.length && result.length < limit; i++) {
				const value = values[i];
				if (!Number.isFinite(value)) lastCrossing = priorStart = -1;
				else if (
					Number.isFinite(previous) &&
					crossesLevel(previous, value, c)
				) {
					const fraction = (c.level - previous) / (value - previous);
					if (lastCrossing >= 0) {
						const periodUs =
							(i - lastCrossing + (fraction - lastFraction)) * us;
						// Ignore roundoff at inclusive limits, not fractions of a sample.
						const roundoff = 2 * Number.EPSILON * periodUs;
						if (c.kind === "jitter") {
							const delta = Math.abs(periodUs - priorPeriod);
							if (
								priorStart >= 0 &&
								delta - c.maxUs > roundoff + 2 * Number.EPSILON * priorPeriod
							)
								result.push({
									start: priorStart,
									end: i + 1,
									detail: `Cycle difference ${Number(delta.toPrecision(8))} µs (${Number(priorPeriod.toPrecision(8))} → ${Number(periodUs.toPrecision(8))} µs)`,
								});
							priorPeriod = periodUs;
							priorStart = lastCrossing - 1;
						} else {
							const short = c.minUs - periodUs > roundoff;
							if (short || periodUs - c.maxUs > roundoff) {
								const rounded = Number(periodUs.toPrecision(8));
								const displayUs = (
									short
										? rounded < c.minUs
										: rounded > c.maxUs
								)
									? rounded
									: periodUs;
								result.push({
									start: lastCrossing - 1,
									end: i + 1,
									detail: `Period ${displayUs} µs (${short ? "below minimum" : "above maximum"})`,
								});
							}
						}
					}
					lastCrossing = i;
					lastFraction = fraction;
				}
				previous = value;
			}
			break;
		}
		case "logic": {
			const other = frame.values[frame.channels.indexOf(c.second.channel)];
			if (!other) break;
			const end =
				c.operator === "and"
					? Math.min(values.length, other.length)
					: Math.max(values.length, other.length);
			for (let i = 1; i < end && result.length < limit; i++) {
				const edge = crossed(values, i, c.first);
				const hit =
					c.operator === "and"
						? edge && holds(other[i], c.second)
						: edge || crossed(other, i, c.second);
				if (hit) result.push({ start: i, end: i + 1 });
			}
			break;
		}
		case "sequence": {
			const other = frame.values[frame.channels.indexOf(c.second.channel)];
			if (!other) break;
			const end = Math.min(values.length, other.length);
			const min = Math.max(1, Math.ceil(sampleCount(c.minUs, us)));
			const max = Math.floor(sampleCount(c.maxUs, us));
			let nextFirst = 1;
			for (let i = 0; i < end && result.length < limit; i++) {
				if (!Number.isFinite(values[i]) || !Number.isFinite(other[i])) {
					nextFirst = i + 2;
					continue;
				}
				if (!crossed(other, i, c.second)) continue;
				// Keep too-recent candidates for later second edges.
				nextFirst = Math.max(nextFirst, i - max);
				while (nextFirst <= i - min) {
					const start = nextFirst++;
					if (crossed(values, start, c.first)) {
						result.push({ start, end: i + 1 });
						break;
					}
				}
			}
			break;
		}
		case "window": {
			let previous = NaN;
			for (let i = 0; i < values.length && result.length < limit; i++) {
				const value = values[i];
				if (Number.isFinite(previous) && Number.isFinite(value)) {
					const wasInside = previous >= c.low && previous <= c.high;
					const inside = value >= c.low && value <= c.high;
					if (inside !== wasInside && inside === (c.direction === "entry"))
						result.push({ start: i, end: i + 1 });
				}
				previous = value;
			}
			break;
		}
		case "pulse":
		case "runt": {
			const positive = c.polarity === "positive";
			const threshold =
				c.kind === "pulse" ? c.level : positive ? c.low : c.high;
			const fullThreshold =
				c.kind === "runt" ? (positive ? c.high : c.low) : undefined;
			const width = c.kind === "pulse" ? c.width : undefined;
			const min =
				width?.comparison === "range" ? sampleCount(width.minUs, us) : 0;
			const max =
				width?.comparison === "range" ? sampleCount(width.maxUs, us) : 0;
			const bound =
				width && width.comparison !== "range" ? sampleCount(width.us, us) : 0;
			let previous: boolean | undefined;
			let start = -1;
			let fullSwing = false;
			for (let i = 0; i < values.length && result.length < limit; i++) {
				const value = values[i];
				if (!Number.isFinite(value)) {
					start = -1;
					previous = undefined;
					continue;
				}
				const active = positive ? value >= threshold : value < threshold;
				if (active && previous === false) {
					start = i;
					fullSwing = false;
				}
				previous = active;
				if (start < 0) continue;
				if (active) {
					if (
						fullThreshold !== undefined &&
						(positive ? value >= fullThreshold : value <= fullThreshold)
					)
						fullSwing = true;
					continue;
				}
				const samples = i - start;
				let hit = !fullSwing;
				switch (width?.comparison) {
					case "range":
						hit = samples >= min && samples <= max;
						break;
					case "above":
						hit = samples > bound;
						break;
					case "below":
						hit = samples < bound;
						break;
				}
				if (hit) result.push({ start, end: i });
				start = -1;
			}
			break;
		}
		case "timeout": {
			const duration = sampleCount(c.durationUs, us);
			let start = -1;
			let reported = false;
			for (let i = 0; i < values.length && result.length < limit; i++) {
				if (!holds(values[i], c)) {
					start = -1;
					reported = false;
					continue;
				}
				if (start < 0) start = i;
				if (!reported && i - start >= duration) {
					result.push({ start, end: i + 1 });
					reported = true;
				}
			}
			break;
		}
	}
	return result;
}
