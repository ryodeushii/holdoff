import { durationMs, preset } from "./burst.ts";
import {
	defaults,
	maxSamples,
	sampleDepths,
	times,
	validate,
} from "./settings.ts";
import {
	defaultMinimumCycles,
	frequencies,
	maxSweepPoints,
	measureSweepPoint,
	type SweepEvidence,
	type SweepPlan,
	type SweepPoint,
	switchCapture,
} from "./sweep.ts";

export type SweepTrial = { point: SweepPoint; vpp: number; offset: number };

type StoredPoint = Omit<SweepPoint, "evidence"> & {
	evidence?: Omit<SweepEvidence, "raw" | "firstSample" | "endSample"> & {
		raw: string;
	};
};
type StoredTrial = Omit<SweepTrial, "point"> & { point: StoredPoint };

export type SweepRecord = {
	plan: SweepPlan;
	points: SweepPoint[];
	vpp: number;
	offset: number;
	repeats?: SweepTrial[];
};

const maxFrameBytes = maxSamples(2) * 2;
const maxEncodedFrame = 4 * Math.ceil(maxFrameBytes / 3);
export const maxSweepRepeats = 128;
export const maxSweepFileBytes =
	// Each trial may have its own 64-entry calibration snapshot.
	(maxSweepPoints + maxSweepRepeats) * (maxEncodedFrame + 24 * 1024);

function encodePoint({ evidence, ...point }: SweepPoint) {
	if (!evidence) return point;
	const { raw, firstSample: _, endSample: __, ...metadata } = evidence;
	let bytes = "";
	for (let i = 0; i < raw.byteLength; i++)
		bytes += String.fromCharCode(raw.getUint8(i));
	return { ...point, evidence: { ...metadata, raw: btoa(bytes) } };
}

function encodeTrial({ point, ...trial }: SweepTrial) {
	return { ...trial, point: encodePoint(point) };
}

export function saveSweep({ repeats = [], points, ...record }: SweepRecord) {
	const square = record.plan.switching !== undefined;
	const multi = repeats.length > 1;
	if (repeats.length > (square ? 1 : maxSweepRepeats))
		throw new Error("Too many sweep repeats.");
	if (
		multi &&
		(points.some((p) => !p.evidence) ||
			repeats.some(({ point }) => !point.evidence))
	)
		throw new Error(
			"Saving multiple trials requires ADC evidence for every point.",
		);
	return JSON.stringify({
		format: square
			? "open-hantek/switching-1"
			: multi
				? "open-hantek/sweep-3"
				: "open-hantek/sweep-2",
		...record,
		points: points.map(encodePoint),
		...(multi
			? { repeats: repeats.map(encodeTrial) }
			: { repeat: repeats[0] && encodeTrial(repeats[0]) }),
	});
}

export function loadSweep(text: string): SweepRecord {
	const invalid = new Error("Invalid Open Hantek sweep.");
	if (text.length > maxSweepFileBytes) throw invalid;
	const data = JSON.parse(text);
	const legacy = data?.format === "open-hantek/sweep-1";
	const square = data?.format === "open-hantek/switching-1";
	const multi = data?.format === "open-hantek/sweep-3";
	if (
		(!legacy && !square && !multi && data?.format !== "open-hantek/sweep-2") ||
		square !== (data?.plan?.switching !== undefined) ||
		typeof data.plan?.log !== "boolean"
	)
		throw invalid;
	const { vpp, offset, points: storedPoints, repeat, repeats } = data;
	if (
		multi
			? repeat !== undefined ||
				!Array.isArray(repeats) ||
				!repeats.length ||
				repeats.length > maxSweepRepeats
			: repeats !== undefined
	)
		throw invalid;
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

	function point(p: StoredPoint, hz: number, triggerLevel: number): SweepPoint {
		if (p?.hz !== hz || !Number.isFinite(p.elapsedMs) || p.elapsedMs < 0)
			throw invalid;
		if (!square && p.switching !== undefined) throw invalid;
		const evidence = p.evidence;
		if (evidence === undefined) {
			if (square || multi) throw invalid;
			const { evidence: _, ...summary } = p;
			const { issue, gainDb, phaseDeg, referenceVpp, responseVpp } = summary;
			if (
				issue !== undefined &&
				(typeof issue !== "string" ||
					!issue.trim() ||
					issue.length > 512 ||
					/^[\s]*[=+@-]|[\r\n]/.test(issue))
			)
				throw invalid;
			const valid = plan.reference !== null && !issue;
			for (const v of [referenceVpp, responseVpp]) {
				if (v === undefined && !valid) continue;
				if (plan.reference === null || !Number.isFinite(v) || !(v && v > 0))
					throw invalid;
			}
			if (
				valid
					? !Number.isFinite(gainDb) ||
						Math.abs(gainDb ?? Infinity) > 1000 ||
						!Number.isFinite(phaseDeg) ||
						Math.abs(phaseDeg ?? Infinity) > 180
					: gainDb !== undefined || phaseDeg !== undefined
			)
				throw invalid;
			return summary;
		}
		if (!evidence || plan.reference === null || plan.response === null)
			throw invalid;
		const { raw, timeUs, triggered, reference, response } = evidence;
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
		const bytes = atob(raw);
		const samples = bytes.length / 2;
		if (!sampleDepths.includes(samples) || samples > maxSamples(2))
			throw invalid;
		const version =
			evidence.conversionVersion === undefined ? 1 : evidence.conversionVersion;
		if (version !== 1 && version !== 2) throw invalid;
		const settings = {
			...defaults,
			legacyScale: version === 1 ? (true as const) : undefined,
			calibration: evidence.calibration,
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
			level: square ? triggerLevel : 0,
		};
		validate(settings);
		if (plan.switching) {
			const expected = switchCapture(
				hz,
				plan.minimumCycles,
				plan.switching.duty,
			);
			if (
				timeUs !== expected.timeUs ||
				samples !== expected.samples ||
				reference.ac ||
				response.ac
			)
				throw invalid;
		}
		// Fill the final buffer directly; Uint8Array.from(string) materializes
		// an intermediate array of one-character strings per frame.
		const packed = new Uint8Array(bytes.length);
		for (let i = 0; i < bytes.length; i++) packed[i] = bytes.charCodeAt(i);
		return {
			hz,
			elapsedMs: p.elapsedMs,
			...measureSweepPoint(
				new DataView(packed.buffer),
				settings,
				triggered,
				hz,
				plan.minimumCycles,
				plan.switching?.spec,
			),
		};
	}
	const points = storedPoints.map((p, i) => point(p, steps[i], offset));
	const record: SweepRecord = { plan, points, vpp, offset };
	if (multi || repeat !== undefined) {
		if (plan.reference === null) throw invalid;
		const trials: (StoredTrial | null)[] = multi ? repeats : [repeat];
		record.repeats = trials.map((stored) => {
			const hz = stored?.point?.hz;
			if (!stored || hz === undefined || !points.some((p) => p.hz === hz))
				throw invalid;
			const { vpp, offset } = stored;
			durationMs({ ...preset, vpp, offset, loopback: null }, true);
			return { vpp, offset, point: point(stored.point, hz, offset) };
		});
	}
	return record;
}
