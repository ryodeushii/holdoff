import profile from "./profile.json" with { type: "json" };

import { type TriggerMode, validateMode } from "./trigger.ts";
export const positions = profile.positions;
type Edge = { source: number; falling: boolean; level: number };

export type Settings = Edge & {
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
export const times = profile.times.map(({ us }) => us);
export const sampleDepths = profile.depths.map(({ samples }) => samples);

function zeroCode(volts: number, position = 128) {
	const [low, center, high] = profile.ranges[ranges.indexOf(volts)].zero;
	return position === 128 ? center : low + ((high - low) * position) / 255;
}
export function triggerCode({
	channels,
	source,
	level,
}: Pick<Settings, "channels" | "source" | "level">): number {
	const { volts, probe, position } = channels[source];
	const zero = zeroCode(volts, position);
	return Math.round(zero + (level / (volts * probe)) * profile.counts);
}

function validateEdge(
	channels: Settings["channels"],
	{ source, falling, level }: Edge,
	label: string,
) {
	if (
		!Number.isInteger(source) ||
		source < 0 ||
		source >= channels.length ||
		!channels[source].enabled
	)
		throw new Error(`${label} source must be an enabled channel.`);
	if (typeof falling !== "boolean")
		throw new Error(`Invalid ${label.toLowerCase()} slope.`);
	const code = triggerCode({ channels, source, level });
	if (!Number.isFinite(level) || code < 0 || code > 228)
		throw new Error(`${label} level is outside the source channel's range.`);
}

export function validate(settings: Settings): void {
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
	if (!channels.some(({ enabled }) => enabled))
		throw new Error("Enable at least one channel.");
	if (!times.includes(timeUs)) throw new Error("Unsupported timebase.");
	if (!sampleDepths.includes(samples))
		throw new Error("Unsupported sample depth.");
	if (typeof auto !== "boolean") throw new Error("Invalid trigger sweep.");
	if (roll && (auto || samples !== 4096 || timeUs !== 10000))
		throw new Error("Roll requires 10 ms/div and 4,096 samples per block.");
	validateEdge(channels, settings, "Trigger");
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
		validateEdge(channels, alternate, "Alternate trigger");
		if (source === alternate.source)
			throw new Error("Choose a different channel for the alternate trigger.");
	}
}

export function intervalUs(settings: Settings): number {
	return profile.times[times.indexOf(settings.timeUs)].intervalNs / 1000;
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

/** Decode enabled channels in channel order, keeping the time slots of stale Auto samples. */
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
	const first = triggered || settings.roll ? 0 : 16;
	for (let ch = 0; ch < channels.length; ch++) {
		const { enabled, volts, probe } = channels[ch];
		if (!enabled) continue;
		// With three enabled inputs the missing channel still occupies its RAM byte.
		const offset = stride === 4 ? ch : samples.length;
		const zero = zeroCode(volts, channels[ch].position);
		const scale = (volts * probe) / profile.counts;
		const values = new Float64Array(length);
		if (first) values.fill(Number.NaN, 0, first);
		for (let i = first; i < values.length; i++)
			values[i] = (raw.getUint8(i * stride + offset) - zero) * scale;
		samples.push(values);
	}
	return samples;
}
