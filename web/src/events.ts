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
type MatchOptions = { holdoffUs?: number; guard?: Level };
type Sequence = {
	kind: "sequence";
	first: Edge;
	second: Edge;
	third?: Edge & TimeRange;
} & TimeRange &
	MatchOptions;
type Width =
	| { comparison: "above" | "below"; us: number }
	| ({ comparison: "range" } & TimeRange);

export type Condition =
	| TransientSpec
	| ({ kind: "edge" } & Edge & MatchOptions)
	| ({ kind: "pulse"; polarity: Polarity; width: Width } & Threshold)
	| ({ kind: "period" } & Edge & TimeRange)
	| ({ kind: "jitter"; maxUs: number } & Edge)
	| ({
			kind: "logic";
			operator: "and";
			first: Edge;
			second: Level;
	  } & MatchOptions)
	| ({
			kind: "logic";
			operator: "or";
			first: Edge;
			second: Edge;
	  } & MatchOptions)
	| Sequence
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
			bounds(c, c.third ? "A→B delay" : "delay");
			if (c.third) {
				threshold(c.third, "the third threshold");
				if (c.third.slope !== "rising" && c.third.slope !== "falling")
					throw new Error("Set the third edge to rising or falling.");
				bounds(c.third, "B→C delay");
			}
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
	if ("holdoffUs" in c && c.holdoffUs !== undefined)
		time(c.holdoffUs, "holdoff", true);
	if ("guard" in c && c.guard) {
		threshold(c.guard, "the guard threshold");
		if (c.guard.state !== "high" && c.guard.state !== "low")
			throw new Error("Set the guard to high or low.");
	}
}

function edgeText(input: Edge) {
	return `CH${input.channel} ${input.slope} through ${input.level} V`;
}

function stateText(input: Level) {
	const relation = input.state === "high" ? "at or above" : "below";
	return `CH${input.channel} ${relation} ${input.level} V`;
}

function withMatchOptions(
	description: string,
	{ guard, holdoffUs }: MatchOptions,
) {
	if (guard) description += `; require ${stateText(guard)} at the final edge`;
	if (holdoffUs)
		description += `; holdoff ${holdoffUs} µs from match to next start`;
	return description;
}

export function describeCondition(c: Condition): string {
	switch (c.kind) {
		case "bounce":
		case "settling":
			return describeTransient(c);
		case "protocol":
			return describeProtocol(c);
		case "edge":
			return withMatchOptions(edgeText(c), c);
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
			return withMatchOptions(
				`${edgeText(c.first)} ${c.operator === "and" ? `while ${stateText(c.second)}` : `or ${edgeText(c.second)}`}`,
				c,
			);
		case "sequence":
			return withMatchOptions(
				c.third
					? `${edgeText(c.first)}, then ${edgeText(c.second)} (A→B ${c.minUs}–${c.maxUs} µs), then ${edgeText(c.third)} (B→C ${c.third.minUs}–${c.third.maxUs} µs), inclusive limits`
					: `${edgeText(c.second)} after ${edgeText(c.first)}, delay ${c.minUs}–${c.maxUs} µs inclusive`,
				c,
			);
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

function minimumDelaySamples(range: TimeRange, us: number) {
	return Math.max(1, Math.ceil(sampleCount(range.minUs, us)));
}

function maximumDelaySamples(range: TimeRange, us: number) {
	return Math.floor(sampleCount(range.maxUs, us));
}

/** Explain when a record cannot resolve the sequence's delays, even without gaps. */
export function sequenceSamplingIssue(
	c: Sequence,
	us: number,
	length: number,
): string | undefined {
	const minAB = minimumDelaySamples(c, us);
	if (minAB > maximumDelaySamples(c, us))
		return `No sample delay fits the ${c.third ? "A→B delay window" : "delay window"} at ${us} µs per sample.`;
	let required = minAB + 2; // The first edge needs a preceding sample.
	if (c.third) {
		const minBC = minimumDelaySamples(c.third, us);
		if (minBC > maximumDelaySamples(c.third, us))
			return `No sample delay fits the B→C delay window at ${us} µs per sample.`;
		required += minBC;
	}
	if (length < required)
		return `Record is too short for the sequence: need at least ${required} samples, have ${length}.`;
}

/**
 * Find matches in one record.
 *
 * A period interpolates crossing times and includes both sample brackets.
 * A sequence includes the first and final edge samples. A pulse or runt
 * excludes its return sample. A timeout ends after the first sample that
 * confirms the hold.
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
	const guard = "guard" in c ? c.guard : undefined;
	const guardValues =
		guard && frame.values[frame.channels.indexOf(guard.channel)];
	if (guard && !guardValues) return result;
	const holdoff =
		"holdoffUs" in c && c.holdoffUs
			? Math.max(1, Math.ceil(sampleCount(c.holdoffUs, us)))
			: 0;

	switch (c.kind) {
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
		case "edge":
		case "logic": {
			const first = c.kind === "edge" ? c : c.first;
			const other =
				c.kind === "logic"
					? frame.values[frame.channels.indexOf(c.second.channel)]
					: undefined;
			if (c.kind === "logic" && !other) break;
			const length =
				other && c.kind === "logic"
					? c.operator === "and"
						? Math.min(values.length, other.length)
						: Math.max(values.length, other.length)
					: values.length;
			const end = Math.min(length, guardValues?.length ?? length);
			let nextStart = 0;
			for (let i = 1; i < end && result.length < limit; i++) {
				if (i < nextStart) {
					if (
						Number.isFinite(values[i]) &&
						(!other || Number.isFinite(other[i])) &&
						(!guardValues || Number.isFinite(guardValues[i]))
					)
						continue;
					nextStart = 0;
				}
				if (guard && guardValues && !holds(guardValues[i], guard)) continue;
				const edge = crossed(values, i, first);
				const hit =
					c.kind === "edge" || !other
						? edge
						: c.operator === "and"
							? edge && holds(other[i], c.second)
							: edge || crossed(other, i, c.second);
				if (hit) {
					result.push({ start: i, end: i + 1 });
					nextStart = i + holdoff;
				}
			}
			break;
		}
		case "sequence": {
			const second = frame.values[frame.channels.indexOf(c.second.channel)];
			if (!second) break;
			const third =
				c.third && frame.values[frame.channels.indexOf(c.third.channel)];
			if (c.third && !third) break;
			const finalValues = third ?? second;
			const finalEdge = c.third ?? c.second;
			const end = Math.min(
				values.length,
				second.length,
				finalValues.length,
				guardValues?.length ?? Infinity,
			);
			const minAB = minimumDelaySamples(c, us);
			const maxAB = maximumDelaySamples(c, us);
			const minBC = c.third ? minimumDelaySamples(c.third, us) : 0;
			const maxBC = c.third ? maximumDelaySamples(c.third, us) : 0;
			if (minAB > maxAB || minBC > maxBC) break;

			let nextFirst = 1;
			let nextSecond = 1;
			for (let i = 0; i < end && result.length < limit; i++) {
				if (
					!Number.isFinite(values[i]) ||
					!Number.isFinite(second[i]) ||
					(third && !Number.isFinite(third[i])) ||
					(guardValues && !Number.isFinite(guardValues[i]))
				) {
					nextFirst = nextSecond = i + 2;
					continue;
				}
				if (!crossed(finalValues, i, finalEdge)) continue;
				if (guard && guardValues && !holds(guardValues[i], guard)) continue;

				// Search A only after B fits the final edge's window. An
				// expired B never consumes an A that a later B could use.
				for (
					let middle = Math.max(nextSecond, i - maxBC);
					middle <= i - minBC;
					middle++
				) {
					nextSecond = middle + 1;
					if (third && !crossed(second, middle, c.second)) continue;
					const latestStart = middle - minAB;
					let start = Math.max(nextFirst, middle - maxAB);
					while (start <= latestStart && !crossed(values, start, c.first))
						start++;
					nextFirst = start;
					// A too-recent start remains available for a later B.
					if (start > latestStart) continue;
					nextFirst = holdoff ? i + holdoff : start + 1;
					if (third) {
						const ab = Number(((middle - start) * us).toPrecision(15));
						const bc = Number(((i - middle) * us).toPrecision(15));
						result.push({
							start,
							end: i + 1,
							detail: `A→B ${ab} µs; B→C ${bc} µs`,
						});
					} else result.push({ start, end: i + 1 });
					break;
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
