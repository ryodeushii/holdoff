import { csvField, observeLabCycles } from "./lab-data.ts";
import type { Frame } from "./record.ts";

export const gateMetrics = {
	period: "Period",
	duty: "Duty cycle",
	frequency: "Frequency",
	high: "High width",
	low: "Low width",
	rms: "RMS",
	mean: "Mean",
	min: "Minimum",
	max: "Maximum",
	vpp: "Peak-to-peak",
	stdev: "Population standard deviation",
} as const;

export type GateTraces = {
	labels: readonly string[];
	units: readonly string[];
	values: readonly Float64Array[];
	context: string;
};

// Gate and observation bounds are half-open intervals in original samples.
export type MeasurementGate = {
	channel: number | string;
	start: number;
	end: number;
	metric: keyof typeof gateMetrics;
};

export type CycleRow = {
	start: number;
	end: number;
	value?: number;
	reason?: string;
};

export type GateResult = {
	gate: MeasurementGate;
	label: string;
	unit: string;
	context?: string;
	value?: number;
	sample?: number;
	valid: number;
	rows: CycleRow[];
	reason?: string;
};

const timingUnits = {
	period: "µs",
	duty: "%",
	frequency: "Hz",
	high: "µs",
	low: "µs",
} as const;

type Metric = MeasurementGate["metric"];
type TimingMetric = keyof typeof timingUnits;
type SampleMetric = Exclude<Metric, TimingMetric>;

function isTiming(metric: Metric): metric is TimingMetric {
	return Object.hasOwn(timingUnits, metric);
}

function measureSamples(
	values: Float64Array,
	metric: SampleMetric,
	result: GateResult,
) {
	const { start, end } = result.gate;
	let count = 0;
	let min = Infinity;
	let max = -Infinity;
	let scale = 0;
	let origin = 0;
	let mean = 0;
	let squares = 0;
	const extrema = metric === "min" || metric === "max" || metric === "vpp";
	for (let i = start; i < end; i++) {
		const value = values[i];
		if (!Number.isFinite(value)) continue;
		count++;
		if (extrema) {
			if (value < min) {
				min = value;
				if (metric === "min") result.sample = i;
			}
			if (value > max) {
				max = value;
				if (metric === "max") result.sample = i;
			}
			continue;
		}

		// Scale the running moments before squaring or subtracting large samples.
		const magnitude = Math.abs(value);
		if (magnitude > scale) {
			const ratio = scale / magnitude;
			mean *= ratio;
			squares *= ratio ** 2;
			scale = magnitude;
		}
		if (!scale) continue;
		if (metric === "rms") {
			squares += (value / scale) ** 2;
		} else if (metric === "mean") {
			mean += (value / scale - mean) / count;
		} else {
			// Center near the signal to preserve small spread on a large offset.
			if (count === 1) origin = value;
			const offset = value - origin;
			const normalized = Number.isFinite(offset)
				? offset / scale
				: value / scale - origin / scale;
			const delta = normalized - mean;
			mean += delta / count;
			squares += delta * (normalized - mean);
		}
	}

	result.valid = count;
	if (!count) {
		result.reason = "No finite samples";
		return;
	}
	let value: number;
	switch (metric) {
		case "min":
			value = min;
			break;
		case "max":
			value = max;
			break;
		case "vpp":
			value = max - min;
			break;
		case "mean":
			value = mean * scale;
			break;
		case "rms":
		case "stdev":
			value = Math.sqrt(squares / count) * scale;
			break;
	}
	if (Number.isFinite(value)) result.value = value;
	else result.reason = "Result is not representable";
}

function cycleValue(
	metric: TimingMetric,
	duration: number,
	highWidth: number,
	us: number,
) {
	switch (metric) {
		case "period":
			return duration * us;
		case "duty":
			return (highWidth / duration) * 100;
		case "frequency":
			return 1e6 / (duration * us);
		case "high":
			return highWidth * us;
		case "low":
			return (duration - highWidth) * us;
	}
}

// Average resolved cycles, using reciprocal mean period for frequency.
export function measureGate(
	frame: Frame,
	gate: MeasurementGate,
	traces?: GateTraces,
): GateResult {
	const { channel, start, end, metric } = gate;
	const raw = typeof channel === "number";
	let values: Float64Array | undefined;
	let label: string;
	let sampleUnit: string;
	let rawRange: number | undefined;
	if (raw) {
		const index = frame.channels.indexOf(channel);
		values = frame.values[index];
		label = `Raw CH${channel}`;
		sampleUnit = "V";
		if (frame.raw) rawRange = frame.ranges[index];
	} else {
		const index = traces?.labels.indexOf(channel) ?? -1;
		values = traces?.values[index];
		label = channel.startsWith("CH") ? `Display ${channel}` : channel;
		sampleUnit = traces?.units[index] ?? "";
	}
	const timing = isTiming(metric);
	const unit = timing ? timingUnits[metric] : sampleUnit;
	const result: GateResult = { gate, label, unit, valid: 0, rows: [] };
	if (!raw && traces) result.context = traces.context;
	if (!values) {
		result.reason = raw
			? "Input is not in this record"
			: "Named trace is not available in this record";
		return result;
	}
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end <= start ||
		end > values.length
	) {
		result.reason = "Invalid sample range for this record";
		return result;
	}
	if (!timing) {
		measureSamples(values, metric, result);
		return result;
	}

	let resolved = 0;
	let mean = 0;
	const { count, hasLevels } = observeLabCycles(
		values,
		start,
		end,
		(first, last, highWidth, gap) => {
			// The selection includes exactly the samples inside the crossings.
			const row: CycleRow = { start: Math.ceil(first), end: Math.ceil(last) };
			if (highWidth === undefined) {
				row.reason = gap
					? "Gap between rising crossings"
					: "Half-cycle shorter than two samples";
			} else {
				const duration = last - first;
				const value = cycleValue(metric, duration, highWidth, frame.us);
				if (Number.isFinite(value)) {
					row.value = value;
					const observation = metric === "frequency" ? duration : value;
					mean += (observation - mean) / ++resolved;
				} else {
					row.reason = "Result is not representable";
				}
			}
			result.rows.push(row);
		},
		rawRange,
	);
	result.valid = count;
	if (resolved)
		result.value = metric === "frequency" ? 1e6 / (mean * frame.us) : mean;
	else if (!count) result.reason = "No finite samples";
	else if (!hasLevels) result.reason = "Signal levels could not be resolved";
	else result.reason = "No resolved cycles";
	return result;
}

export function gatesCsv(results: GateResult[], us: number): string {
	const lines = [
		"gate_index,observation_index,channel,metric,gate_start_sample,gate_end_sample_exclusive,gate_valid_samples,gate_missing_samples,start_sample,end_sample_exclusive,start_us,end_us_exclusive,value,unit,status,reason,trace_label,trace_context,sample",
	];
	for (const [i, result] of results.entries()) {
		const { gate, rows, valid, value, reason, label, unit, context, sample } =
			result;
		const observations = rows.length ? rows : [undefined];
		for (const [j, row] of observations.entries()) {
			const start = row?.start ?? gate.start;
			const end = row?.end ?? gate.end;
			const observed = row ? row.value : value;
			lines.push(
				[
					i + 1,
					row ? j + 1 : undefined,
					gate.channel,
					gate.metric,
					gate.start,
					gate.end,
					valid,
					gate.end - gate.start - valid,
					start,
					end,
					start * us,
					end * us,
					observed,
					unit,
					observed === undefined ? "unresolved" : "resolved",
					row ? row.reason : reason,
					label,
					j === 0 ? context : undefined,
					sample,
				]
					.map(csvField)
					.join(","),
			);
		}
	}
	return `${lines.join("\r\n")}\r\n`;
}
