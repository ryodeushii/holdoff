import { type AuditSpec, auditFrame, auditGate, auditLimit } from "./audit.ts";
import {
	type AlignComparison,
	type ComparisonSettings,
	prepareComparison,
	validEnvelope,
} from "./compare-data.ts";
import { captureContext, csvField, metrics } from "./lab-data.ts";
import type { Frame } from "./record.ts";
import { maxSamples, type Settings, validate } from "./settings.ts";
import { quantity } from "./units.ts";

export type MeasurementLimit = Pick<
	AuditSpec,
	"channel" | "reference" | "metric" | "lower" | "upper"
>;

export type Inspection = {
	spec: AuditSpec;
	extraLimits?: MeasurementLimit[];
	comparison?: ComparisonSettings & { frame: Frame };
	settings?: Settings;
};

const format = "open-hantek/inspection-1";
export const maxInspectionBytes = 2 * 1024 * 1024;
export const maxExtraLimits = 16;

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
const limitFields = ["channel", "reference", "metric", "lower", "upper"];
const specFields = [...limitFields, "startUs", "endUs", "mask"];
const comparisonFields = [
	"input",
	"reference",
	"alignment",
	"shiftUs",
	"tolerance",
	"envelope",
	"frame",
];

function validLimit({
	channel,
	reference,
	lower,
	upper,
	metric,
}: MeasurementLimit) {
	return (
		input(channel) &&
		(reference === undefined || input(reference)) &&
		(lower === undefined || Number.isFinite(lower)) &&
		(upper === undefined || Number.isFinite(upper)) &&
		(lower === undefined || upper === undefined || lower <= upper) &&
		Array.isArray(metric) &&
		metric.length === 3 &&
		metrics.some((known) => known.every((part, i) => part === metric[i]))
	);
}

function checkLimitReference({
	channel,
	reference,
	metric: [key],
	lower,
	upper,
}: MeasurementLimit) {
	if (
		(lower !== undefined || upper !== undefined) &&
		(key === "phase" || key === "delay") &&
		(reference === undefined || reference === channel)
	)
		throw Error("Choose a different reference channel for the metric limits.");
}

function checkDefinition({
	spec,
	extraLimits,
	comparison,
	settings,
}: Inspection) {
	if (
		!fields(spec, specFields) ||
		!validLimit(spec) ||
		!Number.isFinite(spec.startUs) ||
		!Number.isFinite(spec.endUs) ||
		spec.startUs < 0 ||
		spec.endUs <= spec.startUs
	)
		throw Error("Invalid inspection gate, metric or limits.");
	checkLimitReference(spec);
	if (extraLimits !== undefined) {
		if (!Array.isArray(extraLimits) || extraLimits.length > maxExtraLimits)
			throw Error(`Use up to ${maxExtraLimits} extra measurement limits.`);
		for (const limit of extraLimits) {
			if (
				!fields(limit, limitFields) ||
				!validLimit(limit) ||
				(limit.lower === undefined && limit.upper === undefined)
			)
				throw Error(
					"Each extra measurement limit needs a valid metric and at least one bound.",
				);
			checkLimitReference(limit);
		}
	}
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
	if (comparison?.envelope !== undefined) {
		const { channels, values, us } = comparison.frame;
		const reference = values?.[channels.indexOf(comparison.reference)];
		if (
			!validEnvelope(
				comparison.envelope,
				reference ? (reference.length - 1) * us : NaN,
			)
		)
			throw Error("Invalid inspection reference envelope.");
	}
	if (
		lower === undefined &&
		upper === undefined &&
		!mask &&
		!comparison &&
		!extraLimits?.length
	)
		throw Error("Choose at least one inspection check.");
	if (settings !== undefined) checkSettings(settings);
}

function checkSettings(settings: Settings) {
	const edge = ["source", "falling", "level"];
	if (
		!fields(settings, [
			...edge,
			"channels",
			"calibration",
			"legacyScale",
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
	const { spec, extraLimits, comparison, settings } = test;
	let saved:
		| (ComparisonSettings & { frame: ReferenceHeader & { values: number[][] } })
		| undefined;
	if (comparison) {
		const { input, reference, alignment, shiftUs, tolerance, envelope, frame } =
			comparison;
		const { name, us, triggered, trigger, channels, ranges, values } = frame;
		checkReference(frame, values);
		saved = {
			input,
			reference,
			alignment,
			shiftUs,
			tolerance,
			envelope,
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
	const text = JSON.stringify({
		format,
		spec,
		extraLimits,
		comparison: saved,
		settings,
	});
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
		!fields(data, [
			"format",
			"spec",
			"extraLimits",
			"comparison",
			"settings",
		]) ||
		data.format !== format
	)
		throw Error("Choose an Open Hantek inspection file.");
	const { spec, extraLimits, settings, comparison } = data;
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
	const result = { spec, extraLimits, settings, comparison: restored };
	checkDefinition(result);
	return result;
}

export type Verdict = {
	state: "pass" | "fail" | "incomplete";
	reason: string;
	sample?: number;
};
type Evidence = { field: string; value: number; unit: string; count?: number };
type Check = Verdict & { evidence?: Evidence; maskContact?: true };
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
			maskContact: true,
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
	const field = options.envelope ? "Signed reference delta" : "Reference delta";
	const band = options.envelope ? "envelope" : "tolerance";
	let count = 0;
	let peak = 0;
	const end = Math.min(gate.end, before ?? gate.end);
	for (let i = gate.start; i < end; i++) {
		const delta = gate.values[i] - aligned.valueAt(i);
		if (!Number.isFinite(delta)) continue;
		const value = options.envelope ? delta : Math.abs(delta);
		if (delta < -aligned.belowAt(i) || delta > aligned.aboveAt(i))
			return {
				state: "fail",
				reason: `Outside reference ${band}`,
				sample: i,
				evidence: { field, value, unit: "V" },
			};
		count++;
		if (Math.abs(value) > Math.abs(peak)) peak = value;
	}
	if (gate.partial || count < gate.end - gate.start)
		return {
			state: "incomplete",
			reason: "Reference comparison not fully covered",
		};
	return {
		state: "pass",
		reason: `Within reference ${band}`,
		evidence: { field, value: peak, unit: "V", count },
	};
}

function limitName({
	channel,
	reference,
	metric: [key, title],
}: MeasurementLimit) {
	const paired = key === "phase" || key === "delay";
	return `CH${channel} ${title}${paired ? ` vs CH${reference}` : ""}`;
}

/** Evaluate each raw frame in recording order. An observed violation outranks missing coverage. */
export function inspectionLog(test: Inspection) {
	checkDefinition(test);
	const { spec, extraLimits, comparison, settings } = test;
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
	const align = comparison && prepareComparison(comparison.frame, comparison);
	const limits = (extraLimits ?? []).map((limit) => ({
		spec: { ...limit, startUs, endUs },
		field: limitName(limit),
	}));
	function evaluate(frame: Frame): Check {
		let result = audit ? auditCheck(frame, spec) : undefined;
		if (comparison && align) {
			// A comparison failure only supersedes a mask hit at a later sample.
			const compared = comparisonCheck(
				frame,
				spec,
				comparison,
				align,
				result?.sample,
			);
			if (compared.state === "fail") return compared;
			if (
				!result ||
				(result.state === "pass" && compared.state === "incomplete")
			)
				result = compared;
		}
		let field: string | undefined;
		let i = 0;
		if (!result) {
			// A test without primary checks must have an extra limit.
			result = auditCheck(frame, limits[0].spec);
			field = limits[0].field;
			i = 1;
		}
		for (; result.state !== "fail" && i < limits.length; i++) {
			const limit = limits[i];
			const measured = auditCheck(frame, limit.spec);
			if (
				measured.state === "fail" ||
				(result.state === "pass" && measured.state === "incomplete")
			) {
				result = measured;
				field = limit.field;
			}
		}
		return field === undefined
			? result
			: {
					...result,
					reason: `${field}: ${result.reason}`,
					evidence: result.evidence && { ...result.evidence, field },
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
	for (const { spec, field } of limits) {
		const [, , unit] = spec.metric;
		if (spec.lower !== undefined)
			rows.push(["minimum", field, spec.lower, unit]);
		if (spec.upper !== undefined)
			rows.push(["maximum", field, spec.upper, unit]);
	}
	if (comparison) {
		rows.push(
			["context", "Compare input", `CH${comparison.input}`],
			["context", "Compare reference", `CH${comparison.reference}`],
			["context", "Compare alignment", comparison.alignment],
			["context", "Compare shift", comparison.shiftUs, "µs"],
		);
		if (comparison.envelope) {
			for (const { us, below, above } of comparison.envelope)
				rows.push(
					["envelope", `Below at ${us} µs`, below, "V"],
					["envelope", `Above at ${us} µs`, above, "V"],
				);
		} else rows.push(["maximum", "Reference delta", comparison.tolerance, "V"]);
	}
	const counts = { pass: 0, fail: 0, incomplete: 0 };
	let count = 0;
	let firstFailure: number | undefined;
	let firstReason: string | undefined;
	let firstDisplayReason: string | undefined;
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
		get firstDisplayReason() {
			return firstDisplayReason;
		},
		get firstFailure() {
			return firstFailure;
		},
		visit(frame: Frame): Verdict {
			if (count >= auditLimit)
				throw Error(
					`Inspection exceeds ${auditLimit.toLocaleString("en-US")} frames.`,
				);
			const { state, reason, sample, evidence, maskContact } = evaluate(frame);
			if (state === "fail" && firstFailure === undefined) {
				firstFailure = count;
				firstReason =
					sample === undefined ? reason : `${reason} (sample ${sample})`;
				firstDisplayReason =
					maskContact && sample !== undefined
						? `Mask contact near ${quantity(sample * frame.us, "µs", { resolution: frame.us })} (sample ${sample})`
						: firstReason;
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
