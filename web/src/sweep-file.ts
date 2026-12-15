import { durationMs, preset } from "./burst.ts";
import { frequencies, type SweepPlan, type SweepPoint } from "./sweep.ts";

export type SweepRecord = {
	plan: SweepPlan;
	points: SweepPoint[];
	vpp: number;
	offset: number;
};
export function saveSweep(record: SweepRecord) {
	return JSON.stringify({ format: "open-hantek/sweep-1", ...record });
}

export function loadSweep(text: string): SweepRecord {
	const invalid = new Error("Invalid Open Hantek sweep.");
	const data = JSON.parse(text);
	if (
		data?.format !== "open-hantek/sweep-1" ||
		typeof data.plan?.log !== "boolean"
	)
		throw invalid;
	const { plan, points, vpp, offset }: SweepRecord = data;
	const steps = frequencies(plan);
	durationMs({ ...preset, vpp, offset, loopback: null }, true);
	if (!Array.isArray(points) || !points.length || points.length > steps.length)
		throw invalid;
	for (const [i, p] of points.entries()) {
		if (p?.hz !== steps[i] || !Number.isFinite(p.elapsedMs) || p.elapsedMs < 0)
			throw invalid;
		if (
			p.issue !== undefined &&
			(typeof p.issue !== "string" ||
				!p.issue.trim() ||
				p.issue.length > 512 ||
				/^[\s]*[=+@-]|[\r\n]/.test(p.issue))
		)
			throw invalid;
		const valid = plan.reference !== null && !p.issue;
		for (const v of [p.referenceVpp, p.responseVpp]) {
			if (v === undefined && !valid) continue;
			if (plan.reference === null || !Number.isFinite(v) || !(v && v > 0))
				throw invalid;
		}
		if (valid) {
			if (
				!Number.isFinite(p.gainDb) ||
				Math.abs(p.gainDb ?? Infinity) > 1000 ||
				!Number.isFinite(p.phaseDeg) ||
				Math.abs(p.phaseDeg ?? Infinity) > 180
			)
				throw invalid;
		} else if (p.gainDb !== undefined || p.phaseDeg !== undefined)
			throw invalid;
	}
	return { plan, points, vpp, offset };
}
