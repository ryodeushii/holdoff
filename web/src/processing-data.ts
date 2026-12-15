import type { Frame } from "./record.ts";

/** Adjacent captures carry their source sequence, completion time in ms, and stable settings key. */
export type DisplayFrame = Frame & {
	displayContinuity?: {
		sequence: number;
		time: number;
		settingsKey: string;
		gap?: boolean;
	};
};

/** Borrowed display values and units/div in physical channel order. Do not mutate sample buffers. */
export type DisplayResult = {
	values: Float64Array[];
	ranges: number[];
	units: string[];
	overlay: boolean;
	trails: { values: Float64Array[]; alpha: number }[];
	summary: string;
};

export const channelIds = [1, 2, 3, 4] as const;
export const limits = {
	depth: { min: 2, max: 16 },
	persistence: { min: 0, max: 16 },
	cutoffHz: { min: 0.001, max: 1e10 },
	deskewNs: { min: -1e9, max: 1e9 },
	gain: { min: 0.01, max: 100 },
	factor: { min: -1e12, max: 1e12 },
	offset: { min: -1e12, max: 1e12 },
	unitLength: 16,
};
const MAX_FRAME_GAP_MS = 2000;
const MAX_RETAINED_SAMPLES_PER_FRAME = 65_536;
export const validUnit = /^[\p{L}\p{M}\p{N} °%/·*._()+-]+$/u;
const defaultChannel = {
	invert: false,
	deskewNs: 0,
	gain: 1,
	factor: 1,
	offset: 0,
	unit: "V",
};

type ChannelOptions = typeof defaultChannel;
type ChannelId = (typeof channelIds)[number];
type Mode = "raw" | "average" | "envelope";

function object(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function within(
	value: unknown,
	{ min, max }: { min: number; max: number },
): value is number {
	return typeof value === "number" && value >= min && value <= max;
}

function numeric(
	key: Exclude<keyof typeof limits, "unitLength">,
	value: unknown,
	fallback: number,
) {
	return within(value, limits[key]) ? value : fallback;
}

function restoreChannel(value: unknown): ChannelOptions {
	const { invert, deskewNs, gain, factor, offset, unit } = object(value);
	const calibrated =
		within(factor, limits.factor) &&
		Math.abs(factor) >= 1e-12 &&
		within(offset, limits.offset) &&
		typeof unit === "string" &&
		unit.length <= limits.unitLength &&
		validUnit.test(unit.trim());
	return {
		invert: invert === true,
		deskewNs: numeric("deskewNs", deskewNs, 0),
		gain: numeric("gain", gain, 1),
		factor: calibrated ? factor : 1,
		offset: calibrated ? offset : 0,
		unit: calibrated ? unit.trim() : "V",
	};
}

function restoreSettings(value: unknown) {
	const saved = object(value);
	const options = object(saved.channels);
	const mode: Mode =
		saved.mode === "average" || saved.mode === "envelope" ? saved.mode : "raw";
	return {
		mode,
		depth:
			typeof saved.depth === "number" && Number.isInteger(saved.depth)
				? numeric("depth", saved.depth, 8)
				: 8,
		persistence:
			typeof saved.persistence === "number" &&
			Number.isInteger(saved.persistence)
				? numeric("persistence", saved.persistence, 0)
				: 0,
		filter: saved.filter === true,
		cutoffHz: numeric("cutoffHz", saved.cutoffHz, 10_000),
		overlay: saved.overlay === true,
		channels: {
			1: restoreChannel(options["1"]),
			2: restoreChannel(options["2"]),
			3: restoreChannel(options["3"]),
			4: restoreChannel(options["4"]),
		},
	};
}

function continuity(frame: DisplayFrame) {
	const info = frame.displayContinuity;
	return info &&
		Number.isSafeInteger(info.sequence) &&
		info.sequence > 0 &&
		Number.isFinite(info.time) &&
		typeof info.settingsKey === "string" &&
		info.settingsKey !== ""
		? info
		: undefined;
}

function sameGeometry(a: Frame, b: Frame) {
	return (
		a.us === b.us &&
		a.triggered === b.triggered &&
		a.channels.length === b.channels.length &&
		a.channels.every(
			(ch, c) =>
				ch === b.channels[c] &&
				a.ranges[c] === b.ranges[c] &&
				a.values[c].length === b.values[c].length,
		)
	);
}

function canRetain(frame: Frame) {
	let count = 0;
	for (const data of frame.values) {
		count += data.length;
		if (count > MAX_RETAINED_SAMPLES_PER_FRAME) return false;
	}
	return count > 0 && frame.values.every((data) => data.every(Number.isFinite));
}

function transform(
	input: Float64Array,
	options: ChannelOptions,
	us: number,
	alpha: number,
) {
	const { invert, deskewNs, factor, offset } = options;
	if (!invert && !deskewNs && factor === 1 && !offset && !alpha) return input;
	const output = new Float64Array(input.length);
	const shift = deskewNs ? deskewNs / (us * 1000) : 0;
	const whole = Math.floor(shift);
	const fraction = shift - whole;
	const scale = invert ? -factor : factor;
	let state = NaN;
	for (let i = 0; i < output.length; i++) {
		const j = i + whole;
		const a = input[j];
		const b = fraction ? input[j + 1] : a;
		const point =
			Number.isFinite(a) && Number.isFinite(b)
				? fraction
					? (1 - fraction) * a + fraction * b
					: a
				: NaN;
		state =
			alpha && Number.isFinite(point) && Number.isFinite(state)
				? state + alpha * (point - state)
				: point;
		output[i] = state * scale + offset;
	}
	return output;
}

function aggregate(
	data: Float64Array[],
	history: Float64Array[][],
	depth: number,
	envelope: boolean,
) {
	const start = Math.max(0, history.length - depth);
	const count = history.length - start;
	const low: Float64Array[] = [];
	const high: Float64Array[] = [];
	for (let c = 0; c < data.length; c++) {
		const a = new Float64Array(data[c].length);
		const b = envelope ? new Float64Array(a.length) : undefined;
		for (let i = 0; i < a.length; i++) {
			let lo = data[c][i],
				hi = lo;
			for (let j = start; j < history.length - 1; j++) {
				const value = history[j][c][i];
				if (b) {
					lo = Math.min(lo, value);
					hi = Math.max(hi, value);
				} else lo += value;
			}
			a[i] = b ? lo : lo / count;
			if (b) b[i] = hi;
		}
		low.push(a);
		if (b) high.push(b);
	}
	return { low, high };
}

const hz = (value: number) =>
	value >= 1e6
		? `${value / 1e6} MHz`
		: value >= 1000
			? `${value / 1000} kHz`
			: `${value} Hz`;

export function displayProcessing() {
	let settings = restoreSettings(undefined);
	let history: Float64Array[][] = [];
	let last: { frame: DisplayFrame; result: DisplayResult } | undefined;
	function reset() {
		history = [];
		last = undefined;
	}
	function restore(value: unknown) {
		settings = restoreSettings(value);
		reset();
	}
	function save() {
		return restoreSettings(settings);
	}
	function update(frame: DisplayFrame): DisplayResult {
		if (last?.frame === frame) return last.result;
		const { mode, depth, persistence, filter, cutoffHz, channels, overlay } =
			settings;
		const current = continuity(frame);
		const previous = last && continuity(last.frame);
		const compatible = !!(
			last &&
			current &&
			previous &&
			previous.settingsKey === current.settingsKey &&
			sameGeometry(last.frame, frame)
		);
		if (
			compatible &&
			current &&
			previous &&
			last &&
			previous.sequence === current.sequence &&
			previous.time === current.time &&
			!!previous.gap === !!current.gap
		)
			return last.result;

		const period = current && previous ? current.time - previous.time : NaN;
		if (
			history.length &&
			(!compatible ||
				current?.gap ||
				!current ||
				!previous ||
				current.sequence !== previous.sequence + 1 ||
				!(period > 0 && period <= MAX_FRAME_GAP_MS))
		)
			history = [];

		const validInterval = Number.isFinite(frame.us) && frame.us > 0;
		const normalizedCutoff = cutoffHz * frame.us * 1e-6;
		const filtering =
			filter && validInterval && normalizedCutoff > 0 && normalizedCutoff < 0.5;
		// Exact digital -3 dB frequency for a single-pole IIR.
		const sine = filtering ? Math.sin(Math.PI * normalizedCutoff) : 0;
		const alpha = (2 * sine) / (Math.hypot(1, sine) + sine);
		const options = frame.channels.map(
			(id) => channels[id as ChannelId] ?? defaultChannel,
		);
		const ranges = frame.ranges.map(
			(range, c) => (range * Math.abs(options[c].factor)) / options[c].gain,
		);
		const units = options.map(({ unit }) => unit);
		const transformed =
			alpha ||
			options.some(
				({ invert, deskewNs, factor, offset }) =>
					invert || deskewNs || factor !== 1 || offset,
			)
				? frame.values.map((data, c) =>
						transform(data, options[c], validInterval ? frame.us : NaN, alpha),
					)
				: frame.values;
		let values = transformed;
		const trails: DisplayResult["trails"] = [];
		const combine = mode !== "raw" && frame.triggered === true;
		const capacity = Math.max(
			combine ? depth : 0,
			persistence ? persistence + 1 : 0,
		);
		if (capacity && current && validInterval && canRetain(frame)) {
			if (history.length === capacity) history.shift();
			history.push(transformed);
			for (let age = Math.min(persistence, history.length - 1); age > 0; age--)
				trails.push({
					values: history[history.length - 1 - age],
					alpha: 0.48 * 0.8 ** (age - 1),
				});
			if (combine && history.length > 1) {
				const { low, high } = aggregate(
					transformed,
					history,
					depth,
					mode === "envelope",
				);
				if (mode === "average") values = low;
				else
					trails.push(
						{ values: low, alpha: 0.65 },
						{ values: high, alpha: 0.65 },
					);
			}
		} else if (history.length) history = [];

		const count = Math.min(history.length, depth);
		const summary = [overlay ? "Overlay" : "Stacked"];
		if (mode === "raw") summary.unshift("Raw");
		else {
			const label = mode === "average" ? "Average" : "Envelope";
			const progress = !combine
				? "needs a trigger"
				: count
					? `${count}/${depth} aligned`
					: "needs consecutive captures";
			summary.unshift(`${label} (${progress})`);
		}
		if (persistence)
			summary.push(
				`Persistence ${Math.max(0, Math.min(persistence, history.length - 1))}/${persistence}`,
			);
		if (filter)
			summary.push(
				filtering
					? `Display IIR low-pass · ${hz(cutoffHz)}`
					: `Display filter bypassed · ${validInterval ? "cutoff must be below Nyquist" : "sample interval unavailable"}`,
			);
		for (let c = 0; c < options.length; c++) {
			const { invert, deskewNs, factor, offset, gain, unit } = options[c];
			const transforms: string[] = [];
			if (invert) transforms.push("inverted");
			if (deskewNs)
				transforms.push(`deskew ${deskewNs} ns (linear interpolation)`);
			if (factor !== 1 || offset || unit !== "V")
				transforms.push(`calibrated in ${unit}`);
			if (gain !== 1) transforms.push(`${gain}× Y gain`);
			if (transforms.length)
				summary.push(`CH${frame.channels[c]}: ${transforms.join(", ")}`);
		}
		const result = {
			values,
			ranges,
			units,
			overlay,
			trails,
			summary: summary.join(" · "),
		};
		last = { frame, result };
		return result;
	}
	return { update, save, restore, reset };
}
