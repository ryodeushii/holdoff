import type { EventMarker, Investigation } from "./event-capture.ts";
import { failureLimit } from "./failure-quota.ts";
import { MiB, type RawRecord } from "./history.ts";
import {
	type RecordingTiming,
	recordingStopLabel,
	validRecordingSeconds,
} from "./recording-duration.ts";
import { captureLayout, type Settings, validate } from "./settings.ts";

export type RecordingInfo = {
	faults?: { index: number; sample: number }[];
	investigation?: Investigation;
	hasInspection?: true;
	timing?: RecordingTiming;
	id: string;
	started: number;
	count: number;
	bytes: number;
	complete: boolean;
};

// One conversion applies to the initial settings and every frame. Missing
// versions predate this field and use the historical ADC scale.
const legacyConversion = 1;
const currentConversion = 2;
type ConversionVersion = typeof legacyConversion | typeof currentConversion;

type Recording = RecordingInfo & {
	conversionVersion?: ConversionVersion;
	settings: Settings;
	lastSequence?: number;
};
type StoredInspection = { id: string; inspection: string };
type FrameEvent = Omit<EventMarker, "index">;

function recordingInfo({
	id,
	started,
	count,
	bytes,
	complete,
	faults,
	investigation,
	timing,
	hasInspection,
}: Recording): RecordingInfo {
	return {
		...(faults && { faults }),
		...(investigation && { investigation }),
		...(hasInspection && { hasInspection }),
		...(timing && { timing }),
		id,
		started,
		count,
		bytes,
		complete,
	};
}

type StoredFrame = Pick<RawRecord, "time" | "sequence" | "triggered"> & {
	raw: ArrayBuffer;
	settings?: Settings;
	// Read older recordings without rewriting their frames.
	edge?: Pick<Settings, "source" | "level" | "falling">;
};

function appliedSettings(entry: Recording, item: StoredFrame): Settings {
	if (item.settings) return item.settings;
	return item.edge
		? { ...entry.settings, ...item.edge, alternate: undefined }
		: entry.settings;
}

function supportedConversion(
	version: unknown,
): version is ConversionVersion | undefined {
	return (
		version === undefined ||
		version === legacyConversion ||
		version === currentConversion
	);
}

function storedConversion({ conversionVersion }: Recording): ConversionVersion {
	if (!supportedConversion(conversionVersion))
		throw new Error("Unsupported recording conversion version.");
	return conversionVersion ?? legacyConversion;
}

function replaySettings(
	settings: Settings,
	version: ConversionVersion,
): Settings {
	return version === legacyConversion
		? { ...settings, legacyScale: true }
		: settings;
}

function checkLiveSettings(settings: Settings, initial?: Settings) {
	if (settings.legacyScale !== undefined)
		throw new Error("Legacy voltage conversion is only available for replay.");
	if (
		settings.calibration !== undefined &&
		settings.calibration !== initial?.calibration
	)
		validate(settings);
}

const recordings = "recordings";
const frames = "frames";
// Keep the immutable test out of per-frame reads and writes.
const inspections = "inspections";
const frameStores = [recordings, frames];
const recordingStores = [recordings, inspections];
const archiveStores = [recordings, frames, inspections];
const maxInspectionBytes = 8 * MiB;
const directFileOptions = {
	keepExistingData: false,
	mode: "exclusive",
} as const;
let connection: Promise<IDBDatabase> | undefined;

async function connect(): Promise<IDBDatabase> {
	if (!globalThis.indexedDB)
		throw new Error(
			"IndexedDB is unavailable. Disk recording is not supported.",
		);
	const request = indexedDB.open("open-hantek-recordings", 2);
	const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
	let blocked = false;
	request.onblocked = () => {
		blocked = true;
		reject(
			new Error(
				"Disk storage is blocked by another tab. Close that tab and retry.",
			),
		);
	};
	request.onupgradeneeded = ({ oldVersion }) => {
		const db = request.result;
		if (oldVersion < 1) {
			db.createObjectStore(recordings, { keyPath: "id" });
			db.createObjectStore(frames);
		}
		if (oldVersion < 2) db.createObjectStore(inspections, { keyPath: "id" });
	};
	request.onerror = () => reject(request.error);
	request.onsuccess = () => {
		const db = request.result;
		if (blocked) db.close();
		else resolve(db);
	};
	return promise;
}

function openDatabase(): Promise<IDBDatabase> {
	if (connection) return connection;
	const opening = connect();
	connection = opening;
	function release() {
		if (connection === opening) connection = undefined;
	}
	void opening.then((db) => {
		db.onclose = release;
		db.onversionchange = () => {
			db.close();
			release();
		};
	}, release);
	return opening;
}

type AfterRequest = <T>(
	request: IDBRequest<T>,
	next: (value: T) => void,
) => void;

async function transact<T = void>(
	stores: string | string[],
	mode: "readonly" | "readwrite",
	run: (
		tx: IDBTransaction,
		after: AfterRequest,
		result: (value: T) => void,
	) => void,
): Promise<T> {
	const db = await openDatabase();
	const tx = db.transaction(stores, mode, { durability: "strict" });
	const { promise, resolve, reject } = Promise.withResolvers<T>();
	let value: T;
	let failure: unknown;
	tx.oncomplete = () => resolve(value);
	tx.onabort = () =>
		reject(
			failure ?? tx.error ?? new Error("Disk storage transaction aborted."),
		);
	function abort(error: unknown) {
		failure = error;
		tx.abort();
	}
	// Run dependent requests in the success handler while the transaction is active.
	function after<R>(request: IDBRequest<R>, next: (result: R) => void) {
		request.onsuccess = () => {
			try {
				next(request.result);
			} catch (error) {
				abort(error);
			}
		};
	}
	try {
		run(tx, after, (result) => {
			value = result;
		});
	} catch (error) {
		abort(error);
	}
	return promise;
}

function addRecording(
	tx: IDBTransaction,
	entry: Recording,
	inspection: string | undefined,
) {
	if (inspection !== undefined) entry.hasInspection = true;
	const request = tx.objectStore(recordings).add(entry);
	if (inspection !== undefined)
		tx.objectStore(inspections).add({ id: entry.id, inspection });
	return request;
}

function inspectionFits(text: string): boolean {
	if (text.length <= maxInspectionBytes / 3) return true;
	return (
		text.length <= maxInspectionBytes &&
		new Blob([text]).size <= maxInspectionBytes
	);
}

export async function createRecording(
	settings: Settings,
	maxBytes: number,
	investigation?: Investigation,
	destination?: FileSystemFileHandle,
	inspection?: string,
): Promise<{
	append(
		frame: RawRecord,
		failureSample?: number,
		events?: readonly FrameEvent[],
	): Promise<void>;
	finish(timing?: RecordingTiming): Promise<void>;
	saveFile(): Promise<void>;
	abortFile(): Promise<void>;
	info(): RecordingInfo;
}> {
	if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
		throw new RangeError(
			"Disk recording size limit must be a positive whole number of bytes.",
		);
	if (inspection !== undefined) {
		if (typeof inspection !== "string")
			throw new TypeError("Recording inspection must be a string.");
		if (!inspectionFits(inspection))
			throw new RangeError(
				"Recording inspection exceeds the 8 MiB UTF-8 limit.",
			);
	}
	checkLiveSettings(settings);
	const portable = !!(investigation || destination);
	const sizeLimit = portable ? Math.min(maxBytes, maxPayload) : maxBytes;
	const id = crypto.randomUUID();
	let committed: Recording = {
		id,
		started: Date.now(),
		count: 0,
		bytes: 0,
		complete: false,
		conversionVersion: currentConversion,
		settings,
	};
	if (investigation !== undefined) {
		const { count, before, after, description, settings } = investigation;
		const seed = { count, before, after, description, settings };
		if (!validInvestigationPlan(seed))
			throw new Error("Invalid investigation plan.");
		committed.investigation = { ...seed, markers: [], gaps: [] };
	}
	const contents = destination && archiveContents(settings, currentConversion);
	let writable = destination
		? await destination.createWritable(directFileOptions)
		: undefined;
	function detachFile() {
		const stream = writable;
		writable = undefined;
		return stream;
	}
	try {
		await transact(
			inspection === undefined ? recordings : recordingStores,
			"readwrite",
			(tx) => {
				addRecording(tx, committed, inspection);
			},
		);
	} catch (error) {
		await abortWritable(writable);
		throw error;
	}

	let failed = false;
	let pendingAppend: Promise<void> | undefined;
	let finishing = false;
	async function update(
		stores: string | string[],
		change: (entry: Recording, tx: IDBTransaction) => void,
		allowFailed = false,
	): Promise<void> {
		committed = await transact<Recording>(
			stores,
			"readwrite",
			(tx, after, result) => {
				const store = tx.objectStore(recordings);
				after(store.get(id), (entry: Recording | undefined) => {
					if (!entry) throw new Error("Disk recording was deleted.");
					if (
						!allowFailed &&
						(failed || entry.timing?.stopReason === "failure")
					)
						throw new Error("Disk recording failed and remains incomplete.");
					change(entry, tx);
					store.put(entry);
					result(entry);
				});
			},
		);
	}
	async function appendFrame(
		{ raw, triggered, time, sequence, settings: applied }: RawRecord,
		failureSample: number | undefined,
		events: readonly FrameEvent[] | undefined,
	) {
		const stream = writable;
		let item!: StoredFrame;
		try {
			if (applied !== settings) checkLiveSettings(applied, settings);
			await update(frameStores, (entry, tx) => {
				const { buffer, byteOffset, byteLength } = raw;
				const investigation = entry.investigation;
				if (
					byteLength > sizeLimit - entry.bytes ||
					(portable && entry.count >= archiveLimitFrames)
				)
					throw new Error("Disk recording size limit reached.");
				if (investigation) {
					const previous = entry.lastSequence ?? 0;
					if (!Number.isSafeInteger(sequence) || sequence <= previous)
						throw new Error("Invalid investigation frame sequence.");
					const skipped = sequence - previous - 1;
					if (skipped > 0)
						investigation.gaps.push({ index: entry.count, skipped });
					entry.lastSequence = sequence;
				}
				if (events?.length) {
					if (!investigation)
						throw new Error("Event markers require an investigation.");
					const { markers, count } = investigation;
					if (events.length > count - markers.length)
						throw new Error("Investigation event limit reached.");
					let previousStart = 0;
					for (const event of events) {
						if (!validEvent(event, applied.samples, previousStart))
							throw new Error("Invalid event marker.");
						const { start, end, detail } = event;
						markers.push({ index: entry.count, start, end, detail });
						previousStart = start;
					}
				}
				// Cloning a DataView directly would also store bytes outside the view.
				const payload =
					buffer instanceof ArrayBuffer &&
					byteOffset === 0 &&
					byteLength === buffer.byteLength
						? buffer
						: new Uint8Array(buffer, byteOffset, byteLength).slice().buffer;
				item = { raw: payload, triggered, time, sequence };
				if (settings.alternate && applied.alternate) {
					const { alternate: _alternate, ...edgeSettings } = applied;
					item.settings = edgeSettings;
				} else if (applied !== settings) {
					item.settings = applied;
				}
				if (failureSample !== undefined) {
					entry.faults ??= [];
					const faults = entry.faults;
					if (
						faults.length >= failureLimit ||
						!Number.isInteger(failureSample) ||
						failureSample < 0 ||
						failureSample >= applied.samples
					)
						throw new Error("Invalid mask failure marker.");
					faults.push({ index: entry.count, sample: failureSample });
				}
				tx.objectStore(frames).add(item, [id, entry.count]);
				entry.count++;
				entry.bytes += byteLength;
			});
			if (contents && stream) {
				contents.append(committed, item);
				await stream.write({
					type: "write",
					position:
						prefixBytes + maxMetadata + committed.bytes - item.raw.byteLength,
					data: item.raw,
				});
			}
		} catch (error) {
			failed = true;
			await abortWritable(detachFile());
			throw error;
		}
	}
	return {
		info() {
			return structuredClone(recordingInfo(committed));
		},
		async abortFile() {
			const stream = detachFile();
			if (!stream) return;
			// The in-flight append owns its stream until both writes settle.
			await pendingAppend?.catch(() => {});
			await abortWritable(stream);
		},
		async saveFile() {
			if (!contents || !writable || !committed.complete)
				throw new Error("No completed file recording is ready to save.");
			const stream = writable;
			writable = undefined;
			try {
				const header = contents.encode(committed, committed.bytes, inspection);
				await stream.write({
					type: "write",
					position: 0,
					data: archivePrefix(maxMetadata),
				});
				await stream.write(header);
				// The v1 header ends at the reserved payload offset. JSON allows
				// trailing spaces, so this needs no raw-data rewrite at stop.
				const paddingBytes = maxMetadata - header.byteLength;
				if (paddingBytes) {
					const spaces = new Uint8Array(Math.min(64 * 1024, paddingBytes)).fill(
						0x20,
					);
					for (let left = paddingBytes; left > 0; left -= spaces.byteLength)
						await stream.write(
							left < spaces.byteLength ? spaces.subarray(0, left) : spaces,
						);
				}
				await stream.close();
			} catch (error) {
				await abortWritable(stream);
				throw error;
			}
		},
		async append(frame, failureSample, events) {
			if (finishing) throw new Error("Disk recording finalization is pending.");
			if (pendingAppend) throw new Error("A disk recording append is pending.");
			if (committed.complete)
				throw new Error("Disk recording is already complete.");
			// Reject overlap rather than buffering frames behind a slow destination.
			pendingAppend = appendFrame(frame, failureSample, events);
			try {
				await pendingAppend;
			} finally {
				pendingAppend = undefined;
			}
		},
		async finish(timing) {
			if (finishing) throw new Error("Disk recording finalization is pending.");
			if (committed.complete)
				throw new Error("Disk recording is already complete.");
			finishing = true;
			try {
				// A rejected append is reported to its caller. Finalize only after
				// its commit or abort has fixed the length of the saved prefix.
				await pendingAppend?.catch(() => {});
				const interrupted = timing?.stopReason === "failure";
				if (interrupted) await abortWritable(detachFile());
				await update(
					recordings,
					(entry) => {
						if (timing) entry.timing = timing;
						entry.complete = !interrupted;
					},
					interrupted,
				);
			} finally {
				finishing = false;
			}
		},
	};
}

export function listRecordings(): Promise<RecordingInfo[]> {
	return transact<RecordingInfo[]>(
		recordings,
		"readonly",
		(tx, after, result) => {
			after(tx.objectStore(recordings).getAll(), (entries: Recording[]) => {
				result(
					entries.map(recordingInfo).sort((a, b) => b.started - a.started),
				);
			});
		},
	);
}

// Keep large references out of History listings and per-frame reads.
export function readInspection(id: string): Promise<string> {
	return transact<string>(inspections, "readonly", (tx, after, result) => {
		after(
			tx.objectStore(inspections).get(id),
			(row: StoredInspection | undefined) => {
				if (!row) throw Error("Recording test not found.");
				result(row.inspection);
			},
		);
	});
}

export async function readRecord(
	id: string,
	index: number,
): Promise<RawRecord> {
	if (!Number.isSafeInteger(index) || index < 0)
		throw new RangeError("Recording index must be a nonnegative whole number.");
	return transact<RawRecord>(frameStores, "readonly", (tx, after, result) => {
		after(
			tx.objectStore(recordings).get(id),
			(entry: Recording | undefined) => {
				if (!entry || index >= entry.count)
					throw new Error("Disk recording frame not found.");
				const conversionVersion = storedConversion(entry);
				after(
					tx.objectStore(frames).get([id, index]),
					(item: StoredFrame | undefined) => {
						if (!item) throw new Error("Disk recording frame not found.");
						const { raw, time, sequence, triggered } = item;
						result({
							raw: new DataView(raw),
							time,
							sequence,
							triggered,
							settings: replaySettings(
								appliedSettings(entry, item),
								conversionVersion,
							),
						});
					},
				);
			},
		);
	});
}

export const archiveLimitMiB = 128;
const maxPayload = archiveLimitMiB * MiB;
export const archiveLimitMetadataMiB = 8;
const maxMetadata = archiveLimitMetadataMiB * MiB;
export const archiveLimitFrames = 32768;
const maxEvents = 128;
const maxContextFrames = 128;
const maxInvestigationText = 4096;
const maxInvestigationSettings = 65536;

// V1: eight magic bytes, a little-endian uint32 JSON length, UTF-8 metadata,
// then contiguous ADC payloads in frame order. IDs are local, not portable.
const archiveMagic = new TextEncoder().encode("OHREC001");
const prefixBytes = archiveMagic.length + 4;
type ArchiveFrame = Pick<RawRecord, "time" | "sequence" | "triggered"> & {
	settings: number;
	bytes: number;
};
type Archive = Pick<RecordingInfo, "faults" | "investigation" | "timing"> & {
	conversionVersion?: ConversionVersion;
	inspection?: string;
	started: number;
	complete: boolean;
	settings: Settings[]; // entry zero is the acquisition's initial settings
	frames: ArchiveFrame[];
};

const frameFields = ["time", "sequence", "triggered", "settings", "bytes"];
const investigationFields = [
	"count",
	"before",
	"after",
	"description",
	"settings",
	"markers",
	"gaps",
];
const markerFields = ["index", "start", "end", "detail"];
const gapFields = ["index", "skipped"];
const settingsFields = [
	"channels",
	"timeUs",
	"samples",
	"source",
	"level",
	"falling",
	"auto",
	"pretrigger",
	"mode",
	"roll",
	"alternate",
	"calibration",
];
const channelFields = [
	"enabled",
	"volts",
	"ac",
	"probe",
	"position",
	"bandwidth",
];

function invalidArchive(detail: string): never {
	throw new Error(`Invalid recording archive: ${detail}`);
}

function fields(
	value: unknown,
	allowed: readonly string[],
): value is Record<string, unknown> {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).every((key) => allowed.includes(key))
	);
}

function checkSettings(
	value: unknown,
	version: ConversionVersion,
): asserts value is Settings {
	if (
		!fields(value, settingsFields) ||
		!Array.isArray(value.channels) ||
		value.channels.length !== 4 ||
		!value.channels.every((ch) => fields(ch, channelFields)) ||
		(value.roll !== undefined && typeof value.roll !== "boolean") ||
		(value.pretrigger !== undefined && typeof value.pretrigger !== "number") ||
		(value.alternate !== undefined &&
			!fields(value.alternate, ["source", "level", "falling"]))
	)
		invalidArchive("invalid acquisition settings.");

	if (value.mode !== undefined) {
		const mode = value.mode;
		if (
			!(
				fields(mode, ["kind", "relation", "widthNs"]) && mode.kind === "pulse"
			) &&
			!(
				fields(mode, ["kind", "standard", "sync", "line"]) &&
				mode.kind === "video" &&
				Number.isInteger(mode.line)
			)
		)
			invalidArchive("invalid trigger mode.");
	}
	try {
		validate(replaySettings(value as Settings, version));
	} catch (error) {
		invalidArchive(`invalid acquisition settings. ${String(error)}`);
	}
}

function validTime(value: unknown): value is number {
	return typeof value === "number" && value >= 0 && value <= 8.64e15;
}

function wholeInRange(
	value: unknown,
	min: number,
	max: number,
): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= min &&
		value <= max
	);
}

function validInvestigationPlan(
	value: Record<string, unknown>,
): value is Record<string, unknown> & Omit<Investigation, "markers" | "gaps"> {
	if (
		!wholeInRange(value.count, 1, maxEvents) ||
		!wholeInRange(value.before, 0, maxContextFrames) ||
		!wholeInRange(value.after, 0, maxContextFrames) ||
		typeof value.description !== "string" ||
		value.description.length > maxInvestigationText ||
		typeof value.settings !== "string" ||
		value.settings.length > maxInvestigationSettings
	)
		return false;
	try {
		JSON.parse(value.settings);
		return true;
	} catch {
		return false;
	}
}

function validEvent(
	event: Record<string, unknown>,
	samples: number,
	previousStart: number,
): event is FrameEvent {
	return (
		wholeInRange(event.start, previousStart, samples - 1) &&
		wholeInRange(event.end, event.start + 1, samples) &&
		typeof event.detail === "string" &&
		event.detail.length <= maxInvestigationText
	);
}

function checkInvestigation(
	value: unknown,
	entries: ArchiveFrame[],
	settings: Settings[],
): void {
	if (
		!fields(value, investigationFields) ||
		!validInvestigationPlan(value) ||
		!Array.isArray(value.markers) ||
		!Array.isArray(value.gaps) ||
		value.markers.length > value.count ||
		value.gaps.length > entries.length
	)
		invalidArchive("invalid investigation metadata.");

	let lastIndex = 0;
	let lastStart = 0;
	for (const marker of value.markers) {
		if (!fields(marker, markerFields)) invalidArchive("invalid event marker.");
		const { index } = marker;
		if (
			!wholeInRange(index, lastIndex, entries.length - 1) ||
			!validEvent(
				marker,
				settings[entries[index].settings].samples,
				index === lastIndex ? lastStart : 0,
			)
		)
			invalidArchive("invalid event marker.");
		lastIndex = index;
		lastStart = marker.start;
	}

	let gapIndex = 0;
	let previous = 0;
	for (let index = 0; index < entries.length; index++) {
		const { sequence } = entries[index];
		const skipped = sequence - previous - 1;
		previous = sequence;
		if (skipped === 0) continue;
		const gap: unknown = value.gaps[gapIndex++];
		if (
			!fields(gap, gapFields) ||
			gap.index !== index ||
			gap.skipped !== skipped
		)
			invalidArchive("invalid investigation gap.");
	}
	if (gapIndex !== value.gaps.length)
		invalidArchive("invalid investigation gap.");
}

function checkRecordingTiming(value: unknown, complete: boolean): void {
	if (!fields(value, ["requestedSeconds", "elapsedSeconds", "stopReason"]))
		invalidArchive("invalid recording timing.");
	const { requestedSeconds, elapsedSeconds, stopReason } = value;
	if (
		(requestedSeconds !== undefined &&
			!validRecordingSeconds(requestedSeconds)) ||
		typeof elapsedSeconds !== "number" ||
		!Number.isFinite(elapsedSeconds) ||
		elapsedSeconds < 0 ||
		typeof stopReason !== "string" ||
		!Object.hasOwn(recordingStopLabel, stopReason) ||
		complete !== (stopReason !== "failure") ||
		(stopReason === "duration" &&
			(requestedSeconds === undefined || elapsedSeconds < requestedSeconds))
	)
		invalidArchive("invalid recording timing.");
}

function checkArchive(
	value: unknown,
	payloadBytes: number,
): asserts value is Archive {
	if (
		!fields(value, [
			"started",
			"complete",
			"settings",
			"frames",
			"faults",
			"investigation",
			"inspection",
			"timing",
			"conversionVersion",
		]) ||
		!validTime(value.started) ||
		!Number.isSafeInteger(value.started) ||
		typeof value.complete !== "boolean" ||
		!Array.isArray(value.settings) ||
		!Array.isArray(value.frames) ||
		value.frames.length > archiveLimitFrames ||
		value.settings.length < 1 ||
		value.settings.length > value.frames.length + 1
	)
		invalidArchive("invalid recording metadata.");
	const { conversionVersion } = value;
	if (!supportedConversion(conversionVersion))
		invalidArchive("unsupported recording conversion version.");
	if (value.inspection !== undefined && typeof value.inspection !== "string")
		invalidArchive("invalid inspection metadata.");
	if (value.timing !== undefined)
		checkRecordingTiming(value.timing, value.complete);

	const lengths = value.settings.map((settings: unknown) => {
		checkSettings(settings, conversionVersion ?? legacyConversion);
		return captureLayout(settings).bytes;
	});
	let remaining = payloadBytes;
	let time = 0;
	let sequence = 0;
	for (const item of value.frames) {
		if (
			!fields(item, frameFields) ||
			!validTime(item.time) ||
			item.time < time ||
			typeof item.sequence !== "number" ||
			!Number.isSafeInteger(item.sequence) ||
			item.sequence <= sequence ||
			typeof item.triggered !== "boolean" ||
			typeof item.settings !== "number" ||
			!Number.isInteger(item.settings) ||
			item.settings < 0 ||
			item.settings >= lengths.length ||
			item.bytes !== lengths[item.settings] ||
			item.bytes > remaining
		)
			invalidArchive("invalid frame metadata or raw length.");
		remaining -= item.bytes;
		time = item.time;
		sequence = item.sequence;
	}
	if (value.faults !== undefined) {
		if (!Array.isArray(value.faults) || value.faults.length > failureLimit)
			invalidArchive("invalid failure index.");
		let last = -1;
		for (const marker of value.faults) {
			if (
				!fields(marker, ["index", "sample"]) ||
				typeof marker.index !== "number" ||
				!Number.isInteger(marker.index) ||
				marker.index <= last ||
				marker.index >= value.frames.length ||
				typeof marker.sample !== "number" ||
				!Number.isInteger(marker.sample) ||
				marker.sample < 0 ||
				marker.sample >=
					value.settings[value.frames[marker.index].settings].samples
			)
				invalidArchive("invalid failure marker.");
			last = marker.index;
		}
	}
	if (remaining !== 0)
		invalidArchive("raw data length does not match the frames.");
	if (value.investigation !== undefined)
		checkInvestigation(value.investigation, value.frames, value.settings);
}

function archiveTooLarge(): never {
	throw new Error(
		`Recording archive exceeds the ${archiveLimitMiB} MiB raw, ${archiveLimitFrames.toLocaleString("en-US")} frame, or ${archiveLimitMetadataMiB} MiB metadata limit.`,
	);
}

async function abortWritable(
	writable: FileSystemWritableFileStream | undefined,
) {
	try {
		await writable?.abort();
	} catch {
		// A failed stream may already be closed. Keep the original error.
	}
}

function archivePrefix(headerBytes: number) {
	const prefix = new Uint8Array(prefixBytes);
	prefix.set(archiveMagic);
	new DataView(prefix.buffer).setUint32(archiveMagic.length, headerBytes, true);
	return prefix;
}

type ArchiveContents = {
	append(entry: Recording, item: StoredFrame): void;
	encode(
		entry: Recording,
		size: number,
		inspection?: string,
	): Uint8Array<ArrayBuffer>;
};

function archiveContents(
	initial: Settings,
	conversionVersion: ConversionVersion,
): ArchiveContents {
	const settings = [initial];
	const frames: ArchiveFrame[] = [];
	const settingIndexes = new Map([[JSON.stringify(initial), 0]]);
	return {
		append(entry: Recording, item: StoredFrame) {
			const { raw, time, sequence, triggered } = item;
			const applied = appliedSettings(entry, item);
			let setting = 0;
			if (applied !== entry.settings) {
				const key = JSON.stringify(applied);
				const existing = settingIndexes.get(key);
				if (existing === undefined) {
					setting = settings.push(applied) - 1;
					settingIndexes.set(key, setting);
				} else setting = existing;
			}
			frames.push({
				time,
				sequence,
				triggered,
				settings: setting,
				bytes: raw.byteLength,
			});
		},
		encode(entry: Recording, size: number, inspection?: string) {
			const { started, complete, faults, investigation, timing } = entry;
			const metadata: Archive = {
				conversionVersion,
				faults,
				investigation,
				inspection,
				timing,
				started,
				complete,
				settings,
				frames,
			};
			checkArchive(metadata, size);
			const header = new TextEncoder().encode(JSON.stringify(metadata));
			if (header.byteLength > maxMetadata) archiveTooLarge();
			return header;
		},
	};
}

export async function exportRecording(id: string): Promise<Blob> {
	const { entry, contents, payloads, size, inspection } = await transact<{
		entry: Recording;
		contents: ArchiveContents;
		payloads: ArrayBuffer[];
		size: number;
		inspection?: string;
	}>(archiveStores, "readonly", (tx, after, result) => {
		const store = tx.objectStore(frames);
		after(
			tx.objectStore(recordings).get(id),
			(found: Recording | undefined) => {
				if (!found) throw new Error("Recording not found.");
				const entry = found;
				if (entry.bytes > maxPayload || entry.count > archiveLimitFrames)
					archiveTooLarge();
				const contents = archiveContents(
					entry.settings,
					storedConversion(entry),
				);
				const payloads: ArrayBuffer[] = [];
				let size = 0;
				function next() {
					const index = payloads.length;
					if (index === entry.count) {
						if (size !== entry.bytes)
							invalidArchive("stored recording size does not match.");
						after(
							tx.objectStore(inspections).get(id),
							(row: StoredInspection | undefined) =>
								result({
									entry,
									contents,
									payloads,
									size,
									inspection: row?.inspection,
								}),
						);
						return;
					}
					after(store.get([id, index]), (item: StoredFrame | undefined) => {
						if (!item) throw new Error("Disk recording frame not found.");
						size += item.raw.byteLength;
						if (size > maxPayload) archiveTooLarge();
						contents.append(entry, item);
						payloads.push(item.raw);
						next();
					});
				}
				next();
			},
		);
	});
	const header = contents.encode(entry, size, inspection);
	return new Blob([archivePrefix(header.byteLength), header, ...payloads], {
		type: "application/octet-stream",
	});
}

export async function importRecording(file: Blob): Promise<RecordingInfo> {
	if (file.size > prefixBytes + maxMetadata + maxPayload) archiveTooLarge();
	if (file.size < prefixBytes) invalidArchive("missing file header.");
	const prefix = new Uint8Array(await file.slice(0, prefixBytes).arrayBuffer());
	if (!archiveMagic.every((byte, i) => prefix[i] === byte))
		invalidArchive("unrecognized format or version.");
	const headerBytes = new DataView(prefix.buffer).getUint32(
		archiveMagic.length,
		true,
	);
	if (
		!headerBytes ||
		headerBytes > maxMetadata ||
		headerBytes > file.size - prefixBytes
	)
		invalidArchive("invalid metadata length.");
	const payloadStart = prefixBytes + headerBytes;
	const bytes = file.size - payloadStart;
	if (bytes > maxPayload) archiveTooLarge();
	const header = await file.slice(prefixBytes, payloadStart).arrayBuffer();
	let metadata: unknown;
	try {
		metadata = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(header),
		);
	} catch {
		invalidArchive("metadata is not valid UTF-8 JSON.");
	}
	checkArchive(metadata, bytes);

	// Read the file before opening the transaction; waiting on file I/O would
	// let IndexedDB commit early. The hard payload cap bounds this buffer.
	const payload = await file.slice(payloadStart).arrayBuffer();
	const { started, complete, frames: entries, settings, inspection } = metadata;
	const entry: Recording = {
		...(metadata.faults && { faults: metadata.faults }),
		...(metadata.investigation && { investigation: metadata.investigation }),
		...(metadata.timing && { timing: metadata.timing }),
		id: crypto.randomUUID(),
		started,
		complete,
		count: entries.length,
		bytes,
		conversionVersion: metadata.conversionVersion ?? legacyConversion,
		settings: settings[0],
	};
	return transact<RecordingInfo>(
		archiveStores,
		"readwrite",
		(tx, after, result) => {
			const store = tx.objectStore(frames);
			let offset = 0;
			function next(index: number) {
				if (index === entries.length) {
					result(recordingInfo(entry));
					return;
				}
				const { bytes, settings: setting, ...frame } = entries[index];
				const item: StoredFrame = {
					...frame,
					raw: payload.slice(offset, offset + bytes),
				};
				if (setting !== 0) item.settings = settings[setting];
				offset += bytes;
				after(store.add(item, [entry.id, index]), () => next(index + 1));
			}
			after(addRecording(tx, entry, inspection), () => next(0));
		},
	);
}

export function deleteRecording(id: string): Promise<void> {
	return transact(archiveStores, "readwrite", (tx) => {
		tx.objectStore(recordings).delete(id);
		tx.objectStore(inspections).delete(id);
		tx.objectStore(frames).delete(
			IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]),
		);
	});
}
