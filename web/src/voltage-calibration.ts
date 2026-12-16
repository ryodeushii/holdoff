import { ranges, type Settings, timebases, timing } from "./settings.ts";

type Pair = [number, number];
type Input = Omit<Settings["channels"][number], "enabled">;
type Fit = { gain: number; offset: number };

type InputKey = Required<Input> & { channel: number };
type CalibrationEntry = InputKey & {
	slot: number;
	measured: Pair;
	referenceVolts: Pair;
};

export type ExternalCalibration = {
	name: string;
	date: string;
	reference: string;
	entries: CalibrationEntry[];
};

type ProbeZeroEntry = InputKey & {
	timeUs: number;
	routing: number;
	observed: number;
};

export type ProbeZero = {
	name: string;
	date: string;
	tableFingerprint: string;
	entries: ProbeZeroEntry[];
};

export type VoltageCalibration =
	| (ExternalCalibration & { probeZero?: ProbeZero })
	| { entries?: never; probeZero: ProbeZero };

const maxEntries = 64;

function matchesInput(entry: InputKey, input: Input) {
	return (
		entry.volts === input.volts &&
		entry.probe === input.probe &&
		entry.position === (input.position ?? 128) &&
		entry.ac === input.ac &&
		entry.bandwidth === (input.bandwidth ?? false)
	);
}

export function calibrationFit({
	measured,
	referenceVolts,
}: Pick<CalibrationEntry, "measured" | "referenceVolts">): Fit {
	const gain =
		(referenceVolts[1] - referenceVolts[0]) / (measured[1] - measured[0]);
	return { gain, offset: referenceVolts[0] - measured[0] * gain };
}

function inRange(value: unknown, min: number, max: number): value is number {
	return typeof value === "number" && value >= min && value <= max;
}

function integer(value: unknown, min: number, max: number): value is number {
	return inRange(value, min, max) && Number.isInteger(value);
}

function pair(value: unknown, limit: number): value is Pair {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		inRange(value[0], -limit, limit) &&
		inRange(value[1], -limit, limit)
	);
}

function hasFields(
	value: unknown,
	fields: string[],
): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		Reflect.ownKeys(value).length === fields.length &&
		fields.every((field) => Object.hasOwn(value, field))
	);
}

const inputFields = [
	"channel",
	"volts",
	"probe",
	"position",
	"ac",
	"bandwidth",
];
const entryFields = [...inputFields, "slot", "measured", "referenceVolts"];
const profileFields = ["name", "date", "reference", "entries"];
const zeroFields = ["name", "date", "tableFingerprint", "entries"];
const zeroEntryFields = [...inputFields, "timeUs", "routing", "observed"];

function validateInput(
	value: Record<string, unknown>,
): asserts value is InputKey & Record<string, unknown> {
	const { channel, volts, probe, position, ac, bandwidth } = value;
	if (
		!integer(channel, 0, 3) ||
		typeof volts !== "number" ||
		!ranges.includes(volts) ||
		!inRange(probe, 1, 1000) ||
		!integer(position, 0, 255) ||
		typeof ac !== "boolean" ||
		typeof bandwidth !== "boolean"
	)
		throw new Error("Invalid calibration input settings.");
}

function validateEntry(value: unknown): asserts value is CalibrationEntry {
	if (!hasFields(value, entryFields))
		throw new Error("Invalid calibration entry fields.");
	validateInput(value);
	const { slot, volts, probe, measured, referenceVolts } = value;
	if (!timebases.some((time) => time.slot === slot))
		throw new Error("Invalid calibration ADC slot.");
	const division = volts * probe;
	const limit = 10 * division;
	if (!pair(measured, limit) || !pair(referenceVolts, limit))
		throw new Error(
			`Enter four calibration voltages within ±${Number(limit.toPrecision(6))} V.`,
		);
	if (Math.abs(measured[1] - measured[0]) < division / 10)
		throw new Error(
			"Separate the scope calibration readings by at least 0.1 division.",
		);
	const { gain, offset } = calibrationFit({ measured, referenceVolts });
	if (!inRange(gain, 0.25, 4) || Math.abs(offset) > limit)
		throw new Error(
			"Calibration is out of bounds. Check both pairs. Enter uncorrected scope readings.",
		);
}

function text(value: unknown, max: number) {
	return typeof value === "string" && value.length <= max && !!value.trim();
}

function validDate(date: unknown) {
	const timestamp =
		typeof date === "string" && date.length === 24 ? Date.parse(date) : NaN;
	return (
		Number.isFinite(timestamp) && new Date(timestamp).toISOString() === date
	);
}

function inputKey({
	channel,
	volts,
	probe,
	position,
	ac,
	bandwidth,
}: InputKey) {
	return `${channel}/${volts}/${probe}/${position}/${ac}/${bandwidth}`;
}

export function validateProbeZero(value: unknown): asserts value is ProbeZero {
	if (!hasFields(value, zeroFields))
		throw new Error("Invalid probe zero profile fields.");
	const { name, date, tableFingerprint, entries } = value;
	if (!text(name, 48))
		throw new Error("Enter a probe zero profile name (up to 48 characters).");
	if (!validDate(date)) throw new Error("Invalid probe zero profile date.");
	if (
		typeof tableFingerprint !== "string" ||
		!/^[0-9a-f]{64}$/.test(tableFingerprint)
	)
		throw new Error("Invalid probe zero scope calibration fingerprint.");
	if (!Array.isArray(entries) || !entries.length || entries.length > maxEntries)
		throw new Error(`A probe zero profile needs 1–${maxEntries} measurements.`);
	const keys = new Set<string>();
	for (const entry of entries) {
		if (!hasFields(entry, zeroEntryFields))
			throw new Error("Invalid probe zero measurement fields.");
		validateInput(entry);
		const { timeUs, routing, observed, ac, volts, probe } = entry;
		const time = timebases.find(({ us }) => us === timeUs);
		if (
			ac ||
			!time ||
			!integer(routing, 0, 0xffff) ||
			(time.slot === 2 ? routing !== 0 : routing === 0)
		)
			throw new Error("Invalid probe zero acquisition settings.");
		if (!inRange(observed, -volts * probe, volts * probe))
			throw new Error("Probe zero is more than one division from nominal.");
		const key = `${inputKey(entry)}/${timeUs}/${routing}`;
		if (keys.has(key))
			throw new Error("Duplicate probe zero for the same input settings.");
		keys.add(key);
	}
}

export function validateCalibration(value: unknown): void {
	if (hasFields(value, ["probeZero"])) {
		validateProbeZero(value.probeZero);
		return;
	}
	if (hasFields(value, [...profileFields, "probeZero"])) {
		validateProbeZero(value.probeZero);
	} else if (!hasFields(value, profileFields)) {
		throw new Error("Invalid calibration profile fields.");
	}
	const { name, date, reference, entries } = value;
	if (!text(name, 48) || !text(reference, 160))
		throw new Error(
			"Enter a calibration name (up to 48 characters) and reference (up to 160).",
		);
	if (!validDate(date)) throw new Error("Invalid calibration date.");
	if (!Array.isArray(entries) || !entries.length || entries.length > maxEntries)
		throw new Error(`A calibration profile needs 1–${maxEntries} fits.`);
	const keys = new Set<string>();
	for (const entry of entries) {
		validateEntry(entry);
		const key = `${inputKey(entry)}/${entry.slot}`;
		if (keys.has(key))
			throw new Error("Duplicate calibration fit for the same input settings.");
		keys.add(key);
	}
}

export function addCalibrationFit(
	entries: CalibrationEntry[],
	s: Settings,
	channel: number,
	measured: Pair,
	referenceVolts: Pair,
): CalibrationEntry[] {
	const input = s.channels[channel];
	if (!input?.enabled) throw new Error("Enable the calibration input first.");
	const entry: CalibrationEntry = {
		...keyForInput(input, channel),
		slot: timing(s.timeUs).slot,
		measured,
		referenceVolts,
	};
	validateEntry(entry);
	const index = entries.findIndex(
		(previous) =>
			previous.channel === channel &&
			previous.slot === entry.slot &&
			matchesInput(previous, entry),
	);
	if (index >= 0) return entries.with(index, entry);
	if (entries.length >= maxEntries)
		throw new Error(
			`Remove a fit first. A calibration profile holds up to ${maxEntries}.`,
		);
	return [...entries, entry];
}

function keyForInput(input: Input, channel: number): InputKey {
	const { volts, probe, ac, position = 128, bandwidth = false } = input;
	return { channel, volts, probe, ac, position, bandwidth };
}

function probeRouting(s: Settings) {
	// Interleaved acquisition shares gain and lane routing across enabled inputs.
	if (timing(s.timeUs).slot === 2) return 0;
	return s.channels.reduce(
		(word, input, ch) =>
			input.enabled
				? word | ((ranges.indexOf(input.volts) + 1) << (ch * 4))
				: word,
		0,
	);
}

export function addProbeZero(
	prior: ProbeZero | undefined,
	s: Settings,
	readings: ReadonlyArray<readonly [number, number]>,
	tableFingerprint: string,
): ProbeZero {
	if (prior) assertProbeZeroFingerprint(prior, tableFingerprint);
	const entries = prior?.entries.slice() ?? [];
	const routing = probeRouting(s);
	for (const [channel, observed] of readings) {
		const input = s.channels[channel];
		if (!input?.enabled || input.ac)
			throw new Error("Select an enabled DC input for probe zero.");
		const entry = {
			...keyForInput(input, channel),
			timeUs: s.timeUs,
			routing,
			observed,
		};
		const index = entries.findIndex(
			(previous) =>
				previous.channel === channel &&
				previous.timeUs === entry.timeUs &&
				previous.routing === routing &&
				matchesInput(previous, entry),
		);
		if (index >= 0) entries[index] = entry;
		else entries.push(entry);
	}
	const profile = {
		name: prior?.name ?? "Current probe zero",
		date: new Date().toISOString(),
		tableFingerprint,
		entries,
	};
	validateProbeZero(profile);
	return profile;
}

export function assertProbeZeroFingerprint(
	probeZero: ProbeZero,
	current: string,
) {
	if (probeZero.tableFingerprint !== current)
		throw new Error(
			"Scope calibration differs from this probe zero profile. Clear probe zero and re-zero the probes.",
		);
}

export function externalCalibration(
	calibration?: VoltageCalibration,
): ExternalCalibration | undefined {
	if (!calibration?.entries) return;
	if (!calibration.probeZero) return calibration;
	const { name, date, reference, entries } = calibration;
	return { name, date, reference, entries };
}

export function withProbeZero(
	calibration: VoltageCalibration | undefined,
	probeZero: ProbeZero | undefined,
): VoltageCalibration | undefined {
	if (calibration?.probeZero === probeZero) return calibration;
	const external = externalCalibration(calibration);
	if (!probeZero) return external;
	return external ? { ...external, probeZero } : { probeZero };
}

export function matchingProbeZero(s: Settings, ch: number) {
	const profile = s.calibration?.probeZero;
	const input = s.channels[ch];
	if (!profile || s.legacyScale || !input?.enabled || input.ac) return;
	const routing = probeRouting(s);
	return profile.entries.find(
		(entry) =>
			entry.channel === ch &&
			entry.timeUs === s.timeUs &&
			entry.routing === routing &&
			matchesInput(entry, input),
	);
}

export function externalCorrection(s: Settings, ch: number): Fit | undefined {
	if (!s.calibration?.entries || s.legacyScale) return;
	const input = s.channels[ch];
	if (!input?.enabled) return;
	const { slot } = timing(s.timeUs);
	for (const entry of s.calibration.entries)
		if (
			entry.channel === ch &&
			entry.slot === slot &&
			matchesInput(entry, input)
		)
			return calibrationFit(entry);
}

export function correction(s: Settings, ch: number): Fit | undefined {
	const external = externalCorrection(s, ch);
	const zero = matchingProbeZero(s, ch);
	if (!zero) return external;
	const gain = external?.gain ?? 1;
	// Translate the fitted line to the measured ground without changing its slope.
	return { gain, offset: -zero.observed * gain };
}
