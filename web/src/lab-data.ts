import type { Frame } from "./record.ts";

export const metrics = [
	["rise", "Rise 10–90%", "µs"],
	["fall", "Fall 90–10%", "µs"],
	["high", "High width", "µs"],
	["low", "Low width", "µs"],
	["duty", "Positive duty", "%"],
	["period", "Period", "µs"],
	["frequency", "Frequency", "Hz"],
	["periodJitter", "Period jitter", "µs"],
	["cycleToCycle", "Cycle-to-cycle jitter", "µs"],
	["amplitude", "Amplitude", "V"],
	["overshoot", "Overshoot", "%"],
	["undershoot", "Undershoot", "%"],
	["risingSlew", "Rising slew", "V/µs"],
	["fallingSlew", "Falling slew", "V/µs"],
	["phase", "Phase", "°"],
	["delay", "Propagation delay", "µs"],
] as const;

type Metric = (typeof metrics)[number][0];
type Reading = { value: number; count: number };
export type LabReadings = Partial<Record<Metric, Reading>>;

export type LabUnavailableReason =
	| "input"
	| "samples"
	| "levels"
	| "rise"
	| "fall"
	| "high-pulse"
	| "low-pulse"
	| "cycle"
	| "two-periods"
	| "adjacent-periods"
	| "high-settling"
	| "low-settling"
	| "reference"
	| "reference-samples"
	| "reference-levels"
	| "reference-edges"
	| "reference-cycles"
	| "reference-periods"
	| "isolated-pair"
	| "periodic-pairs";

export type LabUnavailable = Partial<Record<Metric, LabUnavailableReason>>;

type Edge = {
	rise: boolean;
	mid: number;
	width: number;
	from: number;
	to: number;
};

// Estimate levels from the tails of the distribution, not isolated extrema.
// A fixed histogram keeps the work linear without copying the capture.
function levels(
	values: Float64Array,
	start: number,
	end: number,
	swing: number,
) {
	let min = Infinity;
	let max = -Infinity;
	let count = 0;
	for (let i = start; i < end; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) continue;
		min = Math.min(min, v);
		max = Math.max(max, v);
		count++;
	}
	if (count < 4 || !(max - min > swing) || !Number.isFinite(max - min))
		return { count };
	const bins = 128;
	const counts = new Uint32Array(bins);
	const means = new Float64Array(bins);
	for (let i = start; i < end; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) continue;
		const index = Math.min(
			bins - 1,
			Math.floor(((v - min) / (max - min)) * bins),
		);
		// Identical ADC codes must keep the same mean regardless of dwell time.
		means[index] += (v - means[index]) / ++counts[index];
	}
	function atRank(rank: number) {
		for (let i = 0; i < bins; i++) {
			if (rank < counts[i]) return means[i];
			rank -= counts[i];
		}
		return max;
	}
	const low = atRank(Math.floor(count * 0.05));
	const high = atRank(count - 1 - Math.floor(count * 0.05));
	const span = high - low;
	return {
		count,
		level: span > swing && Number.isFinite(span) ? { low, high } : undefined,
	};
}

function edges(
	values: Float64Array,
	start: number,
	end: number,
	low: number,
	high: number,
) {
	const result: Edge[] = [];
	const span = high - low;
	const lo = low + span * 0.1;
	const mid = low + span * 0.5;
	const hi = low + span * 0.9;
	let to = start;
	while (to < end) {
		while (to < end && !Number.isFinite(values[to])) to++;
		const from = to;
		while (to < end && Number.isFinite(values[to])) to++;
		let side = 0;
		let begin = NaN;
		let middle = NaN;
		for (let i = from; i < to; i++) {
			const v = values[i];
			if (!side) {
				side = v <= lo ? -1 : v >= hi ? 1 : 0;
				continue;
			}
			const previous = values[i - 1];
			const rise = side < 0;
			const initial = rise ? lo : hi;
			const final = rise ? hi : lo;
			const past = (threshold: number) =>
				rise ? v > threshold : v < threshold;
			const cross = (threshold: number) =>
				i - 1 + (threshold - previous) / (v - previous);
			if (!past(initial)) {
				begin = middle = NaN;
				continue;
			}
			if (!Number.isFinite(begin)) begin = cross(initial);
			if (!past(mid)) middle = NaN;
			else if (!Number.isFinite(middle)) middle = cross(mid);
			if ((rise ? v >= final : v <= final) && Number.isFinite(middle)) {
				result.push({
					rise,
					mid: middle,
					width: cross(final) - begin,
					from,
					to,
				});
				side = -side;
				begin = middle = NaN;
			}
		}
	}
	return result;
}

function detectTiming(
	values: Float64Array,
	start: number,
	end: number,
	rawRange = 0,
) {
	const { count, level } = levels(values, start, end, rawRange / 4);
	return {
		count,
		level,
		transitions: level
			? edges(values, start, end, level.low, level.high)
			: undefined,
	};
}

function cycleHighWidth(first: Edge | undefined, fall: Edge, last: Edge) {
	if (first?.from !== last.from) return;
	const width = fall.mid - first.mid;
	if (width >= 2 && last.mid - fall.mid >= 2) return width;
}

// Emit rising-to-rising candidates without treating a gap as a measured cycle.
export function observeLabCycles(
	values: Float64Array,
	start: number,
	end: number,
	observe: (
		first: number,
		last: number,
		highWidth: number | undefined,
		gap: boolean,
	) => void,
	rawRange?: number,
) {
	const { count, transitions } = detectTiming(values, start, end, rawRange);
	if (!transitions) return { count, hasLevels: false };
	let first: Edge | undefined;
	for (const [i, edge] of transitions.entries()) {
		if (!edge.rise) continue;
		if (first) {
			const gap = first.from !== edge.from;
			const highWidth = gap
				? undefined
				: cycleHighWidth(first, transitions[i - 1], edge);
			observe(first.mid, edge.mid, highWidth, gap);
		}
		first = edge;
	}
	return { count, hasLevels: true };
}

class Summary {
	count = 0;
	mean = 0;
	min = Infinity;
	max = -Infinity;
	m2 = 0;

	add(value: number) {
		this.count++;
		const delta = value - this.mean;
		this.mean += delta / this.count;
		this.m2 += delta * (value - this.mean);
		this.min = Math.min(this.min, value);
		this.max = Math.max(this.max, value);
	}

	reading(scale = 1, peak = false) {
		const value = (peak ? this.max : this.mean) * scale;
		if (this.count && Number.isFinite(value))
			return { value, count: this.count };
	}
}

function timing(frame: Frame, channel: number, start: number, end: number) {
	const index = frame.channels.indexOf(channel);
	const values = frame.values[index];
	if (!values) return;
	const { count, level, transitions } = detectTiming(
		values,
		start,
		end,
		frame.raw ? frame.ranges[index] : undefined,
	);
	if (!level || !transitions) return count < 4 ? "samples" : "levels";
	const rise = new Summary();
	const fall = new Summary();
	const high = new Summary();
	const low = new Summary();
	const duty = new Summary();
	const period = new Summary();
	const cycleToCycle = new Summary();
	const overshoot = new Summary();
	const undershoot = new Summary();
	const swing = level.high - level.low;
	const rising = [];
	let previousPeriodEnd = -1;
	let previousPeriod = 0;
	for (const [i, edge] of transitions.entries()) {
		if (edge.rise) rising.push(edge);
		if (edge.width >= 1) (edge.rise ? rise : fall).add(edge.width);
		const previous = transitions[i - 1];
		if (!previous || previous.from !== edge.from) continue;
		const width = edge.mid - previous.mid;
		if (width < 2) continue;
		(edge.rise ? low : high).add(width);
		const target = edge.rise ? level.low : level.high;
		const direction = edge.rise ? -1 : 1;
		let excursion = 0;
		let plateau = 0;
		let settled = false;
		for (let j = Math.ceil(previous.mid); j <= edge.mid; j++) {
			const delta = values[j] - target;
			excursion = Math.max(excursion, direction * delta);
			plateau = Math.abs(delta) <= swing * 0.02 ? plateau + 1 : 0;
			if (plateau >= 3) settled = true;
		}
		if (settled)
			(edge.rise ? undershoot : overshoot).add((excursion / swing) * 100);

		if (!edge.rise) continue;
		const first = transitions[i - 2];
		const highWidth = cycleHighWidth(first, previous, edge);
		if (highWidth === undefined) continue;
		const duration = edge.mid - first.mid;
		period.add(duration);
		duty.add(highWidth / duration);
		// Adjacent periods must share the same rising crossing.
		if (previousPeriodEnd === i - 2)
			cycleToCycle.add(Math.abs(duration - previousPeriod));
		previousPeriodEnd = i;
		previousPeriod = duration;
	}
	return {
		rise,
		fall,
		high,
		low,
		duty,
		period,
		cycleToCycle,
		overshoot,
		undershoot,
		rising,
		swing,
	};
}

function alignedDelay(measured: Edge[], reference: Edge[], cycle?: number) {
	const delays = new Summary();
	if (!cycle && (measured.length !== 1 || reference.length !== 1))
		return delays;
	let i = 0;
	for (const [j, ref] of reference.entries()) {
		while (
			i + 1 < measured.length &&
			Math.abs(measured[i + 1].mid - ref.mid) <
				Math.abs(measured[i].mid - ref.mid)
		)
			i++;
		const edge = measured[i];
		if (!edge) break;
		const delta = edge.mid - ref.mid;
		if (cycle && Math.abs(delta) >= cycle / 2) continue;
		if (
			measured[i + 1] &&
			Math.abs(measured[i + 1].mid - ref.mid) === Math.abs(delta)
		)
			continue;
		const prev = reference[j - 1];
		const next = reference[j + 1];
		if (prev && Math.abs(edge.mid - prev.mid) <= Math.abs(delta)) continue;
		if (next && Math.abs(edge.mid - next.mid) <= Math.abs(delta)) continue;
		const from = Math.max(edge.from, ref.from);
		const last = Math.min(edge.to, ref.to) - 1;
		if (
			Math.min(edge.mid, ref.mid) < from ||
			Math.max(edge.mid, ref.mid) > last
		)
			continue;
		delays.add(delta);
	}
	return delays;
}

export function measureLab(
	frame: Frame,
	start: number,
	end: number,
	channel: number,
	reference?: number,
	missing?: LabUnavailable,
): LabReadings {
	const readings: LabReadings = {};
	const hasReference = reference && reference !== channel;
	const m = timing(frame, channel, start, end);
	if (!m || typeof m === "string") {
		if (missing) {
			const reason = m ?? "input";
			for (const [key] of metrics) missing[key] = reason;
			if (!hasReference) missing.phase = missing.delay = "reference";
		}
		return readings;
	}
	const us = frame.us;
	function put(
		key: Metric,
		reading: Reading | undefined,
		reason: LabUnavailableReason,
	) {
		if (reading) readings[key] = reading;
		else if (missing) missing[key] = reason;
	}
	put("rise", m.rise.reading(us), "rise");
	put("fall", m.fall.reading(us), "fall");
	put("high", m.high.reading(us), "high-pulse");
	put("low", m.low.reading(us), "low-pulse");
	put("period", m.period.reading(us), "cycle");
	readings.amplitude = { value: m.swing, count: 1 };
	put("duty", m.duty.reading(100), "cycle");
	if (readings.period) {
		const { value, count } = readings.period;
		const hz = 1e6 / value;
		if (Number.isFinite(hz)) readings.frequency = { value: hz, count };
	}
	if (missing && !readings.frequency) missing.frequency = "cycle";
	put(
		"overshoot",
		m.overshoot.reading(1, true),
		m.high.count ? "high-settling" : "high-pulse",
	);
	put(
		"undershoot",
		m.undershoot.reading(1, true),
		m.low.count ? "low-settling" : "low-pulse",
	);
	put("cycleToCycle", m.cycleToCycle.reading(us, true), "adjacent-periods");
	if (m.period.count >= 2) {
		const deviation = Math.sqrt(Math.max(0, m.period.m2 / m.period.count)) * us;
		if (Number.isFinite(deviation))
			readings.periodJitter = { value: deviation, count: m.period.count };
	}
	if (missing && !readings.periodJitter) missing.periodJitter = "two-periods";
	const swing = m.swing * 0.8;
	for (const [key, edge, sign, reason] of [
		["risingSlew", m.rise, 1, "rise"],
		["fallingSlew", m.fall, -1, "fall"],
	] as const) {
		const value = (sign * swing) / (edge.mean * us);
		put(
			key,
			Number.isFinite(value) ? { value, count: edge.count } : undefined,
			reason,
		);
	}
	function withoutReferencePair(reason: LabUnavailableReason) {
		if (missing) missing.phase = missing.delay = reason;
		return readings;
	}
	if (!hasReference) return withoutReferencePair("reference");
	const ref = timing(frame, reference, start, end);
	if (!ref || typeof ref === "string")
		return withoutReferencePair(
			ref === "samples" ? "reference-samples" : "reference-levels",
		);
	const stable = (p: Summary) => p.count > 0 && p.max - p.min <= p.mean * 0.1;
	const cycle =
		stable(m.period) &&
		stable(ref.period) &&
		Math.abs(m.period.mean - ref.period.mean) <= ref.period.mean * 0.1
			? ref.period.mean
			: undefined;
	const delay = alignedDelay(m.rising, ref.rising, cycle);
	if (cycle && (delay.max - delay.min > cycle * 0.2 || delay.count < 2))
		return withoutReferencePair("periodic-pairs");
	put("delay", delay.reading(us), "isolated-pair");
	if (cycle) put("phase", delay.reading(-360 / cycle), "periodic-pairs");
	else if (missing) {
		const reason =
			!m.rising.length || !ref.rising.length
				? "reference-edges"
				: !m.period.count || !ref.period.count
					? "reference-cycles"
					: "reference-periods";
		missing.phase = reason;
		if (!readings.delay && (m.rising.length !== 1 || ref.rising.length !== 1))
			missing.delay = reason;
	}
	return readings;
}

export type Mask = {
	startUs: number;
	endUs: number;
	minV: number;
	maxV: number;
};
export type MaskResult =
	{ state: "fail"; hit: number } | { state: "pass" | "incomplete" };

export function testMask(
	frame: Frame,
	start: number,
	end: number,
	channel: number,
	mask: Mask,
): MaskResult {
	const values = frame.values[frame.channels.indexOf(channel)];
	const a = mask.startUs / frame.us;
	const b = mask.endUs / frame.us;
	const lower = Math.max(start, Math.floor(a));
	const upper = Math.min(end - 1, Math.ceil(b));
	let complete = lower <= a && upper >= b;
	for (let i = lower; i <= upper; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) {
			complete = false;
			continue;
		}
		if (i >= a && i <= b && v >= mask.minV && v <= mask.maxV)
			return { state: "fail", hit: i };
		const next = values[i + 1];
		if (i === upper || !Number.isFinite(next)) continue;
		const left = Math.max(a, i) - i;
		const right = Math.min(b, i + 1) - i;
		const y0 = v * (1 - left) + next * left;
		const y1 = v * (1 - right) + next * right;
		if (Math.min(y0, y1) <= mask.maxV && Math.max(y0, y1) >= mask.minV)
			return { state: "fail", hit: i };
	}
	return { state: complete ? "pass" : "incomplete" };
}

export function captureContext(frame: Frame) {
	const capture = frame.setup?.match(/ · (\d{4}-\d\d-\d\dT\S+) USB$/);
	if (capture) {
		const time = Date.parse(capture[1]);
		if (Number.isFinite(time))
			return { setup: frame.setup?.slice(0, capture.index), time };
	}
	return { setup: frame.setup, time: undefined };
}

export type TrendFrameIdentity = {
	ordinal: number;
	name: string;
	time?: number;
};
type ResolvedPoint = TrendFrameIdentity & Reading;
export type TrendPoint =
	| ResolvedPoint
	| (TrendFrameIdentity & {
			value: undefined;
			count: undefined;
	  });

export type TrendSummary = {
	count: number;
	min: ResolvedPoint;
	max: ResolvedPoint;
	mean: number | undefined;
	deviation: number | undefined;
	percentiles?: { p05: number; median: number; p95: number };
	outliers: ReadonlySet<TrendPoint>;
};

export function quantile(sorted: readonly number[], fraction: number) {
	const index = (sorted.length - 1) * fraction;
	const i = Math.floor(index);
	return sorted[i] + (sorted[Math.ceil(index)] - sorted[i]) * (index - i);
}

function project(readings: LabReadings, metric: Metric) {
	const reading = readings[metric];
	return reading && Number.isFinite(reading.value)
		? reading
		: { value: undefined, count: undefined };
}

export class FrameStats {
	// Keep derived evidence, not the underlying ADC buffers, for metric changes.
	readonly points: (TrendPoint & {
		readings: LabReadings;
		missing?: LabUnavailable;
	})[] = [];
	private metric: Metric = "period";

	select(metric: Metric) {
		if (metric === this.metric) return;
		this.metric = metric;
		for (const point of this.points)
			Object.assign(point, project(point.readings, metric));
	}
	private scope = "";
	private seen = new WeakSet<Frame | DataView>();
	private captures = new Set<string>();
	private ordinal = 0;

	readonly capacity: number;
	constructor(capacity = 128) {
		this.capacity = capacity;
	}

	clear() {
		this.points.length = 0;
		this.seen = new WeakSet();
		this.captures.clear();
		this.ordinal = 0;
	}

	add(
		frame: Frame,
		scope: string,
		readings: LabReadings,
		time?: number,
		missing?: LabUnavailable,
	) {
		if (scope !== this.scope) {
			this.clear();
			this.scope = scope;
		}
		const identity = frame.raw ?? frame;
		const capture = time === undefined ? undefined : `${time}:${frame.name}`;
		if (this.seen.has(identity) || (capture && this.captures.has(capture)))
			return false;
		this.seen.add(identity);
		if (capture) {
			this.captures.add(capture);
			if (this.captures.size > this.capacity * 2) {
				const oldest = this.captures.values().next();
				if (!oldest.done) this.captures.delete(oldest.value);
			}
		}
		if (this.points.length === this.capacity) this.points.shift();
		this.points.push({
			ordinal: ++this.ordinal,
			name: frame.name,
			time,
			readings,
			missing,
			...project(readings, this.metric),
		});
		return true;
	}

	summary(): TrendSummary | undefined {
		const metric = this.metric;
		const result = new Summary();
		let min: ResolvedPoint | undefined;
		let max: ResolvedPoint | undefined;
		const values: number[] = [];
		let cosine = 0,
			sine = 0;
		for (const p of this.points) {
			if (p.value === undefined) continue;
			result.add(p.value);
			if (!min || p.value < min.value) min = p;
			if (!max || p.value > max.value) max = p;
			if (metric !== "phase") values.push(p.value);
			else {
				const radians = (p.value * Math.PI) / 180;
				cosine += Math.cos(radians);
				sine += Math.sin(radians);
			}
		}
		if (!min || !max) return;
		const outliers = new Set<TrendPoint>();
		if (metric === "phase") {
			// Opposing directions can cancel: no preferred angle or finite spread.
			const length = Math.min(1, Math.hypot(cosine, sine) / result.count);
			const resolved = length > 1e-12;
			return {
				count: result.count,
				min,
				max,
				outliers,
				mean: resolved ? (Math.atan2(sine, cosine) * 180) / Math.PI : undefined,
				deviation: resolved
					? (Math.sqrt(-2 * Math.log(length)) * 180) / Math.PI
					: undefined,
			} satisfies TrendSummary;
		}
		values.sort((a, b) => a - b);
		if (values.length >= 4 && min.value !== max.value) {
			const q1 = quantile(values, 0.25);
			const q3 = quantile(values, 0.75);
			const whisker = 1.5 * (q3 - q1);
			for (const p of this.points) {
				if (
					p.value !== undefined &&
					(p.value < q1 - whisker || p.value > q3 + whisker)
				)
					outliers.add(p);
			}
		}
		return {
			count: result.count,
			min,
			max,
			mean: result.mean,
			deviation: Math.sqrt(Math.max(0, result.m2 / result.count)),
			percentiles: {
				p05: quantile(values, 0.05),
				median: quantile(values, 0.5),
				p95: quantile(values, 0.95),
			},
			outliers,
		} satisfies TrendSummary;
	}
}

export function trendLabel(
	point: TrendPoint,
	summary: TrendSummary | undefined,
) {
	if (point.value === undefined) return "Unresolved";
	const outlier = summary?.outliers.has(point);
	if (point === summary?.min && point === summary.max)
		return "Minimum and maximum";
	if (point === summary?.min) return outlier ? "Minimum; Outlier" : "Minimum";
	if (point === summary?.max) return outlier ? "Maximum; Outlier" : "Maximum";
	return outlier ? "Outlier" : undefined;
}

export function captureUtc({ time }: TrendFrameIdentity) {
	return time === undefined ? undefined : new Date(time).toISOString();
}

export type TrendAxis = { first: number; last: number; origin?: number };

export function trendAxis(points: readonly TrendPoint[]): TrendAxis {
	let earliest = Infinity;
	let latest = -Infinity;
	for (const { time } of points) {
		if (time === undefined) {
			earliest = Infinity;
			break;
		}
		earliest = Math.min(earliest, time);
		latest = Math.max(latest, time);
	}
	if (earliest < latest)
		return { first: 0, last: (latest - earliest) / 1000, origin: earliest };
	return {
		first: points[0]?.ordinal ?? 0,
		last: points.at(-1)?.ordinal ?? 0,
	};
}

export function trendRows(
	points: readonly TrendPoint[],
	metric: Metric,
	unit: string,
	summary: TrendSummary | undefined,
) {
	return points.map((point) => [
		"trend",
		metric,
		point.value,
		unit,
		point.count,
		point.ordinal,
		point.name,
		captureUtc(point),
		trendLabel(point, summary),
	]);
}

export function csvField(value: string | number | undefined) {
	if (typeof value !== "string") return value ?? "";
	const safe = /^\s*[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
	return `"${safe.replaceAll('"', '""')}"`;
}

export function measurementCsv(
	rows: readonly (readonly (string | number | undefined)[])[],
) {
	return `section,field,value,unit,event_count,observed_frame,record,capture_utc,evidence\r\n${rows.map((row) => Array.from({ length: 9 }, (_, i) => csvField(row[i])).join(",")).join("\r\n")}\r\n`;
}

export function histogram(values: number[], bins = 12) {
	if (!values.length) return;
	const min = Math.min(...values);
	const max = Math.max(...values);
	const counts = new Array<number>(min === max ? 1 : bins).fill(0);
	for (const value of values) {
		const i =
			min === max
				? 0
				: Math.min(bins - 1, Math.floor(((value - min) / (max - min)) * bins));
		counts[i]++;
	}
	return { min, max, counts };
}
