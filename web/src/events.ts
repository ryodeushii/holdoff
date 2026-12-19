import {
	describeProtocol,
	type ProtocolCondition,
	protocolMatches,
	validateProtocolCondition,
} from "./protocol-events.ts";
import type { Frame } from "./record.ts";
import {
	describeTransient,
	displayTransient,
	type Transient,
	type TransientSpec,
	transientMatches,
	validateTransient,
} from "./transient.ts";

type Channel = 1 | 2 | 3 | 4;
export type Threshold = {
	channel: Channel;
	level: number;
	hysteresisV?: number;
};
type Edge = Threshold & { slope: "rising" | "falling" };
type Level = Threshold & { state: "high" | "low" };
type LogicInput = Edge | Level;
type Logic = {
	kind: "logic";
	operator: "and" | "or";
	first: LogicInput;
	second: LogicInput;
	additional?: LogicInput[];
} & MatchOptions;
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
	| Logic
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

function logicInputs(c: Logic) {
	return [c.first, c.second, ...(c.additional ?? [])];
}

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
		const margin = input.hysteresisV;
		if (
			margin !== undefined &&
			(!Number.isFinite(margin) ||
				margin < 0 ||
				(margin > 0 &&
					(!(input.level - margin < input.level) ||
						!(input.level + margin > input.level) ||
						!Number.isFinite(input.level - margin) ||
						!Number.isFinite(input.level + margin))))
		)
			throw new Error(
				`Enter a nonnegative hysteresis for ${label} that gives distinct finite limits.`,
			);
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
		case "logic": {
			if (c.operator !== "and" && c.operator !== "or")
				throw new Error("Choose AND or OR for the logic condition.");
			const inputs = new Set<number>();
			for (const [i, input] of logicInputs(c).entries()) {
				threshold(input, `logic threshold ${i + 1}`);
				if ("slope" in input) {
					if (input.slope !== "rising" && input.slope !== "falling")
						throw new Error("Set each logic edge to rising or falling.");
				} else if (input.state !== "high" && input.state !== "low")
					throw new Error("Set each logic level to high or low.");
				if (inputs.has(input.channel))
					throw new Error("Select different inputs for the logic condition.");
				inputs.add(input.channel);
			}
			break;
		}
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

function thresholdText(input: Threshold) {
	return input.hysteresisV
		? `${input.level} V (±${input.hysteresisV} V)`
		: `${input.level} V`;
}

function edgeText(input: Edge) {
	return `CH${input.channel} ${input.slope} through ${thresholdText(input)}`;
}

function stateText(input: Level) {
	const relation = input.state === "high" ? "at or above" : "below";
	if (input.hysteresisV)
		return `CH${input.channel} ${input.state}, threshold ${thresholdText(input)}`;
	return `CH${input.channel} ${relation} ${input.level} V`;
}

function withMatchOptions(
	description: string,
	{ guard, holdoffUs }: MatchOptions,
	end = "the final edge",
) {
	if (guard) description += `; require ${stateText(guard)} at ${end}`;
	if (holdoffUs)
		description += `; holdoff ${holdoffUs} µs from match to next start`;
	return description;
}

/** On-screen text. `describeCondition` stays stable for saved evidence. */
export function displayCondition(c: Condition): string {
	return c.kind === "bounce" || c.kind === "settling"
		? displayTransient(c)
		: describeCondition(c);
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
			return `CH${c.channel} ${c.polarity} pulse at ${thresholdText(c)}, ${duration}`;
		}
		case "jitter":
			return `${edgeText(c)}, adjacent periods differ by more than ${c.maxUs} µs`;
		case "period":
			return `${edgeText(c)}, period outside ${c.minUs}–${c.maxUs} µs (inclusive limits)`;
		case "logic":
			return withMatchOptions(
				logicInputs(c)
					.map((input) =>
						"slope" in input ? edgeText(input) : stateText(input),
					)
					.join(c.operator === "and" ? " and " : " or "),
				c,
				"the match",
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

function levelTracker(input: Pick<Threshold, "level" | "hysteresisV">) {
	const margin = input.hysteresisV ?? 0;
	const low = input.level - margin;
	const high = input.level + margin;
	let state: boolean | undefined;
	return (value: number): boolean | undefined => {
		if (!Number.isFinite(value)) state = undefined;
		else if (value >= high) state = true;
		else if (value < low) state = false;
		return state;
	};
}

function levelReader(input: Level) {
	const high = input.state === "high";
	const track = levelTracker(input);
	return (value: number) => {
		const state = track(value);
		return state === undefined ? undefined : state === high;
	};
}

// A sequence inspects older edges only when its final edge fits. Each cursor
// still sees every earlier sample since the last gap, even if it skips candidates.
function edgeReader(
	values: Float64Array,
	edge: Edge,
): { at: (i: number) => boolean; reset?: (next: number) => void } {
	if (!edge.hysteresisV) return { at: (i: number) => crossed(values, i, edge) };
	const track = levelTracker(edge);
	const rising = edge.slope === "rising";
	let last = -1;
	let state: boolean | undefined;
	return {
		at(i: number) {
			let hit = false;
			while (last < i) {
				const previous = state;
				state = track(values[++last]);
				hit = previous === !rising && state === rising;
			}
			return hit;
		},
		reset(next: number) {
			last = next - 1;
			state = track(NaN);
		},
	};
}

function logicReader(input: LogicInput, values: Float64Array) {
	if ("slope" in input) {
		const edge = edgeReader(values, input);
		return (i: number) => (edge.at(i) ? ("entered" as const) : false);
	}
	const level = levelReader(input);
	let previous: boolean | undefined;
	return (i: number) => {
		const active = level(values[i]);
		const entered = previous === false && active === true;
		previous = active;
		return entered ? ("entered" as const) : active;
	};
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
	const readGuard = guard && levelReader(guard);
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
			const edge = edgeReader(values, c);
			const crossingLevel =
				c.level + (c.slope === "rising" ? 1 : -1) * (c.hysteresisV ?? 0);
			for (let i = 1; i < values.length && result.length < limit; i++) {
				const value = values[i];
				const hit = edge.at(i);
				if (!Number.isFinite(value)) lastCrossing = priorStart = -1;
				else if (hit) {
					const fraction = (crossingLevel - previous) / (value - previous);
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
			const inputs = c.kind === "edge" ? [c] : logicInputs(c);
			const and = c.kind === "logic" && c.operator === "and";
			const levelsOnly = and && inputs.every((input) => "state" in input);
			let length = and ? Infinity : 0;
			const readers = [];
			for (const input of inputs) {
				const trace = frame.values[frame.channels.indexOf(input.channel)];
				if (!trace) return result;
				length = and
					? Math.min(length, trace.length)
					: Math.max(length, trace.length);
				readers.push({ trace, read: logicReader(input, trace) });
			}
			const end = Math.min(length, guardValues?.length ?? length);
			let nextStart = 0;
			let previousAll: boolean | undefined;
			for (let i = 0; i < end && result.length < limit; i++) {
				const guardValue = guardValues ? guardValues[i] : NaN;
				const qualified = !readGuard || readGuard(guardValue) === true;
				let gap = !!guardValues && !Number.isFinite(guardValue);
				let anyEntry = false;
				let all = true;
				let unknown = false;
				for (let j = 0; j < readers.length; j++) {
					const { trace, read } = readers[j];
					gap ||= !Number.isFinite(trace[i]);
					const state = read(i);
					anyEntry ||= state === "entered";
					all &&= !!state;
					unknown ||= state === undefined;
				}
				const hit = and
					? all && (levelsOnly ? previousAll === false : anyEntry)
					: anyEntry;
				previousAll = unknown ? undefined : all;
				if (gap) nextStart = 0;
				if (hit && qualified && i >= nextStart) {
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
			const firstEdge = edgeReader(values, c.first);
			const secondEdge = edgeReader(second, c.second);
			const finalEdge =
				c.third && third ? edgeReader(third, c.third) : secondEdge;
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
					firstEdge.reset?.(i + 1);
					secondEdge.reset?.(i + 1);
					if (third) finalEdge.reset?.(i + 1);
					readGuard?.(NaN);
					continue;
				}
				const qualified = !guardValues || readGuard?.(guardValues[i]) === true;
				if (!finalEdge.at(i) || !qualified) continue;

				// Search A only after B fits the final edge's window. An
				// expired B never consumes an A that a later B could use.
				for (
					let middle = Math.max(nextSecond, i - maxBC);
					middle <= i - minBC;
					middle++
				) {
					nextSecond = middle + 1;
					if (third && !secondEdge.at(middle)) continue;
					const latestStart = middle - minAB;
					let start = Math.max(nextFirst, middle - maxAB);
					while (start <= latestStart && !firstEdge.at(start)) start++;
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
			const track = levelTracker({
				level: threshold,
				hysteresisV: c.kind === "pulse" ? c.hysteresisV : undefined,
			});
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
				const state = track(value);
				if (state === undefined) {
					start = -1;
					previous = undefined;
					continue;
				}
				const active = state === positive;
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
			const read = levelReader(c);
			let start = -1;
			let reported = false;
			for (let i = 0; i < values.length && result.length < limit; i++) {
				if (!read(values[i])) {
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
