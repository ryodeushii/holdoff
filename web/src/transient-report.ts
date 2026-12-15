import { csvField, quantile } from "./lab-data.ts";
import type { Frame } from "./record.ts";
import {
	duration,
	type Transient,
	type TransientSpec,
	transitionLabel,
	transitions,
	verdict,
} from "./transient.ts";

export type Observation = {
	index: number;
	name: string;
	utc?: string;
	us: number;
	event: Transient;
	label: string;
	status: string;
	elapsed?: number;
};
export const observationLimit = 32768;
export function characterization(spec: TransientSpec) {
	const rows: Observation[] = [];
	let frames = 0;
	function add(frame: Frame) {
		const index = frames++;
		if (
			!frame.channels.includes(spec.channel) ||
			(spec.kind === "settling" && !frame.channels.includes(spec.source))
		)
			throw Error(`Missing input in ${frame.name}. No partial report.`);
		const time = frame.acquisition?.usbCompletedMs;
		const utc = time === undefined ? undefined : new Date(time).toISOString();
		const events = transitions(frame, spec, observationLimit - rows.length + 1);
		if (rows.length + events.length > observationLimit)
			throw Error(
				`More than ${observationLimit} transitions. Analyze a shorter recording.`,
			);
		for (const event of events) {
			const status = verdict(event, spec, frame.us);
			rows.push({
				index,
				name: frame.name,
				utc,
				us: frame.us,
				event,
				label: transitionLabel(spec, event.rising),
				status,
				elapsed:
					status === "Incomplete" || status === "Excluded"
						? undefined
						: duration(event, frame.us),
			});
		}
		return true;
	}
	return {
		add,
		rows,
		spec,
		get frames() {
			return frames;
		},
	};
}
export function summarize(rows: Observation[]) {
	const groups = new Map<
		string,
		{
			values: number[];
			failed: number;
			incomplete: number;
			excluded: number;
			maxReversals: number;
		}
	>();
	for (const { label, status, event, elapsed } of rows) {
		let group = groups.get(label);
		if (!group) {
			group = {
				values: [],
				failed: 0,
				incomplete: 0,
				excluded: 0,
				maxReversals: 0,
			};
			groups.set(label, group);
		}
		group.excluded += event.excluded ?? 0;
		if (status === "Incomplete") group.incomplete++;
		if (elapsed === undefined) continue;
		group.values.push(elapsed);
		if (status !== "Pass") group.failed++;
		group.maxReversals = Math.max(group.maxReversals, event.reversals ?? 0);
	}
	return Array.from(groups, ([label, { values, ...stats }]) => {
		values.sort((a, b) => a - b);
		return {
			label,
			...stats,
			count: values.length,
			median: values.length ? quantile(values, 0.5) : undefined,
			p95: values.length ? quantile(values, 0.95) : undefined,
			worst: values.at(-1),
		};
	});
}
export function transientCsv({
	spec,
	rows,
}: ReturnType<typeof characterization>) {
	const settings = JSON.stringify(spec);
	const lines = [
		"frame,record,usb_utc,sample_us,direction,action,status,reason,start_sample,end_exclusive,settled_sample,confirmed_sample,elapsed_us,reversals,longest_break_us,shortest_pulse_us,filtered_pulses,target_v,band_v,overshoot_v,undershoot_v,ring_count,late_excursions,noise_start,noise_end_exclusive,ac_rms_v,noise_pp_v,settings",
	];
	for (const {
		index,
		name,
		utc,
		us,
		label,
		status,
		elapsed,
		event: t,
	} of rows) {
		lines.push(
			[
				index + 1,
				name,
				utc,
				us,
				t.rising ? "rising" : "falling",
				label,
				status,
				t.reason,
				t.start,
				t.end,
				t.settled,
				t.confirmed,
				elapsed,
				t.reversals,
				t.longestUs,
				t.shortestUs,
				t.excluded,
				t.target,
				t.band,
				t.overshoot,
				t.undershoot,
				t.ringCount,
				t.late,
				t.noiseStart,
				t.noiseEnd,
				t.rms,
				t.pkpk,
				settings,
			]
				.map(csvField)
				.join(","),
		);
	}
	return `${lines.join("\r\n")}\r\n`;
}
