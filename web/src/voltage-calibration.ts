import { ranges, type Settings, timebases, timing } from "./settings.ts";

type Pair = [number, number];
type Input = Omit<Settings["channels"][number], "enabled">;
type Fit = { gain: number; offset: number };

type CalibrationEntry = Required<Input> & {
	channel: number;
	slot: number;
	measured: Pair;
	referenceVolts: Pair;
};

export type VoltageCalibration = {
	name: string;
	date: string;
	reference: string;
	entries: CalibrationEntry[];
};

const maxEntries = 64;

function matchesInput(entry: CalibrationEntry, input: Input) {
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

const entryFields = [
	"channel",
	"slot",
	"volts",
	"probe",
	"position",
	"ac",
	"bandwidth",
	"measured",
	"referenceVolts",
];
const profileFields = ["name", "date", "reference", "entries"];

function validateEntry(value: unknown): asserts value is CalibrationEntry {
	if (!hasFields(value, entryFields))
		throw new Error("Invalid calibration entry fields.");
	const {
		channel,
		slot,
		volts,
		probe,
		position,
		ac,
		bandwidth,
		measured,
		referenceVolts,
	} = value;
	if (
		!integer(channel, 0, 3) ||
		!timebases.some((time) => time.slot === slot) ||
		typeof volts !== "number" ||
		!ranges.includes(volts) ||
		!inRange(probe, 1, 1000) ||
		!integer(position, 0, 255) ||
		typeof ac !== "boolean" ||
		typeof bandwidth !== "boolean"
	)
		throw new Error("Invalid calibration input settings.");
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

export function validateCalibration(value: unknown): void {
	if (!hasFields(value, profileFields))
		throw new Error("Invalid calibration profile fields.");
	const { name, date, reference, entries } = value;
	if (!text(name, 48) || !text(reference, 160))
		throw new Error(
			"Enter a calibration name (up to 48 characters) and reference (up to 160).",
		);
	const timestamp =
		typeof date === "string" && date.length === 24 ? Date.parse(date) : NaN;
	if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== date)
		throw new Error("Invalid calibration date.");
	if (!Array.isArray(entries) || !entries.length || entries.length > maxEntries)
		throw new Error(`A calibration profile needs 1–${maxEntries} fits.`);
	const keys = new Set<string>();
	for (const entry of entries) {
		validateEntry(entry);
		const { channel, slot, volts, probe, position, ac, bandwidth } = entry;
		const key = `${channel}/${slot}/${volts}/${probe}/${position}/${ac}/${bandwidth}`;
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
		channel,
		volts: input.volts,
		probe: input.probe,
		ac: input.ac,
		position: input.position ?? 128,
		bandwidth: input.bandwidth ?? false,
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

export function correction(s: Settings, ch: number): Fit | undefined {
	if (!s.calibration || s.legacyScale) return;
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
