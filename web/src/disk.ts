import type { RawRecord } from "./history.ts";
import type { Settings } from "./settings.ts";

export type RecordingInfo = {
	id: string;
	started: number;
	count: number;
	bytes: number;
	complete: boolean;
};

type Recording = RecordingInfo & { settings: Settings };
type StoredFrame = Omit<RawRecord, "raw" | "settings"> & {
	raw: ArrayBuffer;
	edge?: Pick<Settings, "source" | "level" | "falling">;
};

const recordings = "recordings";
const frames = "frames";
const bothStores = [recordings, frames];
let connection: Promise<IDBDatabase> | undefined;

async function connect(): Promise<IDBDatabase> {
	if (!globalThis.indexedDB)
		throw new Error(
			"IndexedDB is unavailable. Disk recording is not supported.",
		);
	const request = indexedDB.open("open-hantek-recordings", 1);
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
	request.onupgradeneeded = () => {
		request.result.createObjectStore(recordings, { keyPath: "id" });
		request.result.createObjectStore(frames);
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

export async function createRecording(
	settings: Settings,
	maxBytes: number,
): Promise<{
	append(frame: RawRecord): Promise<void>;
	finish(): Promise<void>;
}> {
	if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
		throw new RangeError(
			"Disk recording size limit must be a positive whole number of bytes.",
		);
	const id = crypto.randomUUID();
	const metadata: Recording = {
		id,
		started: Date.now(),
		count: 0,
		bytes: 0,
		complete: false,
		settings,
	};
	await transact(recordings, "readwrite", (tx) => {
		tx.objectStore(recordings).add(metadata);
	});

	let failed = false;
	function update(
		stores: string | string[],
		change: (entry: Recording, tx: IDBTransaction) => void,
	): Promise<void> {
		return transact(stores, "readwrite", (tx, after) => {
			const store = tx.objectStore(recordings);
			after(store.get(id), (entry: Recording | undefined) => {
				if (failed)
					throw new Error("Disk recording failed and remains incomplete.");
				if (!entry) throw new Error("Disk recording was deleted.");
				change(entry, tx);
				store.put(entry);
			});
		});
	}
	return {
		async append({ raw, triggered, time, sequence, settings: applied }) {
			try {
				await update(bothStores, (entry, tx) => {
					if (entry.complete)
						throw new Error("Disk recording is already complete.");
					const { buffer, byteOffset, byteLength } = raw;
					if (byteLength > maxBytes - entry.bytes)
						throw new Error("Disk recording size limit reached.");
					// Cloning a DataView directly would also store bytes outside the view.
					const payload =
						buffer instanceof ArrayBuffer &&
						byteOffset === 0 &&
						byteLength === buffer.byteLength
							? buffer
							: new Uint8Array(buffer, byteOffset, byteLength).slice().buffer;
					const item: StoredFrame = { raw: payload, triggered, time, sequence };
					if (settings.alternate) {
						const { source, level, falling } = applied;
						item.edge = { source, level, falling };
					}
					tx.objectStore(frames).add(item, [id, entry.count]);
					entry.count++;
					entry.bytes += byteLength;
				});
			} catch (error) {
				failed = true;
				throw error;
			}
		},
		finish() {
			return update(recordings, (entry) => {
				entry.complete = true;
			});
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
					entries
						.map(({ id, started, count, bytes, complete }) => ({
							id,
							started,
							count,
							bytes,
							complete,
						}))
						.sort((a, b) => b.started - a.started),
				);
			});
		},
	);
}

export async function readRecord(
	id: string,
	index: number,
): Promise<RawRecord> {
	if (!Number.isSafeInteger(index) || index < 0)
		throw new RangeError("Recording index must be a nonnegative whole number.");
	return transact<RawRecord>(bothStores, "readonly", (tx, after, result) => {
		after(
			tx.objectStore(recordings).get(id),
			(entry: Recording | undefined) => {
				if (!entry || index >= entry.count)
					throw new Error("Disk recording frame not found.");
				after(
					tx.objectStore(frames).get([id, index]),
					(item: StoredFrame | undefined) => {
						if (!item) throw new Error("Disk recording frame not found.");
						const { edge, ...frame } = item;
						result({
							...frame,
							raw: new DataView(item.raw),
							settings: edge
								? { ...entry.settings, ...edge, alternate: undefined }
								: entry.settings,
						});
					},
				);
			},
		);
	});
}

export function deleteRecording(id: string): Promise<void> {
	return transact(bothStores, "readwrite", (tx) => {
		tx.objectStore(recordings).delete(id);
		tx.objectStore(frames).delete(
			IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]),
		);
	});
}
