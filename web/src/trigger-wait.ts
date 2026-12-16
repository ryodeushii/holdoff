import type { Frame } from "./record.ts";
import { type Settings, triggerCode, voltsAtCode } from "./settings.ts";
import {
	comparatorBand,
	comparatorCodeMax,
	describeMode,
	videoSyncBand,
	videoSyncCodeMargin,
} from "./trigger.ts";
import { correction } from "./voltage-calibration.ts";

export function triggerLevels(
	settings: Settings,
	edge: Pick<Settings, "source" | "level" | "falling"> = settings,
) {
	const code = triggerCode(settings, edge);
	const volts = (value: number) => voltsAtCode(settings, edge.source, value);
	const [low, high] = comparatorBand(code);
	const video =
		settings.mode?.kind === "video" ? videoSyncBand(code) : undefined;
	const minCode = video ? videoSyncCodeMargin : 0;
	return {
		code,
		center: volts(code),
		comparator: { low, high, minV: volts(low), maxV: volts(high) },
		video: video && {
			low: video[0],
			high: video[1],
			minV: volts(video[0]),
			maxV: volts(video[1]),
		},
		minCode,
		maxCode: comparatorCodeMax,
		minV: volts(minCode),
		maxV: volts(comparatorCodeMax),
	};
}

// A pending arm has no samples. Never infer the present signal from a replay,
// a different probe setup or the invalid leading slots in an Auto capture.
function priorRange(s: Settings, frame?: Frame) {
	const priorSettings = frame?.acquisition?.settings;
	const prior = priorSettings?.channels[s.source];
	const input = s.channels[s.source];
	if (
		!frame ||
		!priorSettings ||
		!prior?.enabled ||
		s.legacyScale !== priorSettings.legacyScale ||
		input.probe !== prior.probe ||
		input.ac !== prior.ac ||
		!!input.bandwidth !== !!prior.bandwidth
	)
		return;
	const fit = correction(s, s.source);
	const priorFit = correction(priorSettings, s.source);
	if (fit?.gain !== priorFit?.gain || fit?.offset !== priorFit?.offset) return;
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
	const { comparator, video } = triggerLevels(s);
	const band = video ?? comparator;
	const bounds = `${Number(band.minV.toPrecision(4))} to ${Number(band.maxV.toPrecision(4))} V`;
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
	const missedBand = range && (range.min > band.minV || range.max < band.maxV);
	return `${request} · No new frame. ${missedBand ? `Last capture did not span the programmed ${video ? "sync" : "hysteresis"} band (${bounds}). ` : ""}${advice}`;
}
