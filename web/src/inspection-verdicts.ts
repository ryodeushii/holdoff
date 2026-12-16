import { auditLimit } from "./audit.ts";
import type { RecordingInfo } from "./disk.ts";
import {
	maxInspectionBytes,
	parseInspection,
	type Verdict,
} from "./inspection.ts";
import { conversionProfile, type Frame, legacyProfile } from "./record.ts";

const format = "open-hantek-live-verdicts-v1";
const maxReasonLength = 256;
export const maxLiveVerdictsBytes = 2 * maxInspectionBytes + auditLimit * 384;

export type FrameVerdict = Verdict & { sequence: number; time: number };
export type LiveVerdicts = {
	format: typeof format;
	inspection: string;
	started: number;
	profile: string;
	frames: FrameVerdict[];
};

type VerdictComparison = {
	state: "agree" | "different" | "unverified";
	detail: string;
};

export function liveVerdicts(
	inspection: string,
	started: number,
	frames: FrameVerdict[],
): LiveVerdicts {
	return { format, inspection, started, profile: conversionProfile, frames };
}

const validTime = (time: unknown): time is number =>
	typeof time === "number" && time >= 0 && time <= 8.64e15;

export function parseLiveVerdicts(json: string): LiveVerdicts {
	const invalid = Error("Choose a valid Open Hantek live verdicts file.");
	if (json.length > maxLiveVerdictsBytes) throw invalid;
	let data: LiveVerdicts;
	try {
		data = JSON.parse(json);
	} catch {
		throw invalid;
	}
	if (
		data?.format !== format ||
		typeof data.inspection !== "string" ||
		!validTime(data.started) ||
		typeof data.profile !== "string" ||
		!data.profile.length ||
		!Array.isArray(data.frames) ||
		data.frames.length === 0 ||
		data.frames.length > auditLimit
	)
		throw invalid;
	let previous = 0;
	let time = 0;
	for (const row of data.frames) {
		if (
			!row ||
			!Number.isSafeInteger(row.sequence) ||
			row.sequence <= previous ||
			!validTime(row.time) ||
			row.time < time ||
			(row.state !== "pass" &&
				row.state !== "fail" &&
				row.state !== "incomplete") ||
			typeof row.reason !== "string" ||
			!row.reason.length ||
			row.reason.length > maxReasonLength ||
			(row.sample !== undefined &&
				(row.state !== "fail" ||
					!Number.isSafeInteger(row.sample) ||
					row.sample < 0))
		)
			throw invalid;
		previous = row.sequence;
		time = row.time;
	}
	parseInspection(data.inspection);
	return data;
}

function sameInspection(a: string, b: string) {
	if (a === b) return true;
	function equal(left: unknown, right: unknown): boolean {
		if (left === right) return true;
		if (
			!left ||
			!right ||
			typeof left !== "object" ||
			typeof right !== "object"
		)
			return false;
		if (Array.isArray(left))
			return (
				Array.isArray(right) &&
				left.length === right.length &&
				left.every((value, i) => equal(value, right[i]))
			);
		if (Array.isArray(right)) return false;
		const keys = Object.keys(left);
		return (
			keys.length === Object.keys(right).length &&
			keys.every(
				(key) =>
					Object.hasOwn(right, key) &&
					equal(
						(left as Record<string, unknown>)[key],
						(right as Record<string, unknown>)[key],
					),
			)
		);
	}
	try {
		return equal(JSON.parse(a), JSON.parse(b));
	} catch {
		return false;
	}
}

function describe(verdict: Verdict) {
	return `${verdict.state}: ${verdict.reason}${verdict.sample === undefined ? "" : ` (sample ${verdict.sample})`}`;
}

export function compareLiveVerdicts(
	live: LiveVerdicts,
	inspection: string,
	recordedInspection: string,
	recording: Pick<RecordingInfo, "started" | "count" | "complete">,
) {
	if (
		!sameInspection(live.inspection, inspection) ||
		!sameInspection(live.inspection, recordedInspection)
	)
		throw Error(
			"Live verdicts, recording and current frozen test must use the same test. Choose Use recorded test first.",
		);
	if (!recording.complete)
		throw Error("Cannot verify an unfinished recording.");
	if (live.profile !== conversionProfile && live.profile !== legacyProfile)
		throw Error(
			"Live verdicts use a different acquisition conversion profile.",
		);
	if (live.started !== recording.started)
		throw Error("Live verdicts are from a different recording.");
	if (!live.frames.length || live.frames.length !== recording.count)
		throw Error("Live verdicts do not cover every frame in the recording.");

	let count = 0;
	let unpaired: number | undefined;
	let differences = 0;
	let firstDifference = "";
	let incomplete = 0;
	let firstLiveFailure: string | undefined;
	let firstReplayFailure: string | undefined;
	return {
		visit(frame: Frame, replayed: Verdict) {
			const committed = live.frames[count++];
			const source = frame.acquisition;
			if (
				!committed ||
				!source ||
				source.profile !== live.profile ||
				committed.sequence !== source.sequence ||
				committed.time !== source.usbCompletedMs
			) {
				unpaired ??= count;
				return;
			}
			if (committed.state === "fail")
				firstLiveFailure ??= `#${count} ${describe(committed)}`;
			if (replayed.state === "fail")
				firstReplayFailure ??= `#${count} ${describe(replayed)}`;
			if (committed.state === "incomplete" || replayed.state === "incomplete")
				incomplete++;
			if (
				committed.state !== replayed.state ||
				committed.reason !== replayed.reason ||
				committed.sample !== replayed.sample
			) {
				if (++differences === 1)
					firstDifference = `Record #${count}: live ${describe(committed)}; replay ${describe(replayed)}.`;
			}
		},
		result(): VerdictComparison {
			if (unpaired !== undefined)
				return {
					state: "unverified",
					detail: `Capture sequence, time or profile differs at record #${unpaired}.`,
				};
			if (count !== live.frames.length)
				return {
					state: "unverified",
					detail: `Read ${count} of ${live.frames.length} committed frames.`,
				};
			if (differences)
				return {
					state: "different",
					detail: `${differences} of ${count} frames differ. ${firstDifference} First failure: live ${firstLiveFailure ?? "none"}; replay ${firstReplayFailure ?? "none"}.`,
				};
			if (incomplete)
				return {
					state: "unverified",
					detail: `Verdicts match, but ${incomplete} of ${count} frames have incomplete evidence.`,
				};
			return {
				state: "agree",
				detail: `${count} frames match. First failure: ${firstLiveFailure ?? "none"}.`,
			};
		},
	};
}
