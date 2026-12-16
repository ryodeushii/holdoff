import {
	captureContext,
	type Mask,
	measureLab,
	measurementCsv,
	type metrics,
	testMask,
} from "./lab-data.ts";
import type { Frame } from "./record.ts";

export type VisitHistory = (
	visit: (frame: Frame, index: number, skipped: number) => boolean,
	progress: (count: number) => void,
) => Promise<boolean>;
export type AuditSpec = {
	channel: number;
	reference?: number;
	startUs: number;
	endUs: number;
	metric: (typeof metrics)[number];
	lower?: number;
	upper?: number;
	mask?: Mask;
};
export const auditLimit = 32768;

export function auditGate(
	frame: Frame,
	{ channel, startUs, endUs }: Pick<AuditSpec, "channel" | "startUs" | "endUs">,
) {
	const index = frame.channels.indexOf(channel);
	if (index < 0) return "Input absent";
	// A gate includes A but not B, even when a replay uses another sample interval.
	const boundary = (us: number) => {
		const tick = us / frame.us;
		return Math.ceil(tick - Number.EPSILON * Math.max(1, tick));
	};
	const values = frame.values[index];
	const start = boundary(startUs);
	const requestedEnd = boundary(endUs);
	const end = Math.min(values.length, requestedEnd);
	if (start >= end) return "Gate outside record";
	return { values, start, end, partial: end < requestedEnd };
}

export type AuditEstimate = string | { value: number; count: number };

export function auditEstimate(
	frame: Frame,
	spec: AuditSpec,
	gate = auditGate(frame, spec),
): AuditEstimate {
	if (typeof gate === "string") return gate;
	const { start, end, partial, values } = gate;
	const {
		channel,
		reference,
		metric: [key],
	} = spec;
	if (partial) return "Partial gate";
	const paired = key === "delay" || key === "phase";
	const other =
		paired && reference
			? frame.values[frame.channels.indexOf(reference)]
			: undefined;
	if (paired && !other) return "Reference absent";
	for (let i = start; i < end; i++)
		if (!Number.isFinite(values[i]) || (other && !Number.isFinite(other[i])))
			return "Gap in gate";
	const reading = measureLab(
		frame,
		start,
		end,
		channel,
		paired ? reference : undefined,
	)[key];
	return reading && Number.isFinite(reading.value)
		? reading
		: "Unresolved estimate";
}

export function auditFrame(
	frame: Frame,
	spec: AuditSpec,
	estimate?: AuditEstimate,
) {
	const { channel, mask, lower, upper } = spec;
	const gate =
		mask || estimate === undefined ? auditGate(frame, spec) : undefined;
	if (typeof gate === "string")
		return { state: "incomplete", reason: gate } as const;
	const contact =
		mask && gate
			? testMask(frame, gate.start, gate.end, channel, mask)
			: undefined;
	if (contact?.state === "fail")
		return {
			state: "fail",
			reason: `Mask contact near ${contact.hit * frame.us} µs`,
			sample: contact.hit,
		} as const;
	const incomplete = {
		state: "incomplete",
		reason: "Mask not fully covered",
	} as const;
	if (lower === undefined && upper === undefined)
		return contact?.state === "pass"
			? ({ state: "pass", reason: "No contact" } as const)
			: incomplete;
	const reading = estimate ?? auditEstimate(frame, spec, gate);
	if (typeof reading === "string")
		return { state: "incomplete", reason: reading } as const;
	const fail =
		(lower !== undefined && reading.value < lower) ||
		(upper !== undefined && reading.value > upper);
	if (!fail && contact?.state === "incomplete") return incomplete;
	return {
		state: fail ? "fail" : "pass",
		reason: fail ? "Outside limits" : "Within limits",
		reading,
	} as const;
}

export function auditReport(spec: AuditSpec) {
	const {
		channel,
		reference,
		startUs,
		endUs,
		mask,
		lower,
		upper,
		metric: [, title, unit],
	} = spec;
	const rows: (string | number | undefined)[][] = [
		["context", "Input", `CH${channel}`],
		["context", "Reference", reference ? `CH${reference}` : "None"],
		["context", "Gate A", startUs, "µs"],
		["context", "Gate B exclusive", endUs, "µs"],
		[
			"context",
			"Coverage",
			"Retained records only; intervals between captures unknown",
		],
	];
	if (mask)
		for (const [field, value] of Object.entries(mask))
			rows.push(["forbidden", field, value]);
	if (lower !== undefined) rows.push(["minimum", title, lower, unit]);
	if (upper !== undefined) rows.push(["maximum", title, upper, unit]);
	const counts = { pass: 0, fail: 0, incomplete: 0 };
	let total = 0;
	function summary() {
		const verdict = counts.fail
			? "FAIL"
			: counts.incomplete || !total
				? "INCOMPLETE"
				: "PASS";
		return `${verdict} · ${total} checked · ${counts.pass} passed · ${counts.fail} failed · ${counts.incomplete} incomplete`;
	}
	return {
		summary,
		visit(frame: Frame, estimate?: AuditEstimate) {
			if (total >= auditLimit)
				throw Error(
					`Report exceeds ${auditLimit.toLocaleString("en-US")} frames. No partial verdict issued.`,
				);
			const result = auditFrame(frame, spec, estimate);
			counts[result.state]++;
			total++;
			const reading = "reading" in result ? result.reading : undefined;
			const { time } = captureContext(frame);
			rows.push([
				result.state,
				reading ? title : "Coverage",
				reading?.value,
				reading ? unit : undefined,
				reading?.count,
				total,
				frame.name,
				time === undefined ? undefined : new Date(time).toISOString(),
				result.reason,
			]);
		},
		csv() {
			return measurementCsv([...rows, ["summary", summary()]]);
		},
	};
}
