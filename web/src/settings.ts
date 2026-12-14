import profile from "./profile.json" with { type: "json" };

export type Settings = {
	channels: { enabled: boolean; volts: number; ac: boolean; probe: number }[];
	timeUs: number;
	samples: number;
	source: number;
	level: number;
	falling: boolean;
	auto: boolean;
	roll?: boolean;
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

export function triggerCode({ channels, source, level }: Settings): number {
	const { volts, probe } = channels[source];
	const { zero } = profile.ranges[ranges.indexOf(volts)];
	return Math.round(zero + (level / (volts * probe)) * profile.counts);
}

export function validate(settings: Settings): void {
	const { channels, timeUs, samples, source, falling, auto } = settings;
	if (channels.length !== 4) throw new Error("Expected four channel settings.");
	for (const { enabled, volts, ac, probe } of channels) {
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
	if (
		!Number.isInteger(source) ||
		source < 0 ||
		source >= channels.length ||
		!channels[source].enabled
	)
		throw new Error("Trigger source must be an enabled channel.");
	if (typeof falling !== "boolean" || typeof auto !== "boolean")
		throw new Error("Invalid trigger slope or sweep.");
	if (settings.roll && (auto || samples !== 4096 || timeUs !== 10000))
		throw new Error("Roll requires 10 ms/div and 4,096 samples per block.");
	const code = triggerCode(settings);
	if (!Number.isFinite(settings.level) || code < 0 || code > 228)
		throw new Error("Trigger level is outside the source channel's range.");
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
		const { zero } = profile.ranges[ranges.indexOf(volts)];
		const scale = (volts * probe) / profile.counts;
		const values = new Float64Array(length);
		if (first) values.fill(Number.NaN, 0, first);
		for (let i = first; i < values.length; i++)
			values[i] = (raw.getUint8(i * stride + offset) - zero) * scale;
		samples.push(values);
	}
	return samples;
}
