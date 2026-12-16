import { type Annotation, validNotes } from "./annotations.ts";
import { durationMs, type Generator } from "./burst.ts";
import { type ComparisonSettings, validEnvelope } from "./compare-data.ts";
import { type DecoderView, validDecoder } from "./decoder-view.ts";
import { gateMetrics, type MeasurementGate } from "./gate-data.ts";
import {
	type Divisions,
	type MathLabel,
	maxTraces,
	validDivisions,
	validExtras,
} from "./math-traces.ts";
import { intervalUs, maxSamples, type Settings, validate } from "./settings.ts";

export const legacyProfile = "6204BD V1.00/E005 · estimated volts";
export const conversionProfile = "6204BD V1.00/E005 · estimated volts v2";
type Acquisition = {
	profile: typeof conversionProfile | typeof legacyProfile;
	settings: Settings;
	sequence: number;
	usbCompletedMs: number;
};

export interface Frame {
	acquisition?: Acquisition;
	notes?: Annotation[];
	trigger?: {
		channel: number;
		level: number;
		falling: boolean;
		sample: number;
	};
	generator?: Generator;
	name: string;
	channels: number[];
	values: Float64Array[];
	us: number;
	triggered: boolean | null;
	ranges: number[];
	raw?: DataView;
	setup?: string;
}
export const sessionMiB = 8;
export type SavedComparison = ComparisonSettings & {
	frame: Frame;
	mode: "overlay" | "split" | "delta";
	count: number;
	post: number;
};
export interface View {
	decoder?: DecoderView;
	xy?: [string, string];
	comparison?: SavedComparison;
	expression?: string;
	extraMath?: [string, string];
	mathDivisions?: Divisions;
	processing?: unknown;
	reference?: number[][];
	overlay?: { ideal: boolean; difference: boolean };
	first: number;
	span: number;
	cursor: number;
	region?: { start: number; end: number };
	gates?: MeasurementGate[];
	voltage?: {
		channel: number | MathLabel;
		y1: number;
		y2: number;
		locked: boolean;
	};
	shifts: number[];
	math: string;
}

export function demo(): Frame {
	const length = 4096;
	const values = [new Float64Array(length), new Float64Array(length)];
	for (let i = 0; i < length; i++) {
		const angle = ((i - length / 2) * 2 * Math.PI) / 1250;
		values[0][i] = 0.5 * Math.sin(angle + 0.5);
		values[1][i] = Math.sin(angle) >= 0 ? 2 : 0;
	}
	return {
		values,
		name: "Synthetic demo",
		channels: [3, 4],
		us: 0.8,
		ranges: [0.2, 0.5],
		triggered: null,
	};
}

function pack(frame: Frame) {
	return {
		format: "open-hantek/1",
		...frame,
		displayContinuity: undefined,
		values: frame.values.map((v) => Array.from(v)),
		raw: frame.raw
			? Array.from(
					new Uint8Array(
						frame.raw.buffer,
						frame.raw.byteOffset,
						frame.raw.byteLength,
					),
				)
			: undefined,
	};
}
export function serialize(frame: Frame, view: View) {
	const comparison = view.comparison;
	return JSON.stringify({
		...pack(frame),
		view: comparison
			? {
					...view,
					comparison: { ...comparison, frame: pack(comparison.frame) },
				}
			: view,
	});
}

function number(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e9;
}
function channelIds(ids: number[]) {
	return (
		Array.isArray(ids) &&
		ids.length >= 1 &&
		ids.length <= 4 &&
		ids.every(
			(n, i) =>
				Number.isInteger(n) && n >= 1 && n <= 4 && (!i || n > ids[i - 1]),
		)
	);
}
export function validGates(
	gates: unknown,
	size: number,
): gates is MeasurementGate[] {
	if (!Array.isArray(gates) || gates.length > 8) return false;
	for (const gate of gates) {
		if (
			!gate ||
			typeof gate !== "object" ||
			Object.keys(gate).length !== 4 ||
			!(typeof gate.channel === "string"
				? /^(?:CH[1-4]|M[23]?)$/.test(gate.channel)
				: Number.isInteger(gate.channel) &&
					gate.channel >= 1 &&
					gate.channel <= 4) ||
			!Number.isInteger(gate.start) ||
			!Number.isInteger(gate.end) ||
			gate.start < 0 ||
			gate.start >= gate.end ||
			gate.end > size ||
			typeof gate.metric !== "string" ||
			!Object.hasOwn(gateMetrics, gate.metric)
		)
			return false;
	}
	return true;
}
function checkAcquisition(a: Acquisition, frame: Frame) {
	const invalid = new Error(
		"Acquisition metadata does not match the recorded frame.",
	);
	if (
		!a ||
		(a.profile !== conversionProfile && a.profile !== legacyProfile) ||
		!Number.isSafeInteger(a.sequence) ||
		a.sequence < 1 ||
		!Number.isFinite(a.usbCompletedMs) ||
		a.usbCompletedMs < 0 ||
		a.usbCompletedMs > 8.64e15 ||
		!frame.raw
	)
		throw invalid;
	const s = a.settings;
	if (
		!Array.isArray(s?.channels) ||
		(a.profile === conversionProfile && s.legacyScale !== undefined) ||
		s.channels.length !== 4 ||
		s.alternate !== undefined ||
		(s.roll !== undefined && typeof s.roll !== "boolean")
	)
		throw invalid;
	if (a.profile === legacyProfile) s.legacyScale = true;
	validate(s);
	if (s.samples !== frame.values[0].length || intervalUs(s) !== frame.us)
		throw invalid;
	let lane = 0;
	for (const [index, c] of s.channels.entries()) {
		if (!c.enabled) continue;
		if (
			frame.channels[lane] !== index + 1 ||
			frame.ranges[lane] !== c.volts * c.probe
		)
			throw invalid;
		lane++;
	}
	if (lane !== frame.channels.length) throw invalid;
	const t = frame.trigger;
	if (s.roll) {
		if (t || frame.triggered !== null) throw invalid;
	} else if (
		!t ||
		frame.triggered === null ||
		t.channel !== s.source + 1 ||
		t.level !== s.level ||
		t.falling !== s.falling ||
		t.sample !== Math.floor((s.samples * (s.pretrigger ?? 50)) / 100)
	)
		throw invalid;
}
function session(text: string, name: string) {
	const s = JSON.parse(text);
	const frame = unpack(s, name);
	const view: View = s.view;
	if (!view) throw Error("Invalid or unsupported Open Hantek session.");
	if (view.comparison !== undefined) {
		const c = view.comparison;
		if (
			!c ||
			typeof c.frame?.name !== "string" ||
			c.frame.name.length > 512 ||
			"view" in c.frame ||
			!["overlay", "split", "delta"].includes(c.mode) ||
			!["start", "trigger", "rise", "fall"].includes(c.alignment) ||
			!number(c.shiftUs) ||
			!number(c.tolerance) ||
			c.tolerance < 0 ||
			!Number.isInteger(c.count) ||
			c.count < 1 ||
			c.count > 32 ||
			!Number.isInteger(c.post) ||
			c.post < 0 ||
			c.post > 32
		)
			throw Error("Invalid saved comparison.");
		const source = unpack(c.frame, c.frame.name);
		if (!validEnvelope(c.envelope, (source.values[0].length - 1) * source.us))
			throw Error("Invalid saved comparison envelope.");
		if (
			!frame.channels.includes(c.input) ||
			!source.channels.includes(c.reference)
		)
			throw Error("Unavailable saved comparison channel.");
		c.frame = source;
	}
	return { frame, view };
}
function unpack(s: ReturnType<typeof JSON.parse>, name: string): Frame {
	const invalid = new Error("Invalid or unsupported Open Hantek session.");
	if (
		s?.format !== "open-hantek/1" ||
		!channelIds(s.channels) ||
		!number(s.us) ||
		s.us < 0.001 ||
		s.us > 1e5 ||
		!Array.isArray(s.ranges) ||
		s.ranges.length !== s.channels.length ||
		!s.ranges.every((v: number) => number(v) && v >= 1e-9) ||
		!Array.isArray(s.values) ||
		s.values.length !== s.channels.length ||
		![true, false, null].includes(s.triggered)
	)
		throw invalid;
	const size = s.values[0]?.length;
	if (
		!Number.isInteger(size) ||
		size < 2 ||
		size > maxSamples(s.channels.length)
	)
		throw invalid;
	const values = s.values.map((row: unknown[]) => {
		if (
			!Array.isArray(row) ||
			row.length !== size ||
			!row.every((v) => v === null || number(v))
		)
			throw invalid;
		return Float64Array.from(row, (v) => (v === null ? NaN : Number(v)));
	});
	let raw: DataView | undefined;
	if (s.raw !== undefined) {
		if (
			!Array.isArray(s.raw) ||
			s.raw.length !== size * (values.length === 3 ? 4 : values.length) ||
			!s.raw.every((n: number) => Number.isInteger(n) && n >= 0 && n <= 255)
		)
			throw invalid;
		raw = new DataView(Uint8Array.from(s.raw).buffer);
	}
	const view: View = s.view;
	if (s.notes !== undefined && !validNotes(s.notes, size)) throw invalid;
	if ("view" in s) {
		if (
			!view ||
			![view.first, view.span, view.cursor].every(Number.isInteger) ||
			view.span < 2 ||
			view.first < 0 ||
			view.first + view.span > size ||
			view.cursor < view.first ||
			view.cursor >= view.first + view.span ||
			!Array.isArray(view.shifts) ||
			(view.shifts.length !== 5 && view.shifts.length !== maxTraces) ||
			(view.extraMath !== undefined && !validExtras(view.extraMath)) ||
			(view.mathDivisions !== undefined &&
				!validDivisions(view.mathDivisions)) ||
			!view.shifts.every((v) => number(v) && Math.abs(v) <= 1) ||
			typeof view.math !== "string"
		)
			throw invalid;
		if (
			view.expression !== undefined &&
			(typeof view.expression !== "string" || view.expression.length > 4096)
		)
			throw invalid;
		if (
			view.reference !== undefined &&
			(!Array.isArray(view.reference) ||
				view.reference.length !== values.length ||
				!view.reference.every(
					(row) =>
						Array.isArray(row) &&
						row.length === size &&
						row.every((v) => v === null || number(v)),
				))
		)
			throw invalid;
		if (view.decoder !== undefined && !validDecoder(view.decoder))
			throw Error("Invalid session decoder settings.");
		if (view.gates !== undefined && !validGates(view.gates, size))
			throw Error("Invalid session measurement gates.");
		const activeMath = new Set<string>();
		if (view.math) activeMath.add("M");
		if (view.extraMath?.[0]) activeMath.add("M2");
		if (view.extraMath?.[1]) activeMath.add("M3");
		if (
			view.xy !== undefined &&
			(!Array.isArray(view.xy) ||
				view.xy.length !== 2 ||
				!view.xy.every(
					(label) =>
						activeMath.has(label) ||
						s.channels.some((ch: number) => label === `CH${ch}`),
				))
		)
			throw invalid;
		if (view.voltage !== undefined) {
			const v = view.voltage;
			if (
				!v ||
				!(typeof v.channel === "number"
					? s.channels.includes(v.channel)
					: activeMath.has(v.channel)) ||
				!number(v.y1) ||
				!number(v.y2) ||
				typeof v.locked !== "boolean"
			)
				throw invalid;
		}
		if (view.region !== undefined) {
			const r = view.region;
			if (
				!r ||
				!Number.isInteger(r.start) ||
				!Number.isInteger(r.end) ||
				r.start < 0 ||
				r.end > size ||
				r.end <= r.start
			)
				throw invalid;
		}
	}
	if (s.generator !== undefined) {
		if (
			!s.generator ||
			s.channels.length !== 1 ||
			s.generator.loopback !== s.channels[0] ||
			s.triggered !== true
		)
			throw invalid;
		durationMs(s.generator);
	}
	if (
		view?.overlay !== undefined &&
		(!s.generator ||
			typeof view.overlay?.ideal !== "boolean" ||
			typeof view.overlay?.difference !== "boolean")
	)
		throw invalid;
	if (
		s.trigger !== undefined &&
		(!s.trigger ||
			!s.channels.includes(s.trigger.channel) ||
			!number(s.trigger.level) ||
			typeof s.trigger.falling !== "boolean" ||
			!Number.isInteger(s.trigger.sample) ||
			s.trigger.sample < 0 ||
			s.trigger.sample >= size)
	)
		throw invalid;
	const frame: Frame = {
		name,
		trigger: s.trigger,
		notes: s.notes,
		generator: s.generator,
		channels: s.channels,
		us: s.us,
		ranges: s.ranges,
		triggered: s.triggered,
		values,
		raw,
		setup: typeof s.setup === "string" ? s.setup.slice(0, 512) : undefined,
	};
	if (s.acquisition !== undefined) {
		checkAcquisition(s.acquisition, frame);
		frame.acquisition = s.acquisition;
	}
	return frame;
}

export function csvText(frame: Frame, start = 0, end = frame.values[0].length) {
	const out = [
		["time_ns", ...frame.channels.map((ch) => `ch${ch}_volts`)].join(","),
	];
	for (let i = start; i < end; i++)
		out.push(
			[
				Math.round(i * frame.us * 1000),
				...frame.values.map((v) => (Number.isFinite(v[i]) ? v[i] : "")),
			].join(","),
		);
	return out.join("\n");
}

export function load(
	text: string,
	name: string,
): { frame: Frame; view?: View } {
	if (text.trimStart().startsWith("{")) return session(text, name);
	const [header, ...lines] = text.trimEnd().split(/\r?\n/);
	const fields = header.split(",");
	const columns = fields.flatMap((f, i) =>
		/^ch[1-4]_volts$/.test(f) ? [i] : [],
	);
	if (header === "time_ns,adc,volts") columns.push(2);
	const channels = columns.map((i) =>
		fields[i] === "volts" ? 1 : Number(fields[i][2]),
	);
	if (
		fields[0] !== "time_ns" ||
		!channelIds(channels) ||
		lines.length < 2 ||
		lines.length > maxSamples(channels.length)
	)
		throw new Error(
			`Expected 2–${maxSamples(channels.length).toLocaleString("en-US")} evenly spaced rows with time_ns and chN_volts columns.`,
		);
	const values = columns.map(() => new Float64Array(lines.length));
	let origin = 0,
		step = 0;
	for (const [i, line] of lines.entries()) {
		const row = line.split(",");
		const t = Number(row[0]);
		if (i === 0) origin = t;
		if (i === 1) step = t - origin;
		if (
			row.length !== fields.length ||
			!row[0].trim() ||
			!Number.isSafeInteger(t) ||
			t !== origin + step * i ||
			(i > 0 && (step < 1 || step > 1e8))
		)
			throw new Error(`Invalid sample timing at row ${i + 2}.`);
		for (const [c, col] of columns.entries()) {
			const v = Number(row[col]);
			if (!number(v)) throw new Error(`Invalid voltage at row ${i + 2}.`);
			values[c][i] = row[col].trim() ? v : NaN;
		}
	}
	const ranges = values.map((v) => {
		let peak = 0;
		for (const sample of v)
			if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample));
		return Math.max(0.002, peak / 5);
	});
	return {
		frame: { name, channels, values, ranges, us: step / 1000, triggered: null },
	};
}
