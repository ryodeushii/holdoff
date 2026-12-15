import { bounce } from "./bounce.ts";
import { quantile } from "./lab-data.ts";
import type { SwitchTrace, Thresholds, Trial } from "./switch-types.ts";
import { intervals } from "./transient-samples.ts";

export type ContactRow = {
	trace: SwitchTrace;
	reason: string;
	trial?: Trial;
	pressAnalog?: number;
	releaseAnalog?: number;
};

// A plateau must occupy multiple consecutive samples. Use medians of quiet
// blocks so one spike cannot set either rail or dictate a threshold.
export function rails(trace: SwitchTrace) {
	const { values } = trace;
	const block = Math.max(4, Math.floor(values.length / 128));
	const quiet: number[] = [];
	for (let start = 0; start + block <= values.length; start += block) {
		let low = Infinity,
			high = -Infinity,
			sum = 0;
		for (let i = start; i < start + block; i++) {
			const value = values[i];
			low = Math.min(low, value);
			high = Math.max(high, value);
			sum += value;
		}
		if (high - low <= 0.15) quiet.push(sum / block);
	}
	if (quiet.length < 4) return;
	quiet.sort((a, b) => a - b);
	const low = quantile(quiet, 0.05),
		high = quantile(quiet, 0.95);
	if (high - low < 0.3) return;
	return { low, high };
}
export function suggestRails(traces: SwitchTrace[]) {
	const detected = traces
		.filter((t) => !t.clipped && t.review !== "excluded")
		.map(rails)
		.filter((t) => t !== undefined);
	if (!detected.length) return;
	const median = (key: "low" | "high") =>
		quantile(
			detected.map((r) => r[key]).sort((a, b) => a - b),
			0.5,
		);
	const low = median("low"),
		high = median("high");
	return { low, high, count: detected.length };
}
function analog(
	trace: SwitchTrace,
	start: number,
	end: number,
	target: number,
	hold: number,
	band: number,
) {
	let entered = start;
	for (let i = start; i < end; i++) {
		if (Math.abs(trace.values[i] - target) > band) entered = i + 1;
		else if (i - entered >= hold) return (entered - start) * trace.us;
	}
}
function confirmed(
	event: import("./transient.ts").Transient | undefined,
): event is Trial["press"] {
	return event?.settled !== undefined && event.confirmed !== undefined;
}
export function contactEdges(
	values: Float64Array,
	t: Pick<Thresholds, "activeLow" | "low" | "high">,
) {
	const edges: number[] = [];
	let high = t.activeLow;
	for (let i = 0; i < values.length; i++) {
		if (high ? values[i] <= t.low : values[i] >= t.high) {
			if (edges.length >= 32768) return;
			edges.push(i);
			high = !high;
		}
	}
	return edges;
}
export function characterize(
	trace: SwitchTrace,
	t: Thresholds,
	band: number,
): ContactRow {
	const { values, us } = trace;
	const reject = (reason: string) => ({ trace, reason });
	if (!values.every(Number.isFinite)) return reject("Sample gap");
	const idle = (v: number) => (t.activeLow ? v >= t.high : v <= t.low);
	if (!idle(values[0])) return reject("No released baseline");
	const events = bounce(
		{ channels: [1], values: [values], us },
		{
			...t,
			channel: 1,
			direction: "both",
			kind: "bounce",
			glitchUs: 0,
			maxUs: 0,
			maxReversals: 0,
			maxBreakUs: 0,
			faultsOnly: false,
		},
		3,
	);
	if (events.length > 2) return reject("Multiple taps or late transitions");
	const [press, release] = events;
	if (!confirmed(press) || press.rising === t.activeLow)
		return reject("No confirmed press");
	if (!confirmed(release)) return reject("No confirmed release");
	const edges = contactEdges(values, t);
	if (!edges) return reject("Over 32,768 contact edges");
	const levels = rails(trace),
		hold = intervals(t.holdUs, us);
	const trial = { trace, edges, press, release };
	if (!levels || band * 2 >= levels.high - levels.low)
		return { trace, trial, reason: "Analog rails ambiguous" };
	const pressed = t.activeLow ? levels.low : levels.high;
	const released = t.activeLow ? levels.high : levels.low;
	return {
		trace,
		trial,
		reason: "",
		pressAnalog: analog(trace, press.start, release.start, pressed, hold, band),
		releaseAnalog: analog(
			trace,
			release.start,
			values.length,
			released,
			hold,
			band,
		),
	};
}
export function distribution(values: number[]) {
	if (!values.length) return;
	values.sort((a, b) => a - b);
	return {
		count: values.length,
		median: quantile(values, 0.5),
		p95: quantile(values, 0.95),
		worst: values[values.length - 1],
	};
}
export function contactStats(rows: ContactRow[], key: "press" | "release") {
	const elapsed: number[] = [],
		analogUs: number[] = [];
	let reversals = 0,
		broken = 0,
		clean = 0;
	for (const row of rows) {
		if (!row.trial || row.trace.review === "excluded") continue;
		const event = row.trial[key];
		const value = (event.settled - event.start) * row.trace.us;
		elapsed.push(value);
		if (value === 0) clean++;
		reversals = Math.max(reversals, event.reversals ?? 0);
		broken = Math.max(broken, event.longestUs ?? 0);
		const settling = key === "press" ? row.pressAnalog : row.releaseAnalog;
		if (settling !== undefined) analogUs.push(settling);
	}
	return {
		digital: distribution(elapsed),
		analog: distribution(analogUs),
		reversals,
		broken,
		clean,
	};
}
