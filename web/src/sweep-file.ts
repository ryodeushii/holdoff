import { durationMs, preset } from "./burst.ts";
import {
	defaults,
	maxSamples,
	sampleDepths,
	times,
	timing,
	validate,
} from "./settings.ts";
import {
	defaultMinimumCycles,
	frequencies,
	maxSweepPoints,
	type SweepEvidence,
	type SweepPlan,
	type SweepPoint,
	sweepWindow,
} from "./sweep.ts";

export type SweepRecord = {
	plan: SweepPlan;
	points: SweepPoint[];
	vpp: number;
	offset: number;
	repeat?: { point: SweepPoint; vpp: number; offset: number };
};

const maxFrameBytes = maxSamples(2) * 2;
const maxEncodedFrame = 4 * Math.ceil(maxFrameBytes / 3);
export const maxSweepFileBytes =
	(maxSweepPoints + 1) * (maxEncodedFrame + 2048);

function encodePoint({ evidence, ...point }: SweepPoint) {
	if (!evidence) return point;
	const { raw, firstSample: _, endSample: __, ...metadata } = evidence;
	let bytes = "";
	for (let i = 0; i < raw.byteLength; i++)
		bytes += String.fromCharCode(raw.getUint8(i));
	return { ...point, evidence: { ...metadata, raw: btoa(bytes) } };
}

export function saveSweep({ repeat, points, ...record }: SweepRecord) {
	return JSON.stringify({
		format: "open-hantek/sweep-2",
		...record,
		points: points.map(encodePoint),
		repeat: repeat && { ...repeat, point: encodePoint(repeat.point) },
	});
}

export function loadSweep(text: string): SweepRecord {
	const invalid = new Error("Invalid Open Hantek sweep.");
	if (text.length > maxSweepFileBytes) throw invalid;
	const data = JSON.parse(text);
	const legacy = data?.format === "open-hantek/sweep-1";
	if (
		(!legacy && data?.format !== "open-hantek/sweep-2") ||
		typeof data.plan?.log !== "boolean"
	)
		throw invalid;
	const { vpp, offset, points: storedPoints, repeat: storedRepeat } = data;
	const plan: SweepPlan = legacy
		? { ...data.plan, minimumCycles: defaultMinimumCycles }
		: data.plan;
	const steps = frequencies(plan);
	durationMs({ ...preset, vpp, offset, loopback: null }, true);
	if (
		!Array.isArray(storedPoints) ||
		!storedPoints.length ||
		storedPoints.length > steps.length
	)
		throw invalid;

	function point(
		p: Omit<SweepPoint, "evidence"> & {
			evidence?: Omit<SweepEvidence, "raw" | "firstSample" | "endSample"> & {
				raw: string;
			};
		},
		hz: number,
	): SweepPoint {
		if (p?.hz !== hz || !Number.isFinite(p.elapsedMs) || p.elapsedMs < 0)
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
		const { evidence, ...summary } = p;
		if (legacy || evidence === undefined) return summary;
		if (plan.reference === null || plan.response === null) throw invalid;
		const { raw, timeUs, triggered, fittedSamples, reference, response } =
			evidence ?? {};
		if (
			typeof raw !== "string" ||
			raw.length > maxEncodedFrame ||
			!times.includes(timeUs) ||
			typeof triggered !== "boolean" ||
			reference?.channel !== plan.reference ||
			response?.channel !== plan.response ||
			reference.enabled !== true ||
			response.enabled !== true
		)
			throw invalid;
		const packed = Uint8Array.from(atob(raw), (code) => code.charCodeAt(0));
		const samples = packed.length / 2;
		if (!sampleDepths.includes(samples) || samples > maxSamples(2))
			throw invalid;
		validate({
			...defaults,
			channels: defaults.channels.map((channel, i) =>
				i + 1 === reference.channel
					? reference
					: i + 1 === response.channel
						? response
						: { ...channel, enabled: false },
			),
			timeUs,
			samples,
			source: reference.channel - 1,
			auto: true,
			level: 0,
		});
		const window = sweepWindow(samples, triggered);
		const cycles = ((fittedSamples - 1) * timing(timeUs).intervalNs * hz) / 1e9;
		if (
			!Number.isInteger(fittedSamples) ||
			fittedSamples < 0 ||
			fittedSamples > window.endSample - window.firstSample ||
			(fittedSamples === 0 ? !p.issue : cycles + 1e-9 < plan.minimumCycles)
		)
			throw invalid;
		return {
			...summary,
			evidence: {
				raw: new DataView(packed.buffer),
				timeUs,
				triggered,
				fittedSamples,
				reference,
				response,
				...window,
			},
		};
	}
	const points = storedPoints.map((p, i) => point(p, steps[i]));
	const record: SweepRecord = { plan, points, vpp, offset };
	if (!legacy && storedRepeat !== undefined) {
		const hz = storedRepeat?.point?.hz;
		if (plan.reference === null || !points.some((p) => p.hz === hz))
			throw invalid;
		const { vpp, offset } = storedRepeat;
		durationMs({ ...preset, vpp, offset, loopback: null }, true);
		record.repeat = { vpp, offset, point: point(storedRepeat.point, hz) };
	}
	return record;
}
