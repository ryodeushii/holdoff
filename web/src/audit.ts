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
	visit: (frame: Frame) => boolean,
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
export function auditFrame(frame: Frame, spec: AuditSpec) {
	const {
		channel,
		reference,
		startUs,
		endUs,
		mask,
		lower,
		upper,
		metric: [key],
	} = spec;
	const index = frame.channels.indexOf(channel);
	if (index < 0)
		return { state: "incomplete", reason: "Input absent" } as const;
	// A gate includes A but not B, even when a replay uses another sample interval.
	const boundary = (us: number) => {
		const tick = us / frame.us;
		return Math.ceil(tick - Number.EPSILON * Math.max(1, tick));
	};
	const values = frame.values[index];
	const start = boundary(startUs),
		end = Math.min(values.length, boundary(endUs));
	if (start >= end)
		return { state: "incomplete", reason: "Gate outside record" } as const;
	const contact = mask ? testMask(frame, start, end, channel, mask) : undefined;
	if (contact?.state === "fail")
		return {
			state: "fail",
			reason: `Mask contact near ${contact.hit * frame.us} µs`,
		} as const;
	const incomplete = {
		state: "incomplete",
		reason: "Mask not fully covered",
	} as const;
	if (lower === undefined && upper === undefined)
		return contact?.state === "pass"
			? ({ state: "pass", reason: "No contact" } as const)
			: incomplete;
	if (end < boundary(endUs))
		return { state: "incomplete", reason: "Partial gate" } as const;
	const paired = key === "delay" || key === "phase";
	const other =
		paired && reference
			? frame.values[frame.channels.indexOf(reference)]
			: undefined;
	if (paired && !other)
		return { state: "incomplete", reason: "Reference absent" } as const;
	for (let i = start; i < end; i++)
		if (!Number.isFinite(values[i]) || (other && !Number.isFinite(other[i])))
			return { state: "incomplete", reason: "Gap in gate" } as const;
	const reading = measureLab(
		frame,
		start,
		end,
		channel,
		paired ? reference : undefined,
	)[key];
	if (!reading)
		return { state: "incomplete", reason: "Unresolved estimate" } as const;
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
		visit(frame: Frame) {
			if (total >= auditLimit)
				throw Error(
					`Report exceeds ${auditLimit.toLocaleString("en-US")} frames. No partial verdict issued.`,
				);
			const result = auditFrame(frame, spec);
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
