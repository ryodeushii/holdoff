import { type AuditSpec, auditFrame, auditGate, auditLimit } from "./audit.ts";
import {
	type AlignComparison,
	type ComparisonSettings,
	prepareComparison,
} from "./compare-data.ts";
import { captureContext, csvField, metrics } from "./lab-data.ts";
import type { Frame } from "./record.ts";
import { maxSamples, type Settings, validate } from "./settings.ts";

export type Inspection = {
	spec: AuditSpec;
	comparison?: ComparisonSettings & { frame: Frame };
	settings?: Settings;
};

const format = "open-hantek/inspection-1";
export const maxInspectionBytes = 2 * 1024 * 1024;

function fields(value: unknown, allowed: readonly string[]) {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).every((key) => allowed.includes(key))
	);
}

const input = (ch: number) => Number.isInteger(ch) && ch >= 1 && ch <= 4;
const bounded = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e9;
const specFields = [
	"channel",
	"reference",
	"startUs",
	"endUs",
	"metric",
	"lower",
	"upper",
	"mask",
];
const comparisonFields = [
	"input",
	"reference",
	"alignment",
	"shiftUs",
	"tolerance",
	"frame",
];

function checkDefinition({ spec, comparison, settings }: Inspection) {
	if (
		!fields(spec, specFields) ||
		!input(spec.channel) ||
		(spec.reference !== undefined && !input(spec.reference)) ||
		!Number.isFinite(spec.startUs) ||
		!Number.isFinite(spec.endUs) ||
		spec.startUs < 0 ||
		spec.endUs <= spec.startUs ||
		(spec.lower !== undefined && !Number.isFinite(spec.lower)) ||
		(spec.upper !== undefined && !Number.isFinite(spec.upper)) ||
		(spec.lower !== undefined &&
			spec.upper !== undefined &&
			spec.lower > spec.upper) ||
		!Array.isArray(spec.metric) ||
		spec.metric.length !== 3 ||
		!metrics.some((metric) =>
			metric.every((part, i) => part === spec.metric[i]),
		)
	)
		throw Error("Invalid inspection gate, metric or limits.");
	const { mask, lower, upper } = spec;
	if (
		mask !== undefined &&
		(!fields(mask, ["startUs", "endUs", "minV", "maxV"]) ||
			![mask.startUs, mask.endUs, mask.minV, mask.maxV].every(
				Number.isFinite,
			) ||
			mask.startUs < 0 ||
			mask.endUs <= mask.startUs ||
			mask.minV >= mask.maxV)
	)
		throw Error("Invalid inspection mask.");
	if (
		comparison !== undefined &&
		(!comparison ||
			!input(comparison.input) ||
			!input(comparison.reference) ||
			!["start", "trigger", "rise", "fall"].includes(comparison.alignment) ||
			!Number.isFinite(comparison.shiftUs) ||
			!Number.isFinite(comparison.tolerance) ||
			comparison.tolerance < 0 ||
			!Array.isArray(comparison.frame?.channels) ||
			!comparison.frame.channels.includes(comparison.reference))
	)
		throw Error("Invalid inspection comparison or reference channel.");
	if (lower === undefined && upper === undefined && !mask && !comparison)
		throw Error("Choose at least one inspection check.");
	if (
		(lower !== undefined || upper !== undefined) &&
		["phase", "delay"].includes(spec.metric[0]) &&
		(spec.reference === undefined || spec.reference === spec.channel)
	)
		throw Error("Choose a different reference channel for the metric limits.");
	if (settings !== undefined) checkSettings(settings);
}

function checkSettings(settings: Settings) {
	const edge = ["source", "falling", "level"];
	if (
		!fields(settings, [
			...edge,
			"channels",
			"pretrigger",
			"mode",
			"timeUs",
			"samples",
			"auto",
			"roll",
			"alternate",
		]) ||
		!Array.isArray(settings.channels) ||
		!settings.channels.every((ch) =>
			fields(ch, ["enabled", "volts", "ac", "probe", "position", "bandwidth"]),
		) ||
		(settings.pretrigger !== undefined &&
			!Number.isInteger(settings.pretrigger)) ||
		(settings.roll !== undefined && typeof settings.roll !== "boolean") ||
		(settings.alternate !== undefined && !fields(settings.alternate, edge)) ||
		(settings.mode !== undefined &&
			(!fields(
				settings.mode,
				settings.mode?.kind === "pulse"
					? ["kind", "relation", "widthNs"]
					: ["kind", "standard", "sync", "line"],
			) ||
				(settings.mode.kind === "video" &&
					(!Number.isSafeInteger(settings.mode.line) ||
						settings.mode.line < 1))))
	)
		throw Error("Invalid inspection acquisition settings.");
	validate(settings);
}

type ReferenceHeader = Pick<
	Frame,
	"name" | "us" | "triggered" | "trigger" | "channels" | "ranges"
>;

function checkReference(frame: ReferenceHeader, values: readonly unknown[]) {
	const invalid = Error("Invalid or oversized inspection reference frame.");
	const { channels, ranges, us, triggered, trigger, name } = frame;
	if (
		typeof name !== "string" ||
		name.length > 512 ||
		!Array.isArray(channels) ||
		channels.length < 1 ||
		channels.length > 4 ||
		!channels.every(
			(ch, i) => input(ch) && (i === 0 || ch > channels[i - 1]),
		) ||
		!Array.isArray(ranges) ||
		ranges.length !== channels.length ||
		!ranges.every((range) => bounded(range) && range >= 1e-9) ||
		!bounded(us) ||
		us < 0.001 ||
		us > 1e5 ||
		(triggered !== true && triggered !== false && triggered !== null) ||
		!Array.isArray(values) ||
		values.length !== channels.length
	)
		throw invalid;
	let size: number | undefined;
	for (const row of values) {
		if (
			(!Array.isArray(row) && !(row instanceof Float64Array)) ||
			row.length < 2 ||
			row.length > maxSamples(channels.length) ||
			(size !== undefined && row.length !== size)
		)
			throw invalid;
		size = row.length;
		const gap = Array.isArray(row) ? null : NaN;
		for (const value of row)
			if (!bounded(value) && !Object.is(value, gap)) throw invalid;
	}
	if (
		trigger !== undefined &&
		(!fields(trigger, ["channel", "level", "falling", "sample"]) ||
			!channels.includes(trigger.channel) ||
			!bounded(trigger.level) ||
			typeof trigger.falling !== "boolean" ||
			!Number.isInteger(trigger.sample) ||
			trigger.sample < 0 ||
			trigger.sample >= (size ?? 0))
	)
		throw invalid;
}

function checkSize(text: string) {
	if (
		text.length > maxInspectionBytes ||
		(text.length * 3 > maxInspectionBytes &&
			new TextEncoder().encode(text).length > maxInspectionBytes)
	)
		throw Error("Inspection file exceeds the 2 MiB size limit.");
}

/** Export the test and its calibrated reference samples, without raw bytes or view state. */
export function serializeInspection(test: Inspection): string {
	checkDefinition(test);
	const { spec, comparison, settings } = test;
	let saved:
		| (ComparisonSettings & { frame: ReferenceHeader & { values: number[][] } })
		| undefined;
	if (comparison) {
		const { input, reference, alignment, shiftUs, tolerance, frame } =
			comparison;
		const { name, us, triggered, trigger, channels, ranges, values } = frame;
		checkReference(frame, values);
		saved = {
			input,
			reference,
			alignment,
			shiftUs,
			tolerance,
			frame: {
				name,
				us,
				triggered,
				trigger,
				channels,
				ranges,
				values: values.map((row) => Array.from(row)),
			},
		};
	}
	const text = JSON.stringify({ format, spec, comparison: saved, settings });
	checkSize(text);
	return text;
}

/** Import a versioned test. Acquisition settings describe its setup; they are not applied. */
export function parseInspection(text: string): Inspection {
	checkSize(text);
	type Saved = ComparisonSettings & {
		frame: ReferenceHeader & { values: (number | null)[][] };
	};
	let data: Omit<Inspection, "comparison"> & {
		format: string;
		comparison?: Saved;
	};
	try {
		data = JSON.parse(text);
	} catch {
		throw Error("Invalid inspection JSON.");
	}
	if (
		!fields(data, ["format", "spec", "comparison", "settings"]) ||
		data.format !== format
	)
		throw Error("Choose an Open Hantek inspection file.");
	const { spec, settings, comparison } = data;
	let restored: Inspection["comparison"];
	if (comparison !== undefined) {
		if (
			!fields(comparison, comparisonFields) ||
			!fields(comparison.frame, [
				"name",
				"us",
				"triggered",
				"trigger",
				"channels",
				"ranges",
				"values",
			])
		)
			throw Error("Invalid inspection comparison or reference frame.");
		const { frame } = comparison;
		checkReference(frame, frame.values);
		restored = {
			...comparison,
			frame: {
				...frame,
				values: frame.values.map((row) =>
					Float64Array.from(row, (v) => v ?? NaN),
				),
			},
		};
	}
	const result = { spec, settings, comparison: restored };
	checkDefinition(result);
	return result;
}

type Verdict = {
	state: "pass" | "fail" | "incomplete";
	reason: string;
	sample?: number;
};
type Evidence = { field: string; value: number; unit: string; count?: number };
type Check = Verdict & { evidence?: Evidence };
type Row = (number | string | undefined)[];

function auditCheck(frame: Frame, spec: AuditSpec): Check {
	const result = auditFrame(frame, spec);
	if ("reading" in result && result.reading) {
		const { value, count } = result.reading;
		const [, field, unit] = spec.metric;
		return {
			state: result.state,
			reason: result.reason,
			evidence: { value, count, field, unit },
		};
	}
	if ("sample" in result && result.sample !== undefined) {
		const { sample } = result;
		return {
			...result,
			evidence: {
				field: "Mask contact time",
				value: sample * frame.us,
				unit: "µs",
			},
		};
	}
	// The mask may be fully observed even when other parts of its gate are not.
	if (result.state === "pass") {
		const gate = auditGate(frame, spec);
		if (typeof gate === "string") return { state: "incomplete", reason: gate };
		if (gate.partial) return { state: "incomplete", reason: "Partial gate" };
		for (let i = gate.start; i < gate.end; i++)
			if (!Number.isFinite(gate.values[i]))
				return { state: "incomplete", reason: "Gap in gate" };
	}
	return result;
}

function comparisonCheck(
	frame: Frame,
	spec: AuditSpec,
	options: ComparisonSettings,
	align: AlignComparison,
	before?: number,
): Check {
	const gate = auditGate(frame, { ...spec, channel: options.input });
	if (typeof gate === "string") return { state: "incomplete", reason: gate };
	const aligned = align(frame);
	if (aligned.error !== undefined)
		return { state: "incomplete", reason: aligned.error };
	let count = 0;
	let peak = 0;
	const end = Math.min(gate.end, before ?? gate.end);
	for (let i = gate.start; i < end; i++) {
		const value = Math.abs(gate.values[i] - aligned.valueAt(i));
		if (!Number.isFinite(value)) continue;
		if (value > options.tolerance)
			return {
				state: "fail",
				reason: "Outside reference tolerance",
				sample: i,
				evidence: { field: "Reference delta", value, unit: "V" },
			};
		count++;
		peak = Math.max(peak, value);
	}
	if (gate.partial || count < gate.end - gate.start)
		return {
			state: "incomplete",
			reason: "Reference comparison not fully covered",
		};
	return {
		state: "pass",
		reason: "Within reference tolerance",
		evidence: { field: "Reference delta", value: peak, unit: "V", count },
	};
}

/** Evaluate each raw frame in recording order. An observed violation outranks missing coverage. */
export function inspectionLog(test: Inspection) {
	checkDefinition(test);
	const { spec, comparison, settings } = test;
	const {
		channel,
		reference,
		startUs,
		endUs,
		metric: [, title, unit],
		mask,
		lower,
		upper,
	} = spec;
	const audit = mask || lower !== undefined || upper !== undefined;
	let evaluate = (frame: Frame) => auditCheck(frame, spec);
	if (comparison) {
		const align = prepareComparison(comparison.frame, comparison);
		evaluate = (frame) => {
			if (!audit) return comparisonCheck(frame, spec, comparison, align);
			const measured = auditCheck(frame, spec);
			const compared = comparisonCheck(
				frame,
				spec,
				comparison,
				align,
				measured.sample,
			);
			if (compared.state === "fail") return compared;
			if (measured.state !== "pass") return measured;
			return compared.state === "incomplete" ? compared : measured;
		};
	}
	const rows: Row[] = [
		["context", "Input", `CH${channel}`],
		["context", "Gate A", startUs, "µs"],
		["context", "Gate B exclusive", endUs, "µs"],
		[
			"context",
			"Coverage",
			"Observed records only; intervals between captures unknown",
		],
	];
	if (settings)
		rows.push([
			"context",
			"Saved acquisition settings",
			JSON.stringify(settings),
		]);
	if (reference !== undefined)
		rows.push(["context", "Metric reference", `CH${reference}`]);
	if (mask)
		for (const [field, value] of Object.entries(mask))
			rows.push(["forbidden", field, value]);
	if (lower !== undefined) rows.push(["minimum", title, lower, unit]);
	if (upper !== undefined) rows.push(["maximum", title, upper, unit]);
	if (comparison) {
		rows.push(
			["context", "Compare input", `CH${comparison.input}`],
			["context", "Compare reference", `CH${comparison.reference}`],
			["context", "Compare alignment", comparison.alignment],
			["context", "Compare shift", comparison.shiftUs, "µs"],
			["maximum", "Reference delta", comparison.tolerance, "V"],
		);
	}
	const counts = { pass: 0, fail: 0, incomplete: 0 };
	let count = 0;
	let firstFailure: number | undefined;
	let firstReason: string | undefined;
	function summary() {
		const verdict = counts.fail
			? "FAIL"
			: counts.incomplete || !count
				? "INCOMPLETE"
				: "PASS";
		return `${verdict} · ${count} checked · ${counts.pass} passed · ${counts.fail} failed · ${counts.incomplete} incomplete`;
	}
	return {
		get count() {
			return count;
		},
		get firstReason() {
			return firstReason;
		},
		get firstFailure() {
			return firstFailure;
		},
		visit(frame: Frame): Verdict {
			if (count >= auditLimit)
				throw Error(
					`Inspection exceeds ${auditLimit.toLocaleString("en-US")} frames.`,
				);
			const { state, reason, sample, evidence } = evaluate(frame);
			if (state === "fail" && firstFailure === undefined) {
				firstFailure = count;
				firstReason =
					sample === undefined ? reason : `${reason} (sample ${sample})`;
			}
			counts[state]++;
			const time =
				frame.acquisition?.usbCompletedMs ?? captureContext(frame).time;
			rows.push([
				state,
				evidence?.field ?? "Coverage",
				evidence?.value,
				evidence?.unit,
				evidence?.count,
				++count,
				frame.acquisition?.sequence,
				time === undefined ? undefined : new Date(time).toISOString(),
				sample,
				reason,
			]);
			return sample === undefined
				? { state, reason }
				: { state, reason, sample };
		},
		summary,
		csv() {
			const line = (row: Row) =>
				Array.from({ length: 10 }, (_, i) => csvField(row[i])).join(",");
			const first = firstFailure === undefined ? "None" : firstFailure + 1;
			return `section,field,value,unit,event_count,observed_frame,sequence,capture_utc,sample,evidence\r\n${rows.map(line).join("\r\n")}\r\n${line(["summary", "First violation (observed frame)", first])}\r\n${line(["summary", summary()])}\r\n`;
		},
	};
}
