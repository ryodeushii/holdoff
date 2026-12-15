import type { VisitHistory } from "./audit.ts";
import { type Frame, load, sessionMiB } from "./record.ts";
import { adcMode } from "./settings.ts";
import type { SwitchRun, SwitchTrace } from "./switch-types.ts";

const maxTraces = 128;
const maxSamples = 8_388_608;
const sampleBytes = Float64Array.BYTES_PER_ELEMENT;
const maxManifest = 256 * 1024;
const maxSessionBytes = sessionMiB * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
// V1: magic, uint32 LE manifest length, 32 SHA-256 bytes, UTF-8 JSON, then float64 LE arrays.
const magic = encoder.encode("SWLAB001");
const hashOffset = magic.length + 4;
const prefixBytes = hashOffset + 32;
const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
const names = new Intl.Collator("en", { numeric: true });

type RunMetadata = Omit<SwitchRun, "traces">;
type TraceDetails = Pick<
	SwitchTrace,
	"us" | "probe" | "trigger" | "triggered" | "clipped" | "voltsPerCode"
>;
type Entry = TraceDetails & {
	samples: number;
	sha256: string;
	occurrence: number;
};
const textFields = [
	"maker",
	"model",
	"specimen",
	"run",
	"method",
	"switchType",
] as const;
const runKeys: readonly string[] = [
	...textFields,
	"supplyV",
	"pullupOhms",
	"channel",
	"activeLow",
];
const entryKeys = [
	"samples",
	"us",
	"probe",
	"trigger",
	"triggered",
	"clipped",
	"voltsPerCode",
	"sha256",
	"occurrence",
];

function invalid(detail: string): never {
	throw new Error(`Invalid SwitchLab run: ${detail}.`);
}

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		invalid("expected an object");
	return value as Record<string, unknown>;
}

function integer(value: unknown, min: number, max: number): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= min &&
		value <= max
	);
}

function numberIn(value: unknown, min: number, max: number): value is number {
	return typeof value === "number" && value >= min && value <= max;
}

function metadata(value: Record<string, unknown>): RunMetadata {
	const {
		maker,
		model,
		specimen,
		run,
		method,
		switchType,
		supplyV,
		pullupOhms,
		channel,
		activeLow,
	} = value;
	if (
		!textFields.every(
			(field) => typeof value[field] === "string" && value[field].length <= 256,
		) ||
		(supplyV !== null && !numberIn(supplyV, 0, 1e9)) ||
		(pullupOhms !== null && (!numberIn(pullupOhms, 0, 1e9) || !pullupOhms)) ||
		!integer(channel, 1, 4) ||
		typeof activeLow !== "boolean"
	)
		invalid("invalid run metadata");
	return {
		maker: maker as string,
		model: model as string,
		specimen: specimen as string,
		run: run as string,
		method: method as string,
		switchType: switchType as string,
		supplyV,
		pullupOhms,
		channel,
		activeLow,
	};
}

function details(
	value: Record<string, unknown>,
	samples: number,
): TraceDetails {
	const { us, probe, trigger, triggered, clipped, voltsPerCode } = value;
	if (
		!numberIn(us, 0.001, 1e5) ||
		(probe !== undefined && (!numberIn(probe, 0, 1e6) || !probe)) ||
		(trigger !== undefined && !integer(trigger, 0, samples - 1)) ||
		(triggered !== undefined && typeof triggered !== "boolean") ||
		(clipped !== undefined && typeof clipped !== "boolean") ||
		(voltsPerCode !== undefined &&
			(!numberIn(voltsPerCode, 0, 1e9) || !voltsPerCode))
	)
		invalid("invalid trace timing or acquisition metadata");
	return {
		us,
		...(probe !== undefined && { probe }),
		...(trigger !== undefined && { trigger }),
		...(triggered !== undefined && { triggered }),
		...(clipped !== undefined && { clipped }),
		...(voltsPerCode !== undefined && { voltsPerCode }),
	};
}

function checkTraceCount(count: number) {
	if (count > maxTraces) invalid(`more than ${maxTraces} traces`);
}

function countSamples(total: number, count: unknown) {
	if (!integer(count, 2, maxSamples) || total + count > maxSamples)
		invalid(
			`invalid sample count (limit ${maxSamples.toLocaleString("en-US")})`,
		);
	return total + count;
}

function checkVoltages(values: Float64Array) {
	let observed = false;
	for (const v of values) {
		if (Number.isFinite(v)) observed = true;
		else if (!Number.isNaN(v))
			invalid("trace contains a non-finite voltage other than a gap");
	}
	if (!observed) invalid("trace has no observed voltages");
}

function swapEndian(bytes: Uint8Array<ArrayBuffer>) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let offset = 0; offset < bytes.length; offset += sampleBytes)
		view.setBigUint64(offset, view.getBigUint64(offset, true), false);
}

function packVoltages(values: Float64Array): Uint8Array<ArrayBuffer> {
	if (littleEndian && values.buffer instanceof ArrayBuffer)
		return new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
	const bytes = new Uint8Array(
		new Uint8Array(values.buffer, values.byteOffset, values.byteLength),
	);
	if (!littleEndian) swapEndian(bytes);
	return bytes;
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function hex(bytes: Uint8Array) {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
}

async function fingerprint(
	channel: number,
	sha256: string,
	{ us, probe, trigger, triggered, clipped, voltsPerCode }: TraceDetails,
) {
	return hex(
		await digest(
			encoder.encode(
				JSON.stringify([
					channel,
					sha256,
					us,
					probe,
					trigger,
					triggered,
					clipped,
					voltsPerCode,
				]),
			),
		),
	);
}

function traceId(key: string, occurrence: number) {
	return `${key}:${occurrence}`;
}

function selectedTrace(frame: Frame, lane: number, channel: number) {
	const values = frame.values[lane];
	const { raw, acquisition } = frame;
	const stride = frame.channels.length === 3 ? 4 : frame.channels.length;
	let clipped: boolean | undefined;
	if (raw?.byteLength === values.length * stride) {
		clipped = false;
		const offset = stride === 4 ? channel - 1 : lane;
		for (let i = 0; i < values.length; i++) {
			if (!Number.isFinite(values[i])) continue;
			const code = raw.getUint8(i * stride + offset);
			if (code <= 1 || code >= 254) {
				clipped = true;
				break;
			}
		}
	}
	const settings = acquisition?.settings;
	const input = settings?.channels[channel - 1];
	const probe = input?.probe;
	return {
		values,
		...details(
			{
				us: frame.us,
				probe,
				trigger: frame.trigger?.sample,
				triggered: frame.triggered ?? undefined,
				clipped,
				voltsPerCode:
					settings && input
						? (input.volts * input.probe) / adcMode(settings.timeUs).counts
						: undefined,
			},
			values.length,
		),
	};
}

type SourceTrace = Omit<SwitchTrace, "id" | "review">;

function group(channel: number) {
	if (!integer(channel, 1, 4))
		invalid("choose a physical channel from CH1 to CH4");
	const sources: SourceTrace[] = [];
	let sampleCount = 0;
	return {
		add(frame: Frame) {
			checkTraceCount(sources.length + 1);
			const lane = frame.channels.indexOf(channel);
			if (lane < 0) invalid(`source does not contain CH${channel}`);
			const values = frame.values[lane];
			sampleCount = countSamples(sampleCount, values.length);
			checkVoltages(values);
			sources.push(selectedTrace(frame, lane, channel));
		},
		async finish(rejectDuplicates: boolean): Promise<SwitchRun> {
			if (!sources.length) invalid("no source traces");
			const traces: SwitchTrace[] = [];
			const counts = new Map<string, number>();
			for (const trace of sources) {
				const checksum = hex(await digest(packVoltages(trace.values)));
				const key = await fingerprint(channel, checksum, trace);
				const occurrence = (counts.get(key) ?? 0) + 1;
				if (rejectDuplicates && occurrence > 1)
					invalid("duplicate session trace");
				counts.set(key, occurrence);
				traces.push({
					...trace,
					id: traceId(key, occurrence),
					review: "pending",
				});
			}
			return {
				maker: "",
				model: "",
				specimen: "",
				run: "",
				method: "",
				switchType: "",
				supplyV: null,
				pullupOhms: null,
				channel,
				activeLow: true,
				traces,
			};
		},
	};
}

export async function framesRun(
	frames: VisitHistory | AsyncIterable<Frame>,
	channel: number,
): Promise<SwitchRun> {
	const run = group(channel);
	if (typeof frames === "function") {
		const complete = await frames(
			(frame) => {
				run.add(frame);
				return true;
			},
			() => {},
		);
		if (!complete) invalid("history changed before all frames were read");
	} else {
		for await (const frame of frames) run.add(frame);
	}
	return run.finish(false);
}

export async function readRun(
	files: readonly File[],
	channel: number,
): Promise<SwitchRun> {
	if (!files.length) invalid("choose a session group or a portable run");
	checkTraceCount(files.length);
	const portable = files.find((file) => /\.switchlab$/i.test(file.name));
	if (portable) {
		if (files.length !== 1)
			invalid("choose a single .switchlab file by itself");
		return decodeRun(portable);
	}
	const run = group(channel);
	const available = new Set<string>();
	for (const file of files) {
		const key = file.name.normalize().toLowerCase();
		if (available.has(key)) invalid("duplicate session filename");
		available.add(key);
		if (file.size > maxSessionBytes)
			invalid(`each session or CSV must be at most ${sessionMiB} MiB`);
	}
	const sorted = [...files].sort(
		(a, b) => names.compare(a.name, b.name) || (a.name < b.name ? -1 : 1),
	);
	for (const [index, file] of sorted.entries()) {
		let frame: Frame;
		try {
			({ frame } = load(await file.text(), ""));
		} catch (error) {
			const reason =
				error instanceof SyntaxError
					? "invalid JSON"
					: error instanceof Error
						? error.message
						: "read failed";
			throw new Error(`SwitchLab session ${index + 1}: ${reason}`);
		}
		run.add(frame);
	}
	return run.finish(true);
}

export async function encodeRun(run: SwitchRun): Promise<Blob> {
	const info = metadata(run);
	checkTraceCount(run.traces.length);
	const accepted = run.traces.filter((trace) => trace.review === "accepted");
	if (!accepted.length) invalid("no accepted traces to export");
	const reserved = new Set(accepted.map((trace) => trace.id));
	if (reserved.size !== accepted.length) invalid("duplicate trace ID");
	const entries: Entry[] = [];
	const payloads: Blob[] = [];
	let total = 0;
	for (const trace of accepted) {
		const { values } = trace;
		if (!(values instanceof Float64Array))
			invalid("expected float64 sample arrays");
		const samples = values.length;
		total = countSamples(total, samples);
		checkVoltages(values);
		const acquisition = details(trace, samples);
		const bytes = packVoltages(values);
		payloads.push(new Blob([bytes]));
		const sha256 = hex(await digest(bytes));
		const key = await fingerprint(info.channel, sha256, acquisition);
		// Preserve generated IDs for a reviewed subset without storing arbitrary IDs as text.
		const suffix = trace.id.startsWith(`${key}:`)
			? Number(trace.id.slice(key.length + 1))
			: 0;
		let occurrence = suffix;
		if (!integer(suffix, 1, maxTraces) || trace.id !== traceId(key, suffix)) {
			occurrence = 1;
			while (reserved.has(traceId(key, occurrence))) occurrence++;
			reserved.add(traceId(key, occurrence));
		}
		entries.push({ ...acquisition, samples, sha256, occurrence });
	}
	const manifest = encoder.encode(
		JSON.stringify({ run: info, traces: entries }),
	);
	const prefix = new Uint8Array(prefixBytes);
	prefix.set(magic);
	new DataView(prefix.buffer).setUint32(
		magic.length,
		manifest.byteLength,
		true,
	);
	prefix.set(await digest(manifest), hashOffset);
	return new Blob([prefix, manifest, ...payloads], {
		type: "application/octet-stream",
	});
}

function parseManifest(bytes: Uint8Array<ArrayBuffer>, payloadBytes: number) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(decoder.decode(bytes));
	} catch {
		invalid("manifest is not valid UTF-8 JSON");
	}
	const manifest = object(parsed);
	if (
		Object.keys(manifest).length !== 2 ||
		!Array.isArray(manifest.traces) ||
		!manifest.traces.length
	)
		invalid("invalid manifest or empty trace list");
	checkTraceCount(manifest.traces.length);
	const stored = object(manifest.run);
	if (Object.keys(stored).some((key) => !runKeys.includes(key)))
		invalid("unknown run metadata");
	const run = metadata(stored);
	let total = 0;
	const entries = manifest.traces.map((value): Entry => {
		const entry = object(value);
		const { samples, sha256, occurrence } = entry;
		if (
			Object.keys(entry).some((key) => !entryKeys.includes(key)) ||
			!integer(samples, 2, maxSamples) ||
			typeof sha256 !== "string" ||
			!/^[0-9a-f]{64}$/.test(sha256) ||
			!integer(occurrence, 1, maxTraces)
		)
			invalid("invalid trace manifest entry");
		total = countSamples(total, samples);
		return { ...details(entry, samples), samples, sha256, occurrence };
	});
	if (payloadBytes !== total * sampleBytes)
		invalid("sample data length does not match the manifest");
	return { run, entries };
}

async function decodeRun(file: Blob): Promise<SwitchRun> {
	if (
		file.size < prefixBytes ||
		file.size > prefixBytes + maxManifest + maxSamples * sampleBytes
	)
		invalid("file length is out of bounds");
	const prefix = new Uint8Array(await file.slice(0, prefixBytes).arrayBuffer());
	if (!magic.every((byte, i) => byte === prefix[i]))
		invalid("unsupported format or version");
	const length = new DataView(prefix.buffer).getUint32(magic.length, true);
	let offset = prefixBytes + length;
	if (!length || length > maxManifest || offset > file.size)
		invalid("manifest length is out of bounds");
	const manifest = new Uint8Array(
		await file.slice(prefixBytes, offset).arrayBuffer(),
	);
	const checksum = await digest(manifest);
	if (!checksum.every((byte, i) => byte === prefix[hashOffset + i]))
		invalid("manifest checksum does not match");
	const { run, entries } = parseManifest(manifest, file.size - offset);
	const traces: SwitchTrace[] = [];
	const ids = new Set<string>();
	for (const { samples, sha256, occurrence, ...acquisition } of entries) {
		const end = offset + samples * sampleBytes;
		const buffer = await file.slice(offset, end).arrayBuffer();
		offset = end;
		const bytes = new Uint8Array(buffer);
		if (hex(await digest(bytes)) !== sha256)
			invalid("voltage checksum does not match");
		if (!littleEndian) swapEndian(bytes);
		const values = new Float64Array(buffer);
		checkVoltages(values);
		const id = traceId(
			await fingerprint(run.channel, sha256, acquisition),
			occurrence,
		);
		if (ids.has(id)) invalid("duplicate trace ID");
		ids.add(id);
		traces.push({ ...acquisition, id, values, review: "accepted" });
	}
	return { ...run, traces };
}
