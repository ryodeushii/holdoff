import profile from "./profile.json" with { type: "json" };

import {
	comparatorCodeMax,
	type TriggerMode,
	validateMode,
} from "./trigger.ts";
import {
	correction,
	type VoltageCalibration,
	validateCalibration,
} from "./voltage-calibration.ts";
export const positions = profile.positions;
type Edge = { source: number; falling: boolean; level: number };

export type Settings = Edge & {
	legacyScale?: true;
	calibration?: VoltageCalibration;
	channels: {
		enabled: boolean;
		volts: number;
		ac: boolean;
		probe: number;
		position?: number;
		bandwidth?: boolean;
	}[];
	pretrigger?: number;
	mode?: TriggerMode;
	timeUs: number;
	samples: number;
	auto: boolean;
	roll?: boolean;
	alternate?: Edge;
};

export const defaults: Settings = {
	channels: [
		{ enabled: false, volts: 1, ac: false, probe: 1 },
		{ enabled: false, volts: 1, ac: false, probe: 1 },
		{ enabled: true, volts: 0.2, ac: false, probe: 1 },
		{ enabled: true, volts: 0.5, ac: false, probe: 1 },
	],
	timeUs: 200,
	samples: profile.samples,
	source: 3,
	level: 0.5,
	falling: false,
	auto: false,
};

export const ranges = profile.ranges.map(({ volts }) => volts);
export const probeFactors: readonly number[] = [1, 10, 100, 1000];
export const timebases = profile.times.map((time) => ({
	...time,
	converter: profile.modes[time.slot],
}));
export function timeLabel(us: number) {
	if (us < 1) return `${Number((us * 1000).toPrecision(6))} ns`;
	return us < 1000
		? `${Number(us.toPrecision(6))} µs`
		: `${Number((us / 1000).toPrecision(6))} ms`;
}
const byTime = new Map(timebases.map((time) => [time.us, time]));
// Keep automatic clients on quad mode until fast interleaving is bench verified.
export const times = timebases
	.filter((time) => time.slot === 2)
	.map(({ us }) => us);
export function timing(timeUs: number) {
	const time = byTime.get(timeUs);
	if (!time) throw new Error("Unsupported timebase.");
	return time;
}
export function adcMode(timeUs: number) {
	return timing(timeUs).converter;
}
export const sampleDepths = profile.depths.map(({ samples }) => samples);
export function maxSamples(inputs: number) {
	return 65_536 / (inputs <= 1 ? 1 : inputs === 2 ? 2 : 4);
}

function zeroCode(
	mode: ReturnType<typeof adcMode>,
	volts: number,
	position: number,
	legacy = false,
) {
	if (legacy) {
		const [low, center, high] = mode.zero[ranges.indexOf(volts)];
		return position === 128 ? center : low + ((high - low) * position) / 255;
	}
	// V1.00/E005 shorted-input travel per 64 position steps. The 5-series
	// ranges have reduced travel, especially when converters interleave.
	const narrow = volts === 0.05 || volts === 0.5 || volts === 5;
	const travel = narrow ? [16.5, 18.5, 20][mode.slot] : 50;
	return 128 + ((position - 128) * travel) / 64;
}

// Both the ADC decoder and the trigger comparator use the same raw coordinates.
function transfer(s: Settings, ch: number) {
	const { volts, probe, position = 128 } = s.channels[ch];
	const mode = adcMode(s.timeUs);
	const zero = zeroCode(mode, volts, position, s.legacyScale);
	const fit = s.calibration && correction(s, ch);
	const scale =
		((volts * probe) / (s.legacyScale ? 24.15 : mode.counts)) *
		(fit?.gain ?? 1);
	return { zero, scale, offset: fit?.offset ?? 0 };
}

export function voltsAtCode(s: Settings, ch: number, code: number) {
	const { zero, scale, offset } = transfer(s, ch);
	return (code - zero) * scale + offset;
}

export function voltsPerCode(s: Settings, ch: number) {
	return transfer(s, ch).scale;
}

export function triggerCode(settings: Settings, edge: Edge = settings): number {
	const { zero, scale, offset } = transfer(settings, edge.source);
	return Math.round(zero + (edge.level - offset) / scale);
}

function validateEdge(settings: Settings, edge: Edge, label: string) {
	const { source, falling, level } = edge;
	if (
		!Number.isInteger(source) ||
		source < 0 ||
		source >= settings.channels.length ||
		!settings.channels[source].enabled
	)
		throw new Error(`${label} source must be an enabled channel.`);
	if (typeof falling !== "boolean")
		throw new Error(`Invalid ${label.toLowerCase()} slope.`);
	const code = triggerCode(settings, edge);
	if (
		!Number.isFinite(level) ||
		!Number.isFinite(code) ||
		code < 0 ||
		code > comparatorCodeMax
	)
		throw new Error(`${label} level is outside the source channel's range.`);
}

export function validate(settings: Settings): void {
	if (
		settings.legacyScale !== undefined &&
		(settings.legacyScale !== true || settings.calibration !== undefined)
	)
		throw Error("Invalid legacy voltage conversion.");
	if (settings.calibration !== undefined)
		validateCalibration(settings.calibration);
	const { channels, timeUs, samples, source, auto, roll, alternate } = settings;
	if (channels.length !== 4) throw new Error("Expected four channel settings.");
	for (const {
		enabled,
		volts,
		ac,
		probe,
		position = 128,
		bandwidth = false,
	} of channels) {
		if (!Number.isInteger(position) || position < 0 || position > 255)
			throw new Error("Use a zero position from 0 to 255.");
		if (typeof bandwidth !== "boolean")
			throw new Error("Invalid bandwidth setting.");
		if (typeof enabled !== "boolean" || typeof ac !== "boolean")
			throw new Error("Invalid channel state or coupling.");
		if (!ranges.includes(volts)) throw new Error("Unsupported voltage range.");
		if (
			!Number.isFinite(probe) ||
			probe <= 0 ||
			!Number.isFinite(volts * probe) ||
			volts * probe === 0
		)
			throw new Error(
				"Probe factor must give a positive, finite volts per division.",
			);
	}
	const enabled = channels.filter((c) => c.enabled).length;
	if (!enabled) throw new Error("Enable at least one channel.");
	const mode = adcMode(timeUs);
	if (enabled > mode.inputs)
		throw new Error(
			`This rate supports at most ${mode.inputs} ${mode.inputs === 1 ? "input" : "inputs"}. Disable inputs or choose a slower timebase.`,
		);
	if (!sampleDepths.includes(samples))
		throw new Error("Unsupported sample depth.");
	if (samples > maxSamples(enabled))
		throw new Error(
			`With ${enabled} inputs, select at most ${maxSamples(enabled).toLocaleString("en-US")} samples per input.`,
		);
	if (typeof auto !== "boolean") throw new Error("Invalid trigger sweep.");
	if (roll && (auto || samples !== 4096 || timeUs !== 10000))
		throw new Error("Roll requires 10 ms/div and 4,096 samples per block.");
	validateEdge(settings, settings, "Trigger");
	if (!positions.includes(settings.pretrigger ?? 50))
		throw new Error("Choose a supported pre-trigger percentage.");
	if (settings.mode) {
		if (roll || alternate)
			throw new Error(
				"Pulse and video require a single trigger source in Auto or Normal.",
			);
		validateMode(settings.mode, triggerCode(settings));
	}
	if (alternate) {
		if (roll) throw new Error("Roll does not use alternating acquisitions.");
		validateEdge(settings, alternate, "Alternate trigger");
		if (source === alternate.source)
			throw new Error("Choose a different channel for the alternate trigger.");
	}
}

export function intervalUs(settings: Settings): number {
	return timing(settings.timeUs).intervalNs / 1000;
}

/** Readback layout for one frame, including any inactive RAM lane. */
export type CaptureLayout = {
	stride: number;
	bytes: number;
	readback: readonly number[];
};

export function captureLayout(settings: Settings): CaptureLayout {
	let count = 0;
	for (const { enabled } of settings.channels) if (enabled) count++;
	return profile.depths[sampleDepths.indexOf(settings.samples)].layouts[
		count - 1
	];
}

// Auto can return stale leading slots; at full depth the last packed pair
// word can contain a false one-sample pulse.
export function captureWindow(
	samples: number,
	stride: number,
	triggered: boolean,
	roll = false,
) {
	return {
		firstSample: triggered || roll ? 0 : 16,
		endSample: stride === 2 && samples === 32768 ? samples - 4 : samples,
	};
}

/** Retain the time slots of unreliable RAM words as gaps, without changing raw data. */
export function decode(
	raw: DataView,
	settings: Settings,
	triggered: boolean,
): Float64Array[] {
	const { channels, samples: length } = settings;
	const { stride, bytes } = captureLayout(settings);
	if (raw.byteLength !== bytes)
		throw new Error(`Incomplete frame: ${raw.byteLength}/${bytes} bytes.`);
	const samples: Float64Array[] = [];
	const { firstSample: first, endSample: end } = captureWindow(
		length,
		stride,
		triggered,
		settings.roll,
	);
	for (let ch = 0; ch < channels.length; ch++) {
		if (!channels[ch].enabled) continue;
		// With three enabled inputs the missing channel still occupies its RAM byte.
		const offset = stride === 4 ? ch : samples.length;
		const { zero, scale, offset: bias } = transfer(settings, ch);
		const values = new Float64Array(length);
		if (first) values.fill(Number.NaN, 0, first);
		if (end < length) values.fill(Number.NaN, end);
		for (let i = first; i < end; i++)
			values[i] = (raw.getUint8(i * stride + offset) - zero) * scale + bias;
		samples.push(values);
	}
	return samples;
}
