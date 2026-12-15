import type { Annotation } from "./annotations.ts";
import { csvField } from "./lab-data.ts";

type RangeReadings = {
	valid: number;
	mean: number | undefined;
	rms: number | undefined;
	min: number | undefined;
	max: number | undefined;
	energyJ: number | undefined;
	energyCoverageUs: number | undefined;
};

export function rangeReadings(
	values: Float64Array,
	{ start, end }: Pick<Annotation, "start" | "end">,
	stepUs: number,
	unit: string,
): RangeReadings {
	const stepSeconds = stepUs * 1e-6;
	const power = unit === "W";
	let valid = 0,
		min = Infinity,
		max = -Infinity,
		scale = 0,
		sum = 0,
		squares = 0,
		previous = NaN,
		pairs = 0,
		energyJ = 0;
	for (let i = start; i < end; i++) {
		const value = values[i];
		if (!Number.isFinite(value)) {
			previous = NaN;
			continue;
		}
		valid++;
		min = Math.min(min, value);
		max = Math.max(max, value);
		// Normalize before squaring so finite samples cannot overflow the RMS sum.
		const magnitude = Math.abs(value);
		if (magnitude > scale) {
			const ratio = scale / magnitude;
			sum *= ratio;
			squares *= ratio * ratio;
			scale = magnitude;
		}
		if (scale) {
			const normalized = value / scale;
			sum += normalized;
			squares += normalized * normalized;
		}
		if (power && Number.isFinite(previous)) {
			energyJ += (previous / 2 + value / 2) * stepSeconds;
			pairs++;
		}
		previous = value;
	}
	return {
		valid,
		mean: valid ? (sum / valid) * scale : undefined,
		rms: valid ? Math.sqrt(squares / valid) * scale : undefined,
		min: valid ? min : undefined,
		max: valid ? max : undefined,
		energyJ: pairs ? energyJ : undefined,
		energyCoverageUs: power ? pairs * stepUs : undefined,
	};
}

export type RangeTrace = {
	label: string;
	unit: string;
} & RangeReadings;

export function rangeResultsCsv(
	results: readonly { note: Annotation; traces: readonly RangeTrace[] }[],
	stepUs: number,
) {
	const lines = [
		"name,kind,start_sample,end_sample_exclusive,start_us,end_us_exclusive,trace,unit,valid_samples,missing_samples,mean,rms,min,max,energy_j,energy_coverage_us",
	];
	for (const {
		note: { start, end, text },
		traces,
	} of results) {
		for (const t of traces) {
			lines.push(
				[
					text,
					end - start === 1 ? "cursor" : "range",
					start,
					end,
					start * stepUs,
					end * stepUs,
					t.label,
					t.unit,
					t.valid,
					end - start - t.valid,
					t.mean,
					t.rms,
					t.min,
					t.max,
					t.energyJ,
					t.energyCoverageUs,
				]
					.map(csvField)
					.join(","),
			);
		}
	}
	return `${lines.join("\r\n")}\r\n`;
}
