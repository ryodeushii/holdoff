import type { Frame } from "./record.ts";
import type { Settings } from "./settings.ts";
import { describeMode } from "./trigger.ts";

// A pending arm has no samples. Never infer the present signal from a replay,
// a different probe setup or the invalid leading slots in an Auto capture.
function priorRange(s: Settings, frame?: Frame) {
	const prior = frame?.acquisition?.settings.channels[s.source];
	const input = s.channels[s.source];
	if (
		!frame ||
		!prior?.enabled ||
		input.probe !== prior.probe ||
		input.ac !== prior.ac ||
		!!input.bandwidth !== !!prior.bandwidth
	)
		return;
	const values = frame.values[frame.channels.indexOf(s.source + 1)];
	if (!values) return;
	let min = Infinity,
		max = -Infinity;
	for (let i = 0; i < values.length; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) continue;
		min = Math.min(min, v);
		max = Math.max(max, v);
	}
	if (min <= max) return { min, max };
}

export function triggerWait(s: Settings, frame?: Frame) {
	const request = `CH${s.source + 1} ${describeMode(s.mode, s.falling)} at ${s.level} V`;
	const range = priorRange(s, frame);
	if (range && (s.level > range.max || s.level < range.min)) {
		const above = s.level > range.max;
		const limit = Number((above ? range.max : range.min).toPrecision(4));
		return `${request} · ${above ? "Above" : "Below"} last capture’s ${above ? "max" : "min"} (${limit} V). Check level or try Auto.`;
	}
	const advice =
		s.mode?.kind === "pulse"
			? "Check pulse width and polarity."
			: s.mode?.kind === "video"
				? "Check video standard and sync."
				: "Check source and slope or try Auto.";
	return `${request} · No new frame. ${advice}`;
}
