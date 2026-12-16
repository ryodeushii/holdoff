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
export const filterLabels = {
	off: "Off",
	lowpass: "IIR low-pass",
	highpass: "IIR high-pass",
	bandpass: "IIR band-pass",
	notch: "IIR notch",
} as const;
const filterFrequencyLimits = { min: 0.001, max: 1e10 };
export const limits = {
	depth: { min: 2, max: 16 },
	persistence: { min: 0, max: 16 },
	cutoffHz: filterFrequencyLimits,
	lowerHz: filterFrequencyLimits,
	upperHz: filterFrequencyLimits,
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
type FilterType = keyof typeof filterLabels;
type FilterOptions = {
	filterType: FilterType;
	cutoffHz: number | null;
	lowerHz: number | null;
	upperHz: number | null;
};
export type DisplaySettings = FilterOptions & {
	mode: Mode;
	depth: number;
	persistence: number;
	overlay: boolean;
	channels: Record<ChannelId, ChannelOptions>;
};
type FilterSample = (sample: number) => number;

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

function restoreFrequency(value: unknown, fallback: number) {
	if (value === undefined) return fallback;
	return within(value, filterFrequencyLimits) ? value : null;
}

function restoreFilterType(value: unknown, legacyEnabled: unknown): FilterType {
	switch (value) {
		case "off":
		case "lowpass":
		case "highpass":
		case "bandpass":
		case "notch":
			return value;
		default:
			return value === undefined && legacyEnabled === true ? "lowpass" : "off";
	}
}

function restoreSettings(value: unknown): DisplaySettings {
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
		filterType: restoreFilterType(saved.filterType, saved.filter),
		cutoffHz: restoreFrequency(saved.cutoffHz, 10_000),
		lowerHz: restoreFrequency(saved.lowerHz, 8_000),
		upperHz: restoreFrequency(saved.upperHz, 12_000),
		overlay: saved.overlay === true,
		channels: {
			1: restoreChannel(options["1"]),
			2: restoreChannel(options["2"]),
			3: restoreChannel(options["3"]),
			4: restoreChannel(options["4"]),
		},
	};
}

function matchesSettings(value: unknown, expected: object): boolean {
	if (
		!value ||
		typeof value !== "object" ||
		Object.getPrototypeOf(value) !== Object.prototype ||
		Reflect.ownKeys(value).length !== Object.keys(expected).length
	)
		return false;
	return Object.entries(expected).every(([key, setting]) => {
		const entry = Object.getOwnPropertyDescriptor(value, key);
		return (
			entry?.enumerable === true &&
			Object.hasOwn(entry, "value") &&
			(setting && typeof setting === "object"
				? matchesSettings(entry.value, setting)
				: entry.value === setting)
		);
	});
}

export function validDisplaySettings(value: unknown): value is DisplaySettings {
	return matchesSettings(value, restoreSettings(value));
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
	filter?: FilterSample,
) {
	const { invert, deskewNs, factor, offset } = options;
	if (!invert && !deskewNs && factor === 1 && !offset && !filter) return input;
	const output = new Float64Array(input.length);
	const shift = deskewNs ? deskewNs / (us * 1000) : 0;
	const whole = Math.floor(shift);
	const fraction = shift - whole;
	const scale = invert ? -factor : factor;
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
		output[i] = (filter ? filter(point) : point) * scale + offset;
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

const MIN_STABILITY_MARGIN = 32 * Number.EPSILON;

function onePole(highpass: boolean, cyclesPerSample: number) {
	const angle = Math.PI * cyclesPerSample;
	if (highpass) {
		// Bilinear transform of an analog high-pass, prewarped at the digital edge.
		const g = Math.tan(angle);
		const gain = 1 / (1 + g);
		const step = (2 * g) / (1 + g);
		if (Math.min(step, 2 - step) <= MIN_STABILITY_MARGIN) return;

		return () => {
			let state = NaN;
			return (sample: number) => {
				if (!Number.isFinite(state) || !Number.isFinite(sample)) {
					state = sample;
					return Number.isFinite(sample) ? 0 : sample;
				}
				const difference = sample - state;
				state += step * difference;
				return gain * difference;
			};
		};
	}

	// Preserve the legacy single-pole low-pass with an exact digital −3 dB edge.
	const sine = Math.sin(angle);
	const step = (2 * sine) / (Math.hypot(1, sine) + sine);
	if (step <= MIN_STABILITY_MARGIN) return;

	return () => {
		let state = NaN;
		return (sample: number) => {
			state =
				Number.isFinite(state) && Number.isFinite(sample)
					? state + step * (sample - state)
					: sample;
			return state;
		};
	};
}

function twoPole(notch: boolean, lowerCycles: number, upperCycles: number) {
	// Prewarp both edges. At either analog edge, |w₀² - w²| = bandwidth × w.
	const low = Math.tan(Math.PI * lowerCycles);
	const high = Math.tan(Math.PI * upperCycles);
	const g = Math.sqrt(low * high);
	const bandwidth = high - low;
	const a1 = 1 / (1 + bandwidth + g * g);
	const a2 = g * a1;
	const a3 = g * a2;
	// These are proportional to the three second-order Jury stability margins.
	if (Math.min(a1, a3, bandwidth * a1) <= MIN_STABILITY_MARGIN) return;
	const damping = bandwidth / g;

	// Trapezoidal state-variable form. The two outputs share the same poles.
	return () => {
		let first = 0;
		let second = NaN;
		return (sample: number) => {
			if (!Number.isFinite(second) || !Number.isFinite(sample)) {
				first = 0;
				second = sample;
				return notch || !Number.isFinite(sample) ? sample : 0;
			}
			const difference = sample - second;
			const band = a1 * first + a2 * difference;
			const lowDelta = a2 * first + a3 * difference;
			first = 2 * band - first;
			second += 2 * lowDelta;
			const passed = damping * band;
			return notch ? sample - passed : passed;
		};
	};
}

function displayFilter(
	{ filterType, cutoffHz, lowerHz, upperHz }: FilterOptions,
	us: number,
) {
	if (filterType === "off") return;
	const bypass = (reason: string) => ({
		summary: `Display filter bypassed · ${reason}`,
		create: undefined,
	});
	const pair = filterType === "bandpass" || filterType === "notch";
	const lower = pair ? lowerHz : cutoffHz;
	const upper = pair ? upperHz : cutoffHz;
	if (lower === null || upper === null)
		return bypass(
			pair
				? "Enter valid edges (0.001 Hz to 10 GHz)."
				: "Enter a valid cutoff (0.001 Hz to 10 GHz).",
		);
	if (pair && lower >= upper)
		return bypass("The lower edge must be below the upper edge.");
	if (!(Number.isFinite(us) && us > 0))
		return bypass("The sample interval is unavailable.");
	const seconds = us * 1e-6;
	const lo = lower * seconds;
	const hi = upper * seconds;
	if (hi >= 0.5) return bypass(`Stay below Nyquist (${hz(0.5 / seconds)}).`);
	const create = pair
		? twoPole(filterType === "notch", lo, hi)
		: onePole(filterType === "highpass", lo);
	if (!create)
		return bypass(
			"The filter frequencies exceed numerical resolution at this sample rate.",
		);

	const edges = pair ? `${hz(lower)} to ${hz(upper)}` : hz(lower);
	return {
		summary: `Display ${filterLabels[filterType]} · ${edges} (−3 dB)`,
		create,
	};
}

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
		const { mode, depth, persistence, channels, overlay } = settings;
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
		const filter = displayFilter(settings, frame.us);
		const options = frame.channels.map(
			(id) => channels[id as ChannelId] ?? defaultChannel,
		);
		const ranges = frame.ranges.map(
			(range, c) => (range * Math.abs(options[c].factor)) / options[c].gain,
		);
		const units = options.map(({ unit }) => unit);
		const transformed =
			filter?.create ||
			options.some(
				({ invert, deskewNs, factor, offset }) =>
					invert || deskewNs || factor !== 1 || offset,
			)
				? frame.values.map((data, c) =>
						transform(
							data,
							options[c],
							validInterval ? frame.us : NaN,
							filter?.create?.(),
						),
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
		if (filter) summary.push(filter.summary);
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
