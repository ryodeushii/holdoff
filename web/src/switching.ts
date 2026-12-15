export type Thresholds = {
	mode: "volts" | "percent";
	low: number;
	mid: number;
	high: number;
};

type EdgeDirection = "rising" | "falling";

export type SwitchingSpec = {
	drive: Thresholds;
	output: Thresholds;
	driveEdge: EdgeDirection;
	outputEdge: EdgeDirection;
	vil: number;
	vih: number;
	inverted: boolean;
};

export type SwitchingResult = {
	delayUs?: number;
	oppositeDelayUs?: number;
	riseUs?: number;
	fallUs?: number;
	duty?: number;
	minV: number;
	maxV: number;
	logic: "pass" | "fail" | "incomplete";
	reason: string;
	pairs: number;
	driveMid?: number;
	outputMid?: number;
};

export const defaultSwitching: SwitchingSpec = {
	drive: { mode: "volts", low: 0.3, mid: 1.5, high: 2.7 },
	output: { mode: "volts", low: 0.33, mid: 1.65, high: 2.97 },
	driveEdge: "rising",
	outputEdge: "falling",
	vil: 0.99,
	vih: 2.31,
	inverted: true,
};

export function validateSwitching(spec: SwitchingSpec): void {
	for (const [label, { mode, low, mid, high }] of [
		["Drive", spec.drive],
		["Output", spec.output],
	] as const) {
		if (mode !== "volts" && mode !== "percent")
			throw Error(`${label} thresholds must use volts or percent.`);
		if (![low, mid, high].every(Number.isFinite) || !(low < mid && mid < high))
			throw Error(
				`${label} thresholds must increase from low to midpoint to high.`,
			);
		if (mode === "percent" && (low < 0 || high > 100))
			throw Error(`${label} percent thresholds must be between 0 and 100.`);
	}
	if (
		![spec.driveEdge, spec.outputEdge].every(
			(edge) => edge === "rising" || edge === "falling",
		)
	)
		throw Error("Select a rising or falling edge for each channel.");
	if (
		!Number.isFinite(spec.vil) ||
		!Number.isFinite(spec.vih) ||
		spec.vil >= spec.vih
	)
		throw Error("VIL and VIH must be finite, and VIL must be below VIH.");
	if (typeof spec.inverted !== "boolean")
		throw Error("Select an output logic polarity.");
}

type Levels = Omit<Thresholds, "mode">;
type Run = { first: number; last: number };
type Edge = { at: number; rising: boolean; duration: number; run: Run };

function resolveLevels(
	values: Float64Array,
	settings: Thresholds,
	start: number,
	end: number,
	scratch: Float64Array,
): Levels | undefined {
	let count = 0;
	for (let i = start; i < end; i++) {
		const value = values[i];
		if (Number.isFinite(value)) scratch[count++] = value;
	}
	if (count < 2) return undefined;
	const sorted = scratch.subarray(0, count).sort();
	// Trim sparse extrema without discarding either level of a short capture.
	const trim = count >= 4 ? Math.max(1, Math.floor(count * 0.05)) : 0;
	const bottom = sorted[trim];
	const top = sorted[count - 1 - trim];
	const voltage = (percent: number) =>
		bottom * (1 - percent / 100) + top * (percent / 100);
	const low = voltage(settings.low);
	const mid = voltage(settings.mid);
	const high = voltage(settings.high);
	if (low < mid && mid < high) return { low, mid, high };
}

function fraction(a: number, b: number, level: number) {
	return (level - a) / (b - a);
}

function hysteresis({ low, mid, high }: Levels): Levels {
	const lower = mid + (low - mid) * 0.1;
	const upper = mid + (high - mid) * 0.1;
	return {
		low: lower < mid ? lower : low,
		mid,
		high: upper > mid ? upper : high,
	};
}

function findEdges(
	values: Float64Array,
	levels: Levels,
	start: number,
	end: number,
) {
	const { low, mid, high } = levels;
	const edges: Edge[] = [];
	let run: Run | undefined;
	let first = start;
	let state: -1 | 0 | 1 = 0;
	let departure = NaN;
	let midpoint = NaN;
	let prev = NaN;
	for (let i = start; i < end; i++) {
		const value = values[i];
		if (!Number.isFinite(value)) {
			if (run) run.last = i - 1;
			run = undefined;
			first = i + 1;
			state = 0;
			prev = NaN;
			continue;
		}
		if (state === 0) {
			if (value <= low) state = -1;
			else if (value >= high) state = 1;
			departure = midpoint = NaN;
		} else {
			const rising: boolean = state === -1;
			const from = rising ? low : high;
			const to = rising ? high : low;
			if (rising ? value <= from : value >= from) {
				departure = midpoint = NaN;
			} else {
				if (rising ? prev <= from : prev >= from)
					departure = i - 1 + fraction(prev, value, from);
				if (rising ? prev < mid && value >= mid : prev > mid && value <= mid)
					midpoint = i - 1 + fraction(prev, value, mid);
				if ((rising ? value >= to : value <= to) && Number.isFinite(midpoint)) {
					run ??= { first, last: end - 1 };
					const arrival = i - 1 + fraction(prev, value, to);
					edges.push({
						at: midpoint,
						rising,
						duration: arrival - departure,
						run,
					});
					state = rising ? 1 : -1;
					departure = midpoint = NaN;
				}
			}
		}
		prev = value;
	}
	return edges;
}

function median(samples: number[], us: number) {
	if (!samples.length) return undefined;
	samples.sort((a, b) => a - b);
	const right = samples.length >> 1;
	const middle =
		samples.length % 2
			? samples[right]
			: (samples[right - 1] + samples[right]) / 2;
	return middle * us;
}

function delays(
	drive: Edge[],
	output: Edge[],
	driveRising: boolean,
	outputRising: boolean,
) {
	const matches: number[] = [];
	let cursor = 0;
	for (let i = 0; i < drive.length && cursor < output.length; i++) {
		const edge = drive[i];
		if (edge.rising !== driveRising) continue;
		// Within a finite run the qualified edges alternate. Clip the final
		// same-polarity cycle to the last observable sample of that run.
		const next = drive[i + 2];
		const until = next?.run === edge.run ? next.at : edge.run.last;
		let match: Edge | undefined;
		let ambiguous = false;
		while (cursor < output.length && output[cursor].at < until) {
			const candidate = output[cursor++];
			if (candidate.at < edge.at || candidate.rising !== outputRising) continue;
			if (match) ambiguous = true;
			match = candidate;
		}
		if (
			match &&
			!ambiguous &&
			match.run.first <= edge.at &&
			match.run.last >= until
		)
			matches.push(match.at - edge.at);
	}
	return matches;
}

function outputStats(values: Float64Array, start: number, end: number) {
	let minV = Infinity;
	let maxV = -Infinity;
	let hasSpan = false;
	for (let i = start; i < end; i++) {
		const value = values[i];
		if (!Number.isFinite(value)) continue;
		minV = Math.min(minV, value);
		maxV = Math.max(maxV, value);
		if (i > start && Number.isFinite(values[i - 1])) hasSpan = true;
	}
	return {
		minV: minV === Infinity ? NaN : minV,
		maxV: maxV === -Infinity ? NaN : maxV,
		hasSpan,
	};
}

function highTime(
	values: Float64Array,
	mid: number,
	from: number,
	until: number,
) {
	let high = 0;
	for (let i = Math.floor(from); i < until; i++) {
		const a = values[i];
		const b = values[i + 1];
		if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
		const left = Math.max(from - i, 0);
		const right = Math.min(until - i, 1);
		if (a >= mid && b >= mid) high += right - left;
		else if (a >= mid)
			high += Math.max(0, Math.min(right, fraction(a, b, mid)) - left);
		else if (b >= mid)
			high += Math.max(0, right - Math.max(left, fraction(a, b, mid)));
	}
	return high;
}

function cycleDuty(
	values: Float64Array,
	mid: number,
	drive: Edge[],
	output: Edge[],
) {
	// Use a complete drive period when available; otherwise use output periods.
	const hasPeriod = (_: Edge, i: number, edges: Edge[]) =>
		edges[i + 2]?.run === edges[i].run;
	const clock = drive.some(hasPeriod) ? drive : output;
	const times: number[] = [];
	const periods: number[] = [];
	let rising: boolean | undefined;
	for (let i = 0; i + 2 < clock.length; i++) {
		const start = clock[i];
		const end = clock[i + 2];
		if (start.run !== end.run) continue;
		rising ??= start.rising;
		if (start.rising !== rising) continue;
		const high = highTime(values, mid, start.at, end.at);
		if (high === undefined) continue;
		times.push(high);
		periods.push(end.at - start.at);
	}
	const time = median(times, 1);
	const period = median(periods, 1);
	return time !== undefined && period ? (100 * time) / period : undefined;
}

function sampleAt(values: Float64Array, at: number) {
	const left = Math.floor(at);
	const a = values[left];
	return left === at ? a : a + (values[left + 1] - a) * (at - left);
}

function compliance(
	drive: Edge[],
	output: Float64Array,
	spec: SwitchingSpec,
): Pick<SwitchingResult, "logic" | "reason"> {
	let low = 0;
	let high = 0;
	let missedLow = 0;
	let missedHigh = 0;
	let gap = false;
	for (let i = 1; i < drive.length; i++) {
		const beginning = drive[i - 1];
		const end = drive[i];
		if (beginning.run !== end.run) {
			gap = true;
			continue;
		}
		const expectHigh = beginning.rising !== spec.inverted;
		const limit = expectHigh ? spec.vih : spec.vil;
		const first = sampleAt(output, beginning.at);
		const last = sampleAt(output, end.at);
		let missing = !Number.isFinite(first) || !Number.isFinite(last);
		// The end instant belongs to the next state; a strict overshoot there
		// implies the limit was already reached inside this state.
		let reached = expectHigh
			? first >= limit || last > limit
			: first <= limit || last < limit;
		for (let j = Math.floor(beginning.at) + 1; j < end.at; j++) {
			const value = output[j];
			if (!Number.isFinite(value)) missing = true;
			else if (expectHigh ? value >= limit : value <= limit) reached = true;
		}
		if (missing) gap = true;
		else if (expectHigh) {
			high++;
			if (!reached) missedHigh++;
		} else {
			low++;
			if (!reached) missedLow++;
		}
	}
	if (missedLow || missedHigh)
		return {
			logic: "fail",
			reason: `Before the next drive edge, ${missedLow} of ${low} expected low responses missed VIL and ${missedHigh} of ${high} expected high responses missed VIH.`,
		};
	if (gap)
		return {
			logic: "incomplete",
			reason: "Missing samples prevent checking all complete drive states.",
		};
	if (!low || !high)
		return {
			logic: "incomplete",
			reason: "Need complete drive states for both expected output levels.",
		};
	return {
		logic: "pass",
		reason: `All ${low} expected low responses reached VIL and all ${high} expected high responses reached VIH.`,
	};
}

export function measureSwitching(
	drive: Float64Array,
	output: Float64Array,
	us: number,
	spec: SwitchingSpec,
	start = 0,
	end = Math.max(drive.length, output.length),
): SwitchingResult {
	validateSwitching(spec);
	if (!Number.isFinite(us) || us <= 0)
		throw Error("The sample interval must be finite and positive.");
	const size = Math.max(drive.length, output.length);
	start = Math.max(0, Math.min(size, Math.trunc(start)));
	end = Math.max(start, Math.min(size, Math.trunc(end)));
	let scratch: Float64Array | undefined;
	function levelsFor(values: Float64Array, settings: Thresholds) {
		if (settings.mode === "volts") return settings;
		scratch ??= new Float64Array(end - start);
		return resolveLevels(values, settings, start, end, scratch);
	}
	const driveLevels = levelsFor(drive, spec.drive);
	const outputLevels = levelsFor(output, spec.output);
	const driveEdges = driveLevels
		? findEdges(drive, hysteresis(driveLevels), start, end)
		: [];
	const outputEdges = outputLevels
		? findEdges(output, hysteresis(outputLevels), start, end)
		: [];
	const driveRising = spec.driveEdge === "rising";
	const outputRising = spec.outputEdge === "rising";
	const selected = delays(driveEdges, outputEdges, driveRising, outputRising);
	const opposite = delays(driveEdges, outputEdges, !driveRising, !outputRising);
	const rises: number[] = [];
	const falls: number[] = [];
	const { minV, maxV, hasSpan } = outputStats(output, start, end);
	if (outputLevels && minV <= outputLevels.low && maxV >= outputLevels.high) {
		for (const edge of findEdges(output, outputLevels, start, end))
			(edge.rising ? rises : falls).push(edge.duration);
	}
	const logic = driveLevels
		? compliance(driveEdges, output, spec)
		: {
				logic: "incomplete" as const,
				reason:
					"Drive samples do not establish a swing for percent thresholds.",
			};
	let duty: number | undefined;
	if (outputLevels && hasSpan) {
		const { mid } = outputLevels;
		if (maxV < mid) duty = 0;
		else if (minV >= mid) duty = 100;
		else duty = cycleDuty(output, mid, driveEdges, outputEdges);
	}
	return {
		minV,
		maxV,
		duty,
		...logic,
		driveMid: driveLevels?.mid,
		outputMid: outputLevels?.mid,
		delayUs: median(selected, us),
		oppositeDelayUs: median(opposite, us),
		riseUs: median(rises, us),
		fallUs: median(falls, us),
		pairs: selected.length,
	};
}
