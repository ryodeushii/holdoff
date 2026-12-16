import { archiveLimitMiB, createRecording } from "./disk.ts";
import {
	type Condition,
	describeCondition,
	type Match,
	matches,
} from "./events.ts";
import { MiB, type RawRecord } from "./history.ts";
import type { Frame } from "./record.ts";
import { captureLayout, type Settings } from "./settings.ts";

export type CapturePlan = { count: number; before: number; after: number };
export type EventMarker = {
	index: number;
	start: number;
	end: number;
	detail: string;
};
export type Investigation = CapturePlan & {
	description: string;
	settings: string;
	markers: EventMarker[];
	gaps: { index: number; skipped: number }[];
};
type Evidence = Omit<EventMarker, "index">;
const maxBytes = archiveLimitMiB * MiB;
export function captureBudget(plan: CapturePlan, bytes: number) {
	const { count, before, after } = plan;
	if (
		!Number.isInteger(count) ||
		count < 1 ||
		count > 128 ||
		![before, after].every((v) => Number.isInteger(v) && v >= 0 && v <= 128)
	)
		throw Error("Choose 1–128 events and 0–128 frames on each side.");
	const frames = count * (before + 1 + after);
	if (frames > 32768 || frames * bytes > maxBytes)
		throw Error(
			`Reduce event count or context to fit ${archiveLimitMiB} MiB and 32,768 frames.`,
		);
	return frames * bytes;
}
function marker(hit: Match, us: number, c: Condition): Evidence {
	const { start, end, detail, transient } = hit;
	const measured =
		c.kind === "sequence" && !c.third
			? `A→B ${(end - start - 1) * us} µs`
			: c.kind === "pulse" || c.kind === "runt"
				? `Width ${(end - start) * us} µs`
				: end - start === 1
					? "1 sample"
					: `${end - start} samples`;
	const facts = [
		`${Number((start * us).toPrecision(8))} µs`,
		detail ?? measured,
	];
	if (transient?.reversals !== undefined)
		facts.push(
			`${transient.reversals} reversals`,
			`longest break ${transient.longestUs} µs`,
		);
	if (transient?.target !== undefined)
		facts.push(`target ${transient.target} V`);
	if (transient?.rms !== undefined) facts.push(`AC RMS ${transient.rms} V`);
	return { start, end, detail: facts.join(" · ") };
}

// Only unmatched frames outside an active post-window need buffering. A saved
// frame already provides context for any later overlapping match.
export class EventWindow {
	private readonly prior: RawRecord[] = [];
	private remainingAfter = 0;
	observed = 0;
	matchingFrames = 0;
	readonly plan: CapturePlan;
	constructor(plan: CapturePlan) {
		this.plan = plan;
	}
	get remaining() {
		return this.plan.count - this.observed;
	}
	get done() {
		return this.remaining === 0 && this.remainingAfter === 0;
	}
	get progress() {
		return `${this.observed}/${this.plan.count} events · ${this.matchingFrames} matching ${this.matchingFrames === 1 ? "frame" : "frames"}${!this.remaining && this.remainingAfter ? ` · ${this.remainingAfter} context frames left` : ""}`;
	}
	async push(
		record: RawRecord,
		events: Evidence[],
		save: (item: RawRecord, events?: Evidence[]) => Promise<void>,
	) {
		if (events.length) {
			for (const item of this.prior) await save(item);
			this.prior.length = 0;
			await save(record, events);
			this.observed += events.length;
			this.matchingFrames++;
			this.remainingAfter = this.plan.after;
		} else if (this.remainingAfter) {
			await save(record);
			this.remainingAfter--;
		} else if (this.plan.before) {
			if (this.prior.length === this.plan.before) this.prior.shift();
			this.prior.push(record);
		}
	}
}

export function captureEvents(
	settings: Settings,
	condition: Condition,
	plan: CapturePlan,
) {
	captureBudget(plan, captureLayout(settings).bytes);
	const window = new EventWindow(plan);
	let writer: Awaited<ReturnType<typeof createRecording>> | undefined;
	async function save(record: RawRecord, events?: Evidence[]) {
		writer ??= await createRecording(settings, maxBytes, {
			...plan,
			description: describeCondition(condition),
			settings: JSON.stringify(condition),
			markers: [],
			gaps: [],
		});
		await writer.append(record, undefined, events);
	}
	return {
		async observe(record: RawRecord, frame: Frame) {
			const events = window.remaining
				? matches(frame, condition, window.remaining).map((hit) =>
						marker(hit, frame.us, condition),
					)
				: [];
			await window.push(record, events, save);
		},
		get done() {
			return window.done;
		},
		get progress() {
			return window.progress;
		},
		async finish() {
			if (window.done) await writer?.finish();
			return writer?.info();
		},
	};
}
