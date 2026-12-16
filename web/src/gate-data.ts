import { csvField, observeLabCycles } from "./lab-data.ts";
import type { Frame } from "./record.ts";

// Gate and observation bounds are half-open intervals in original samples.
export type MeasurementGate = {
	channel: number;
	start: number;
	end: number;
	metric: "period" | "duty" | "rms";
};

export type CycleRow = {
	start: number;
	end: number;
	value?: number;
	reason?: string;
};

export type GateResult = {
	gate: MeasurementGate;
	value?: number;
	valid: number;
	rows: CycleRow[];
	reason?: string;
};

const units = { period: "µs", duty: "%", rms: "V" } as const;

function rms(values: Float64Array, start: number, end: number) {
	let valid = 0;
	let scale = 0;
	let squares = 0;
	for (let i = start; i < end; i++) {
		const magnitude = Math.abs(values[i]);
		if (!Number.isFinite(magnitude)) continue;
		valid++;
		if (magnitude > scale) {
			squares *= (scale / magnitude) ** 2;
			scale = magnitude;
		}
		// Normalize before squaring to preserve finite readings at any scale.
		if (scale) squares += (magnitude / scale) ** 2;
	}
	return {
		valid,
		value: valid ? Math.sqrt(squares / valid) * scale : undefined,
	};
}

// Timing values are the mean of resolved cycles; RMS uses every finite sample.
export function measureGate(frame: Frame, gate: MeasurementGate): GateResult {
	const { channel, start, end, metric } = gate;
	const index = frame.channels.indexOf(channel);
	const values = frame.values[index];
	const result: GateResult = { gate, valid: 0, rows: [] };
	if (!values) {
		result.reason = "Input is not in this record";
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
	if (metric === "rms") {
		const { valid, value } = rms(values, start, end);
		result.valid = valid;
		if (value !== undefined) result.value = value;
		else result.reason = "No finite samples";
		return result;
	}

	let resolved = 0;
	let mean = 0;
	const { count, hasLevels } = observeLabCycles(
		frame,
		index,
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
				row.value =
					metric === "period"
						? duration * frame.us
						: (highWidth / duration) * 100;
				mean += (row.value - mean) / ++resolved;
			}
			result.rows.push(row);
		},
	);
	result.valid = count;
	if (resolved) result.value = mean;
	else if (!count) result.reason = "No finite samples";
	else if (!hasLevels) result.reason = "Signal levels could not be resolved";
	else result.reason = "No resolved cycles";
	return result;
}

export function gatesCsv(results: GateResult[], us: number): string {
	const lines = [
		"gate_index,observation_index,channel,metric,gate_start_sample,gate_end_sample_exclusive,gate_valid_samples,gate_missing_samples,start_sample,end_sample_exclusive,start_us,end_us_exclusive,value,unit,status,reason",
	];
	for (const [i, { gate, rows, valid, value, reason }] of results.entries()) {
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
					units[gate.metric],
					observed === undefined ? "unresolved" : "resolved",
					row ? row.reason : reason,
				]
					.map(csvField)
					.join(","),
			);
		}
	}
	return `${lines.join("\r\n")}\r\n`;
}
