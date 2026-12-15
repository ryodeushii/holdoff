import {
	type AuditEstimate,
	type AuditSpec,
	auditEstimate,
	auditLimit,
} from "./audit.ts";
import { quantile } from "./lab-data.ts";
import type { Frame } from "./record.ts";

type TrendPoint = { index: number; skipped: number; estimate: AuditEstimate };
type ResolvedPoint = TrendPoint & { estimate: Exclude<AuditEstimate, string> };
function hasEstimate(point: TrendPoint): point is ResolvedPoint {
	return typeof point.estimate !== "string";
}

export type RecordingTrend = {
	points: readonly TrendPoint[];
	resolved: number;
	gaps: number;
	omitted: number;
	min?: ResolvedPoint;
	max?: ResolvedPoint;
	outliers: readonly ResolvedPoint[];
};

export function recordingTrend(spec: AuditSpec) {
	const points: TrendPoint[] = [];
	let gaps = 0;
	let omitted = 0;
	return {
		visit(frame: Frame, index: number, skipped: number) {
			if (points.length >= auditLimit)
				throw Error(
					`Trend exceeds ${auditLimit.toLocaleString("en-US")} frames. No partial trend issued.`,
				);
			const estimate = auditEstimate(frame, spec);
			points.push({ index, skipped, estimate });
			if (skipped) {
				gaps++;
				omitted += skipped;
			}
			return estimate;
		},
		result(): RecordingTrend {
			const screen = spec.metric[0] !== "phase";
			const values: number[] = [];
			let min: ResolvedPoint | undefined;
			let max: ResolvedPoint | undefined;
			let resolved = 0;
			for (const point of points) {
				if (!hasEstimate(point)) continue;
				const { value } = point.estimate;
				if (!min || value < min.estimate.value) min = point;
				if (!max || value > max.estimate.value) max = point;
				resolved++;
				if (screen) values.push(value);
			}
			const outliers: ResolvedPoint[] = [];
			if (values.length >= 4 && min?.estimate.value !== max?.estimate.value) {
				values.sort((a, b) => a - b);
				const q1 = quantile(values, 0.25);
				const q3 = quantile(values, 0.75);
				const whisker = 1.5 * (q3 - q1);
				for (const point of points) {
					if (!hasEstimate(point)) continue;
					const { value } = point.estimate;
					if (value < q1 - whisker || value > q3 + whisker)
						outliers.push(point);
				}
			}
			return { points, resolved, gaps, omitted, min, max, outliers };
		},
	};
}
