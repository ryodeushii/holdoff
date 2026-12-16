import assert from "node:assert/strict";
import test from "node:test";
import * as disk from "../src/disk.ts";
import { captureEvents } from "../src/event-capture.ts";
import { captureLayout, decode, intervalUs } from "../src/settings.ts";
import { canFixture } from "./fixture-can.mjs";

const { createRecording, listRecordings, readRecord } = disk;

const settings = {
	channels: [
		{ enabled: true, volts: 1, ac: false, probe: 10 },
		{ enabled: false, volts: 1, ac: false, probe: 1 },
		{ enabled: false, volts: 1, ac: false, probe: 1 },
		{ enabled: false, volts: 1, ac: false, probe: 1 },
	],
	timeUs: 200,
	source: 0,
	level: 0,
	falling: false,
	auto: false,
	samples: 4096,
};

const frame = {
	raw: new DataView(Uint8Array.of(99, 3, 5, 7, 99).buffer, 1, 3),
	settings,
	triggered: true,
	time: 1_700_000_000_000,
	sequence: 17,
};

const investigation = {
	count: 3,
	before: 2,
	after: 1,
	description: "Pulse width outside threshold",
	settings: '{"minimumUs":8,"maximumUs":10}',
	markers: [],
	gaps: [],
};

function useIndexedDB(t, factory) {
	const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
	Object.defineProperty(globalThis, "indexedDB", {
		configurable: true,
		value: factory,
	});
	t.after(() => {
		if (original) Object.defineProperty(globalThis, "indexedDB", original);
		else delete globalThis.indexedDB;
	});
}

// Model request and commit as separate turns. The real database is exercised in browser QA.
function mockStorage(t, seed) {
	const stores = new Map();
	let version = 0;
	let commitError;
	let holdCommit;
	const db = {
		createObjectStore(name, options) {
			assert.equal(stores.has(name), false);
			stores.set(name, { options, rows: new Map() });
		},
		transaction(scope, mode) {
			const transactions = new Map(
				[scope].flat().map((name) => {
					const { options, rows } = stores.get(name);
					return [name, { options, rows: new Map(rows) }];
				}),
			);
			let aborted = false;
			let pending = 0;
			const tx = {
				abort() {
					aborted = true;
					queueMicrotask(() => this.onabort());
				},
				objectStore(name) {
					const { options, rows } = transactions.get(name);
					function put(value, key = value[options?.keyPath]) {
						const copy = structuredClone(value);
						return request(() => rows.set(JSON.stringify(key), copy));
					}
					return {
						add: put,
						put,
						get: (key) =>
							request(() => structuredClone(rows.get(JSON.stringify(key)))),
						getAll: () => request(() => structuredClone([...rows.values()])),
					};
				},
			};
			function request(run) {
				const req = {};
				pending++;
				queueMicrotask(() => {
					if (aborted) return;
					req.result = run();
					req.onsuccess?.();
					if (--pending !== 0 || aborted) return;
					const commit = () => {
						if (mode === "readwrite") {
							if (commitError) {
								tx.error = commitError;
								commitError = undefined;
								tx.abort();
								return;
							}
							for (const [name, store] of transactions) stores.set(name, store);
						}
						tx.oncomplete();
					};
					if (holdCommit && mode === "readwrite") holdCommit(commit);
					else queueMicrotask(commit);
				});
				return req;
			}
			return tx;
		},
	};
	if (seed) {
		const { frames = [], ...entry } = seed;
		version = 1;
		db.createObjectStore("recordings", { keyPath: "id" });
		db.createObjectStore("frames");
		stores.get("recordings").rows.set(JSON.stringify(entry.id), entry);
		for (const [index, item] of frames.entries())
			stores.get("frames").rows.set(JSON.stringify([entry.id, index]), item);
	}
	useIndexedDB(t, {
		open(_name, requestedVersion) {
			const req = { result: db };
			queueMicrotask(() => {
				if (requestedVersion > version) {
					req.onupgradeneeded({ oldVersion: version });
					version = requestedVersion;
				}
				req.onsuccess();
			});
			return req;
		},
	});
	t.after(() => db.onclose?.());
	return {
		reopen() {
			db.onclose();
		},
		failCommit(error) {
			commitError = error;
		},
		holdCommit() {
			const { promise, resolve } = Promise.withResolvers();
			holdCommit = (commit) => {
				holdCommit = undefined;
				resolve(commit);
			};
			return promise;
		},
	};
}

test("alternating channels replay the applied trigger rather than the run's first source", async (t) => {
	mockStorage(t);
	const alternate = { source: 3, level: 0.35, falling: true };
	const writer = await createRecording({ ...settings, alternate }, 10);
	await writer.append({ ...frame, settings: { ...settings, ...alternate } });
	await writer.finish();
	const [stored] = await listRecordings();
	const { settings: applied } = await readRecord(stored.id, 0);
	assert.equal(applied.source, 3);
	assert.equal(applied.level, 0.35);
	assert.equal(applied.falling, true);
	assert.equal(applied.alternate, undefined);
});

test("invalid caps and unavailable storage are reported before recording", async (t) => {
	useIndexedDB(t, undefined);
	for (const cap of [0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
		await assert.rejects(createRecording(settings, cap), RangeError);
	}
	await assert.rejects(createRecording(settings, 3), /IndexedDB.*unavailable/i);
});

test("an inspection is visible from recording creation and survives interruption and archive import", async (t) => {
	const storage = mockStorage(t);
	const cap = 2 * captureLayout(settings).bytes;
	const inspection = '{"label":"Δ pulse","literal":"</script>"}';
	const quota = new DOMException("Disk is full.", "QuotaExceededError");
	const create = () =>
		createRecording(settings, cap, undefined, undefined, inspection);
	storage.failCommit(quota);
	await assert.rejects(create(), { name: "QuotaExceededError" });
	assert.deepEqual(await listRecordings(), []);
	const committing = storage.holdCommit();
	const creating = create();
	const commit = await committing;
	assert.deepEqual(await listRecordings(), []);
	commit();
	const writer = await creating;
	const [initial] = await listRecordings();
	assert.equal(initial.count, 0);
	assert.equal(initial.hasInspection, true);
	assert.equal(await disk.readInspection(writer.info().id), inspection);

	await writer.append(directFrame());
	storage.failCommit(quota);
	await assert.rejects(writer.append(directFrame(2)), {
		name: "QuotaExceededError",
	});
	await writer.finish({ elapsedSeconds: 1.25, stopReason: "failure" });
	storage.reopen();
	const [partial] = await listRecordings();
	assert.equal(await disk.readInspection(partial.id), inspection);
	assert.equal(partial.complete, false);
	assert.equal(partial.count, 1);
	assert.equal((await readRecord(partial.id, 0)).raw.getUint8(0), 51);
	await assert.rejects(readRecord(partial.id, 1), /not found/i);

	const archive = await disk.exportRecording(partial.id);
	const malformed = await alterArchiveHeader(archive, (header) => {
		header.inspection = { label: "not an opaque string" };
	});
	await assert.rejects(disk.importRecording(malformed), /invalid inspection/i);
	storage.failCommit(quota);
	await assert.rejects(disk.importRecording(archive), {
		name: "QuotaExceededError",
	});
	assert.deepEqual(await listRecordings(), [partial]);
	const imported = await disk.importRecording(archive);
	assert.deepEqual(imported, { ...partial, id: imported.id });
	storage.reopen();
	assert.deepEqual(
		(await listRecordings()).find(({ id }) => id === imported.id),
		imported,
	);
	assert.equal((await readRecord(imported.id, 0)).raw.getUint8(0), 51);
});

test("older browser recordings remain visible after upgrading inspection storage", async (t) => {
	const legacy = {
		id: "legacy",
		started: frame.time,
		count: 0,
		bytes: 0,
		complete: false,
	};
	mockStorage(t, { ...legacy, settings });
	const writer = await createRecording(settings, 10, undefined, undefined, "");
	const entries = await listRecordings();
	assert.deepEqual(
		entries.find(({ id }) => id === legacy.id),
		legacy,
	);
	assert.equal(await disk.readInspection(writer.info().id), "");
	await assert.rejects(disk.readInspection(legacy.id), /not found/);
});

test("inspection storage limits UTF-8 bytes and export also accounts for archive overhead", async (t) => {
	mockStorage(t);
	const atLimit = `"\u{1f50d}${"é".repeat((8 * 1024 * 1024 - 6) / 2)}"`;
	await assert.rejects(
		createRecording(settings, 10, undefined, undefined, `${atLimit} `),
		/inspection.*8 MiB/i,
	);
	assert.deepEqual(await listRecordings(), []);
	const writer = await createRecording(
		settings,
		10,
		undefined,
		undefined,
		atLimit,
	);
	await assert.rejects(
		disk.exportRecording(writer.info().id),
		/8 MiB metadata limit/i,
	);
	const [saved] = await listRecordings();
	assert.equal((await disk.readInspection(saved.id)) === atLimit, true);
});

test("recording exposes only committed bytes and retains readable partial data on failure", async (t) => {
	const storage = mockStorage(t);
	const writer = await createRecording(settings, 3);
	const committed = storage.holdCommit();
	let appendResolved = false;
	const append = writer.append(frame).then(() => {
		appendResolved = true;
	});
	const commit = await committed;
	const [before] = await listRecordings();
	assert.equal(before.count, 0);
	assert.equal(appendResolved, false);
	commit();
	await append;
	await assert.rejects(writer.append(frame), /limit/i);
	await assert.rejects(writer.finish(), /failed/i);
	storage.reopen();
	const [partial] = await listRecordings();
	assert.deepEqual(partial, { ...before, count: 1, bytes: 3, complete: false });
	const { raw, ...saved } = await readRecord(partial.id, 0);
	const { raw: _raw, ...expected } = frame;
	assert.deepEqual(saved, expected);
	assert.deepEqual(new Uint8Array(raw.buffer), Uint8Array.of(3, 5, 7));
	await assert.rejects(readRecord(partial.id, 1), /not found/i);
});

test("quota aborts neither count an uncommitted frame nor mark a recording complete", async (t) => {
	const storage = mockStorage(t);
	const quota = new DOMException("Disk is full.", "QuotaExceededError");
	const writer = await createRecording(settings, 10);
	await writer.append(frame);
	storage.failCommit(quota);
	await assert.rejects(writer.finish(), { name: "QuotaExceededError" });
	const [partial] = await listRecordings();
	assert.equal(partial.complete, false);
	assert.equal(partial.count, 1);

	storage.failCommit(quota);
	await assert.rejects(writer.append(frame), { name: "QuotaExceededError" });
	assert.deepEqual(await listRecordings(), [partial]);
	await assert.rejects(readRecord(partial.id, 1), /not found/i);
});

test("clean finalization survives reopening the database", async (t) => {
	const storage = mockStorage(t);
	const writer = await createRecording(settings, 10);
	await writer.append(frame);
	await writer.finish();
	storage.reopen();
	const [complete] = await listRecordings();
	assert.equal(complete.complete, true);
	assert.equal((await readRecord(complete.id, 0)).sequence, 17);
});

test("a time-limited run with no trigger preserves why it stopped in History and archives", async (t) => {
	const storage = mockStorage(t);
	const writer = await createRecording(settings, 10);
	const timing = {
		requestedSeconds: 2,
		elapsedSeconds: 2.013,
		stopReason: "duration",
	};
	await writer.finish(timing);
	storage.reopen();
	const [saved] = await listRecordings();
	assert.deepEqual(saved.timing, timing);
	assert.equal(saved.complete, true);
	assert.equal(saved.count, 0);

	const archive = await disk.exportRecording(saved.id);
	const imported = await disk.importRecording(archive);
	assert.deepEqual(imported, { ...saved, id: imported.id });
	const corrupt = await alterArchiveHeader(archive, (header) => {
		header.timing.elapsedSeconds = -1;
	});
	await assert.rejects(
		disk.importRecording(corrupt),
		/invalid recording timing/i,
	);
	assert.equal((await listRecordings()).length, 2);
});

test("a failed append records the interruption without completing the saved prefix", async (t) => {
	const storage = mockStorage(t);
	const { writer } = await archiveSource();
	storage.failCommit(new DOMException("Disk is full.", "QuotaExceededError"));
	const last = await readRecord(writer.info().id, 1);
	await assert.rejects(writer.append(last), { name: "QuotaExceededError" });
	const timing = { elapsedSeconds: 1.234, stopReason: "failure" };
	await writer.finish(timing);
	storage.reopen();
	const [saved] = await listRecordings();
	assert.deepEqual(saved.timing, timing);
	assert.equal(saved.complete, false);
	assert.equal(saved.count, 2);
	assert.equal((await readRecord(saved.id, 1)).sequence, last.sequence);
	await assert.rejects(readRecord(saved.id, 2), /not found/i);
	const imported = await disk.importRecording(
		await disk.exportRecording(saved.id),
	);
	assert.deepEqual(imported, { ...saved, id: imported.id });
});

test("investigation info exposes only committed frames, markers, and gaps", async (t) => {
	const storage = mockStorage(t);
	const seed = {
		...investigation,
		markers: [{ index: 0, start: 5, end: 9, detail: "Not acquired here" }],
		gaps: [{ index: 0, skipped: 50 }],
	};
	const writer = await createRecording(settings, 10, seed);
	const initial = writer.info();
	assert.deepEqual(initial.investigation, investigation);
	const first = { start: 0, end: 4, detail: "Short pulse" };
	const commit = storage.holdCommit();
	const appending = writer.append(frame, 0, [first]);
	const release = await commit;
	assert.deepEqual(writer.info(), initial);
	release();
	await appending;
	await writer.append({ ...frame, sequence: 18 });

	const saved = {
		...initial,
		count: 2,
		bytes: 6,
		faults: [{ index: 0, sample: 0 }],
		investigation: {
			...investigation,
			markers: [{ ...first, index: 0 }],
			gaps: [{ index: 0, skipped: 16 }],
		},
	};
	storage.failCommit(new DOMException("Disk is full.", "QuotaExceededError"));
	await assert.rejects(
		writer.append({ ...frame, sequence: 20 }, undefined, [first]),
		{ name: "QuotaExceededError" },
	);
	await assert.rejects(writer.finish(), /failed/i);
	assert.deepEqual(writer.info(), saved);
	assert.deepEqual(await listRecordings(), [saved]);
	assert.equal((await readRecord(saved.id, 0)).sequence, 17);
	assert.equal((await readRecord(saved.id, 1)).sequence, 18);
	await assert.rejects(readRecord(saved.id, 2), /not found/i);
});

test("an invalid event aborts its entire frame even after a valid event", async (t) => {
	mockStorage(t);
	const writer = await createRecording(settings, 10, investigation);
	const empty = writer.info();
	await assert.rejects(
		writer.append(frame, undefined, [
			{ start: 7, end: 8, detail: "Valid range" },
			{ start: 4095, end: 4097, detail: "Past last sample" },
		]),
		/invalid event marker/i,
	);
	assert.deepEqual(writer.info(), empty);
	assert.deepEqual(await listRecordings(), [empty]);
	await assert.rejects(readRecord(empty.id, 0), /not found/i);
});

const archiveEvents = [
	[
		{ start: 42, end: 43, detail: "Short pulse" },
		{ start: 42, end: 45, detail: "Coincident match" },
	],
	[{ start: 8191, end: 8192, detail: "Last sample" }],
];

async function archiveSource(eventCapture) {
	const firstSettings = {
		...settings,
		channels: settings.channels.map((channel, i) =>
			i === 1 ? { ...channel, enabled: true, bandwidth: true } : channel,
		),
		pretrigger: 25,
		alternate: { source: 1, level: 0.35, falling: true },
	};
	const { alternate, ...primary } = firstSettings;
	const applied = [
		primary,
		{ ...primary, ...alternate, pretrigger: 75, samples: 8192 },
	];
	const captured = applied.map((settings, i) => {
		const length = captureLayout(settings).bytes;
		const backing = Uint8Array.from(
			{ length: length + 4 },
			(_, j) => (j * 17 + i * 19) & 255,
		);
		return {
			raw: new DataView(backing.buffer, 2, length),
			settings,
			triggered: i === 0,
			time: frame.time + i * 141.125,
			sequence: 17 + i * 2,
		};
	});
	const writer = await createRecording(
		firstSettings,
		1024 * 1024,
		eventCapture,
	);
	for (const [i, item] of captured.entries())
		await writer.append(
			item,
			i === 1 ? 0 : undefined,
			eventCapture && archiveEvents[i],
		);
	return { writer, captured, source: (await listRecordings())[0] };
}

function pauseOperation() {
	const reached = Promise.withResolvers();
	const released = Promise.withResolvers();
	return {
		reached: reached.promise,
		release: released.resolve,
		wait() {
			reached.resolve();
			return released.promise;
		},
	};
}

function fileDestination() {
	let file = new Blob(["existing file"]);
	const writes = [];
	let writeFailure;
	let closeFailure;
	let nextWrite;
	let closing;
	const target = {
		async createWritable() {
			let position = 0;
			let pending = [];
			let aborted = false;
			return {
				async write(command) {
					if (nextWrite) {
						const gate = nextWrite;
						nextWrite = undefined;
						await gate.wait();
					}
					if (aborted) throw new DOMException("Write aborted.", "AbortError");
					if (writeFailure) throw writeFailure;
					const chunk = new Blob([command.data ?? command]);
					position = command.position ?? position;
					const start = position;
					position += chunk.size;
					writes.push({ start, bytes: chunk.size });
					pending.push({ start, chunk });
				},
				async close() {
					if (closing) await closing.wait();
					if (closeFailure) throw closeFailure;
					let end = 0;
					const parts = [];
					pending.sort((a, b) => a.start - b.start);
					for (const { start, chunk } of pending) {
						assert.equal(start, end);
						parts.push(chunk);
						end += chunk.size;
					}
					file = new Blob(parts);
					pending = [];
				},
				async abort() {
					aborted = true;
					pending = [];
					if (writeFailure || closeFailure)
						throw new Error("The failed stream is already closed.");
				},
			};
		},
	};
	return {
		target,
		file: () => file,
		writes: () => writes,
		holdWrite() {
			nextWrite = pauseOperation();
			return nextWrite;
		},
		holdClose() {
			closing = pauseOperation();
			return closing;
		},
		failWrite(error) {
			writeFailure = error;
		},
		failClose(error) {
			closeFailure = error;
		},
	};
}

function directFrame(sequence = 1) {
	const bytes = captureLayout(settings).bytes;
	const backing = new Uint8Array(bytes + 2).fill(17);
	backing[1] = 50 + sequence;
	backing[bytes] = 90;
	return {
		...frame,
		raw: new DataView(backing.buffer, 1, bytes),
		sequence,
	};
}

async function assertFrames(id, expected) {
	for (const [i, source] of expected.entries()) {
		const { raw, ...metadata } = await readRecord(id, i);
		const { raw: sourceRaw, ...sourceMetadata } = source;
		assert.deepEqual(metadata, sourceMetadata);
		assert.deepEqual(
			new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
			new Uint8Array(
				sourceRaw.buffer,
				sourceRaw.byteOffset,
				sourceRaw.byteLength,
			),
		);
	}
	await assert.rejects(readRecord(id, expected.length), /not found/i);
}

async function assertRecovered(storage, writer, expected, timing) {
	storage.reopen();
	const [recovery] = await listRecordings();
	assert.deepEqual(recovery, writer.info());
	assert.equal(recovery.complete, false);
	assert.deepEqual(recovery.timing, timing);
	assert.equal(recovery.count, expected.length);
	assert.equal(
		recovery.bytes,
		expected.reduce((size, { raw }) => size + raw.byteLength, 0),
	);
	await assertFrames(recovery.id, expected);
	const imported = await disk.importRecording(
		await disk.exportRecording(recovery.id),
	);
	assert.deepEqual(imported, { ...recovery, id: imported.id });
	await assertFrames(imported.id, expected);
}

test("a slow native write admits only one frame and delays finalization", async (t) => {
	mockStorage(t);
	const destination = fileDestination();
	const first = directFrame();
	const second = directFrame(2);
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
	);
	const gate = destination.holdWrite();
	const appending = writer.append(first);
	await gate.reached;
	try {
		await assert.rejects(writer.append(second), /append.*pending/i);
		assert.deepEqual(await listRecordings(), [writer.info()]);
		assert.equal(writer.info().count, 1);
		const finishing = writer.finish();
		await assert.rejects(writer.finish(), /finalization.*pending/i);
		await assert.rejects(writer.append(second), /finalization.*pending/i);
		await assert.rejects(writer.saveFile(), /no completed file/i);
		assert.equal(writer.info().complete, false);
		gate.release();
		await Promise.all([appending, finishing]);
	} finally {
		gate.release();
		await appending;
	}
	await assert.rejects(writer.append(second), /already complete/i);
	await writer.saveFile();
	const imported = await disk.importRecording(destination.file());
	assert.equal(imported.complete, true);
	await assertFrames(imported.id, [first]);
});

test("a slow close keeps the original file until the native archive is published", async (t) => {
	mockStorage(t);
	const destination = fileDestination();
	const source = directFrame();
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
	);
	await writer.append(source);
	await writer.finish();
	const gate = destination.holdClose();
	let saved = false;
	const saving = writer.saveFile().then(() => {
		saved = true;
	});
	await gate.reached;
	try {
		await assert.rejects(writer.saveFile(), /no completed file/i);
		await assert.rejects(
			writer.finish({ elapsedSeconds: 2, stopReason: "failure" }),
			/already complete/i,
		);
		assert.equal(await destination.file().text(), "existing file");
		assert.equal(saved, false);
		assert.equal((await listRecordings())[0].complete, true);
	} finally {
		gate.release();
		await saving;
	}
	const imported = await disk.importRecording(destination.file());
	await assertFrames(imported.id, [source]);
});

for (const outcome of ["commits", "aborts"]) {
	test(`interrupting while storage is pending preserves exactly the prefix when it ${outcome}`, async (t) => {
		const storage = mockStorage(t);
		const destination = fileDestination();
		const first = directFrame();
		const second = directFrame(2);
		const writer = await createRecording(
			settings,
			1024 * 1024,
			undefined,
			destination.target,
		);
		await writer.append(first);
		const committing = storage.holdCommit();
		const appending = writer.append(second);
		const commit = await committing;
		const quota = new DOMException(
			"Browser storage is full.",
			"QuotaExceededError",
		);
		const appended =
			outcome === "commits" ? appending : assert.rejects(appending, quota);
		const timing = { elapsedSeconds: 2, stopReason: "failure" };
		const finishing = writer.finish(timing);
		try {
			const [pending] = await listRecordings();
			assert.equal(pending.count, 1);
			assert.equal(pending.timing, undefined);
			assert.equal(destination.writes().length, 1);
		} finally {
			if (outcome === "aborts") storage.failCommit(quota);
			commit();
			await Promise.all([appended, finishing]);
		}
		assert.equal(await destination.file().text(), "existing file");
		const expected = outcome === "commits" ? [first, second] : [first];
		assert.equal(destination.writes().length, expected.length);
		await assertRecovered(storage, writer, expected, timing);
	});
}

test("direct recording streams raw frames before publishing a portable archive", async (t) => {
	mockStorage(t);
	const destination = fileDestination();
	const first = directFrame();
	const second = {
		...directFrame(2),
		settings: { ...settings, level: 0.1 },
	};
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
		'{"test":"pulse width"}',
	);
	await writer.append(first);
	await writer.append(second, 4);
	assert.deepEqual(
		destination.writes().map(({ bytes }) => bytes),
		[first.raw.byteLength, second.raw.byteLength],
	);
	assert.equal(await destination.file().text(), "existing file");
	const timing = { elapsedSeconds: 1.25, stopReason: "user" };
	await writer.finish(timing);
	await writer.saveFile();

	const imported = await disk.importRecording(destination.file());
	assert.deepEqual(imported, { ...writer.info(), id: imported.id });
	assert.equal(
		await disk.readInspection(imported.id),
		'{"test":"pulse width"}',
	);
	for (const [i, expected] of [first, second].entries()) {
		const actual = await readRecord(imported.id, i);
		assert.deepEqual(actual.settings, expected.settings);
		assert.deepEqual(
			new Uint8Array(actual.raw.buffer),
			new Uint8Array(
				expected.raw.buffer,
				expected.raw.byteOffset,
				expected.raw.byteLength,
			),
		);
	}
	assert.equal((await listRecordings()).length, 2);
});

test("a direct recording saves its duration even when no frames arrived", async (t) => {
	mockStorage(t);
	const destination = fileDestination();
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
	);
	const timing = {
		requestedSeconds: 1,
		elapsedSeconds: 1.01,
		stopReason: "duration",
	};
	await writer.finish(timing);
	await writer.saveFile();
	const imported = await disk.importRecording(destination.file());
	assert.deepEqual(imported, { ...writer.info(), id: imported.id });
	assert.equal(imported.count, 0);
	assert.deepEqual(imported.timing, timing);
});

test("canceling a direct recording discards the file but not committed frames", async (t) => {
	mockStorage(t);
	const destination = fileDestination();
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
	);
	const gate = destination.holdWrite();
	const appending = writer.append(directFrame());
	await gate.reached;
	const aborting = writer.abortFile();
	gate.release();
	await Promise.all([appending, aborting]);
	await writer.abortFile();
	assert.equal(await destination.file().text(), "existing file");
	const [recovery] = await listRecordings();
	assert.equal(recovery.complete, false);
	await assertFrames(recovery.id, [directFrame()]);
	const archive = await disk.exportRecording(recovery.id);
	assert.equal((await disk.importRecording(archive)).count, 1);
});

test("native quota failure after a partial write leaves every browser-committed frame recoverable", async (t) => {
	const storage = mockStorage(t);
	const destination = fileDestination();
	const first = directFrame();
	const second = directFrame(2);
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
	);
	await writer.append(first);
	const quota = new DOMException("Drive is full.", "QuotaExceededError");
	destination.failWrite(quota);
	await assert.rejects(writer.append(second), quota);
	await assert.rejects(writer.finish(), /failed/i);
	const timing = { elapsedSeconds: 2, stopReason: "failure" };
	await writer.finish(timing);
	assert.equal(await destination.file().text(), "existing file");
	await assertRecovered(storage, writer, [first, second], timing);
});

test("file-close failure leaves a completed, exportable browser recording", async (t) => {
	mockStorage(t);
	const destination = fileDestination();
	const writer = await createRecording(
		settings,
		1024 * 1024,
		undefined,
		destination.target,
	);
	await writer.append(directFrame());
	await writer.finish();
	destination.failClose(new Error("Drive disconnected."));
	await assert.rejects(writer.saveFile(), /Drive disconnected/);
	assert.equal(await destination.file().text(), "existing file");
	const [recovery] = await listRecordings();
	assert.equal(recovery.complete, true);
	const archive = await disk.exportRecording(recovery.id);
	assert.equal((await disk.importRecording(archive)).count, 1);
});

test("archives replay all committed raw frames and applied settings without replacing the source", async (t) => {
	mockStorage(t);
	const { captured, source } = await archiveSource();
	const archive = await disk.exportRecording(source.id);
	const imported = await disk.importRecording(archive);
	assert.notEqual(imported.id, source.id);
	assert.deepEqual(imported.faults, [{ index: 1, sample: 0 }]);
	assert.equal(imported.investigation, undefined);
	assert.deepEqual(imported, { ...source, id: imported.id });
	assert.equal(imported.complete, false);
	assert.deepEqual(
		new Set(await listRecordings()),
		new Set([source, imported]),
	);
	for (const [i, expected] of captured.entries()) {
		const { raw, ...metadata } = await readRecord(imported.id, i);
		const { raw: sourceRaw, ...sourceMetadata } = expected;
		assert.deepEqual(metadata, sourceMetadata);
		assert.deepEqual(
			new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
			new Uint8Array(
				sourceRaw.buffer,
				sourceRaw.byteOffset,
				sourceRaw.byteLength,
			),
		);
	}
	const duplicate = await disk.importRecording(archive);
	assert.notEqual(duplicate.id, imported.id);
	assert.deepEqual(
		await (await disk.exportRecording(duplicate.id)).arrayBuffer(),
		await archive.arrayBuffer(),
	);
});

test("finished archives stay finished and an import aborted at commit leaves existing recordings intact", async (t) => {
	const storage = mockStorage(t);
	const { writer, source } = await archiveSource();
	await writer.finish();
	const complete = { ...source, complete: true };
	const archive = await disk.exportRecording(complete.id);
	storage.failCommit(new DOMException("Disk is full.", "QuotaExceededError"));
	await assert.rejects(disk.importRecording(archive), {
		name: "QuotaExceededError",
	});
	assert.deepEqual(await listRecordings(), [complete]);
	assert.equal((await readRecord(complete.id, 1)).sequence, 19);
	const imported = await disk.importRecording(archive);
	assert.deepEqual(imported, { ...complete, id: imported.id });
	assert.equal((await readRecord(imported.id, 1)).sequence, 19);
});

async function readArchiveHeader(file) {
	const prefix = new DataView(await file.slice(0, 12).arrayBuffer());
	const end = 12 + prefix.getUint32(8, true);
	return { header: JSON.parse(await file.slice(12, end).text()), end };
}

function archiveFile(header, payloads) {
	const prefix = new Uint8Array(12);
	prefix.set(new TextEncoder().encode("OHREC001"));
	const json = new TextEncoder().encode(JSON.stringify(header));
	new DataView(prefix.buffer).setUint32(8, json.byteLength, true);
	return new Blob([prefix, json, ...payloads]);
}

async function alterArchiveHeader(file, change) {
	const { header, end } = await readArchiveHeader(file);
	change(header);
	return archiveFile(header, [file.slice(end)]);
}

function scaleFrame(code, sequence = 1) {
	const bytes = new Uint8Array(captureLayout(settings).bytes).fill(code);
	return { ...frame, raw: new DataView(bytes.buffer), sequence };
}

async function assertVoltage(id, index, legacyScale, expected) {
	const item = await readRecord(id, index);
	assert.equal(item.settings.legacyScale, legacyScale);
	const voltage = decode(item.raw, item.settings, item.triggered)[0][0];
	assert.ok(
		Math.abs(voltage - expected) < 1e-9,
		`Expected ${expected} V; got ${voltage} V`,
	);
	return item.settings;
}

const legacyVolts = 10.402305849876184;
const nominalVolts = 10.03921568627451;

test("unversioned IndexedDB frames retain legacy voltages after archive export and import", async (t) => {
	const initial = {
		...settings,
		channels: settings.channels.map((channel, i) =>
			i === 1 ? { ...channel, enabled: true } : channel,
		),
		alternate: { source: 1, level: 0.35, falling: true },
	};
	const { alternate, ...primary } = initial;
	const perFrame = { ...primary, level: 0.15 };
	const storedFrames = [initial, { ...primary, ...alternate }, perFrame].map(
		(applied, index) => ({
			raw: new Uint8Array(captureLayout(applied).bytes).fill(153).buffer,
			time: frame.time,
			sequence: index + 1,
			triggered: true,
		}),
	);
	storedFrames[1].edge = alternate;
	storedFrames[2].settings = perFrame;
	const entry = {
		id: "pre-conversion",
		started: frame.time,
		count: storedFrames.length,
		bytes: storedFrames.reduce((total, item) => total + item.raw.byteLength, 0),
		complete: true,
		settings: initial,
		investigation: {
			...investigation,
			markers: [{ index: 1, start: 5, end: 6, detail: "Matched pulse" }],
		},
		frames: storedFrames,
	};
	const storage = mockStorage(t, entry);

	async function check(id) {
		assert.deepEqual(await assertVoltage(id, 0, true, legacyVolts), {
			...initial,
			legacyScale: true,
		});
		const appliedEdge = await assertVoltage(id, 1, true, legacyVolts);
		assert.equal(appliedEdge.source, alternate.source);
		assert.equal(appliedEdge.alternate, undefined);
		assert.deepEqual(await assertVoltage(id, 2, true, legacyVolts), {
			...perFrame,
			legacyScale: true,
		});
	}

	await check(entry.id);
	const exported = await disk.exportRecording(entry.id);
	const { header } = await readArchiveHeader(exported);
	assert.equal(header.conversionVersion, 1);
	assert.ok(
		header.settings.every((value) => !Object.hasOwn(value, "legacyScale")),
	);
	const copy = await disk.importRecording(exported);
	assert.deepEqual(copy.investigation, entry.investigation);
	storage.reopen();
	await check(copy.id);
});

test("an unversioned portable investigation keeps legacy voltages on re-export", async (t) => {
	const storage = mockStorage(t);
	const criteria = {
		...investigation,
		markers: [{ index: 1, start: 5, end: 6, detail: "Matched pulse" }],
	};
	const captures = [scaleFrame(153), scaleFrame(153, 2)];
	const file = archiveFile(
		{
			started: frame.time,
			complete: true,
			// The second trigger level fit the historical ADC range only.
			settings: [settings, { ...settings, level: 41.4, falling: true }],
			frames: captures.map(({ raw, sequence, time, triggered }, index) => ({
				time,
				sequence,
				triggered,
				settings: index,
				bytes: raw.byteLength,
			})),
			investigation: criteria,
		},
		captures.map(({ raw }) => raw),
	);
	const restored = await disk.importRecording(file);
	assert.deepEqual(restored.investigation, criteria);
	storage.reopen();
	await assertVoltage(restored.id, 0, true, legacyVolts);
	const applied = await assertVoltage(restored.id, 1, true, legacyVolts);
	assert.equal(applied.level, 41.4);
	assert.equal(applied.falling, true);

	const exported = await disk.exportRecording(restored.id);
	assert.equal((await readArchiveHeader(exported)).header.conversionVersion, 1);
	const second = await disk.importRecording(exported);
	await assertVoltage(second.id, 1, true, legacyVolts);
});

test("new IndexedDB and direct archives use the current voltage conversion", async (t) => {
	const storage = mockStorage(t);
	const destination = fileDestination();
	const source = scaleFrame(153);
	const writer = await createRecording(
		settings,
		source.raw.byteLength,
		undefined,
		destination.target,
	);
	await writer.append(source);
	await writer.finish();
	await writer.saveFile();

	storage.reopen();
	await assertVoltage(writer.info().id, 0, undefined, nominalVolts);
	for (const file of [
		destination.file(),
		await disk.exportRecording(writer.info().id),
	]) {
		assert.equal((await readArchiveHeader(file)).header.conversionVersion, 2);
		const restored = await disk.importRecording(file);
		await assertVoltage(restored.id, 0, undefined, nominalVolts);
	}
});

test("an unrecognized IndexedDB conversion version blocks replay and export", async (t) => {
	const { raw, ...item } = scaleFrame(153);
	const entry = {
		id: "future-conversion",
		started: frame.time,
		count: 1,
		bytes: raw.byteLength,
		complete: true,
		conversionVersion: 3,
		settings,
		frames: [{ ...item, raw: raw.buffer }],
	};
	mockStorage(t, entry);
	await assert.rejects(readRecord(entry.id, 0), /conversion version/i);
	await assert.rejects(disk.exportRecording(entry.id), /conversion version/i);
});

test("archive round-trip retains applied calibration and rejects invalid calibration", async (t) => {
	mockStorage(t);
	const calibration = {
		name: "Bench scope and probe",
		date: "2026-03-01T10:00:00.000Z",
		reference: "Bench DMM",
		entries: [
			{
				channel: 0,
				volts: 1,
				probe: 10,
				position: 128,
				ac: false,
				bandwidth: false,
				slot: 2,
				measured: [-5, 5],
				referenceVolts: [-2.5, 5],
			},
		],
	};
	const source = scaleFrame(128, 2);
	const writer = await createRecording(settings, 2 * source.raw.byteLength);
	await writer.append(scaleFrame(128));
	await writer.append({ ...source, settings: { ...settings, calibration } });
	await writer.finish();
	const archive = await disk.exportRecording(writer.info().id);
	const restored = await disk.importRecording(archive);
	await assertVoltage(restored.id, 0, undefined, 0);
	const applied = await assertVoltage(restored.id, 1, undefined, 1.25);
	assert.deepEqual(applied.calibration, calibration);
	const bad = await alterArchiveHeader(archive, (header) => {
		const { calibration } = header.settings[header.frames[1].settings];
		calibration.entries[0].measured = [1, 1];
	});
	await assert.rejects(
		disk.importRecording(bad),
		/invalid acquisition settings/i,
	);
	assert.equal((await listRecordings()).length, 2);
});

test("investigation archives preserve coincident markers, applied sample bounds, gaps and absolute sequence", async (t) => {
	const storage = mockStorage(t);
	const { writer } = await archiveSource(investigation);
	const committing = storage.holdCommit();
	const finishing = writer.finish();
	const release = await committing;
	assert.equal(writer.info().complete, false);
	release();
	await finishing;
	const finished = writer.info();
	assert.equal(finished.complete, true);
	assert.equal(finished.count, 2);
	assert.deepEqual(finished.investigation, {
		...investigation,
		markers: [
			{ index: 0, ...archiveEvents[0][0] },
			{ index: 0, ...archiveEvents[0][1] },
			{ index: 1, ...archiveEvents[1][0] },
		],
		gaps: [
			{ index: 0, skipped: 16 },
			{ index: 1, skipped: 1 },
		],
	});
	storage.reopen();
	assert.deepEqual(await listRecordings(), [finished]);
	const archive = await disk.exportRecording(finished.id);
	const imported = await disk.importRecording(archive);
	assert.deepEqual(imported, { ...finished, id: imported.id });
	assert.equal((await readRecord(imported.id, 0)).sequence, 17);
	assert.equal((await readRecord(imported.id, 1)).sequence, 19);
	assert.deepEqual(
		await (await disk.exportRecording(imported.id)).arrayBuffer(),
		await archive.arrayBuffer(),
	);
});

test("a guarded chain records both delays and suppresses starts inside holdoff", async (t) => {
	mockStorage(t);
	const raw = new Uint8Array(captureLayout(settings).bytes);
	for (const start of [10, 20, 30]) {
		raw.fill(228, start, start + 2);
		raw.fill(228, start + 5, start + 6);
	}
	const record = { ...frame, raw: new DataView(raw.buffer) };
	const us = intervalUs(settings);
	const rising = { channel: 1, slope: "rising", level: 0 };
	const condition = {
		kind: "sequence",
		first: rising,
		second: { ...rising, slope: "falling" },
		minUs: 2 * us,
		maxUs: 2 * us,
		third: { ...rising, minUs: 3 * us, maxUs: 3 * us },
		guard: { channel: 1, level: 0, state: "high" },
		holdoffUs: 15 * us,
	};
	const capture = captureEvents(settings, condition, {
		count: 2,
		before: 0,
		after: 0,
	});
	await capture.observe(record, {
		channels: [1],
		values: decode(record.raw, settings, true),
		us,
	});
	assert.equal(capture.done, true);
	const saved = await capture.finish();
	const restored = await disk.importRecording(
		await disk.exportRecording(saved.id),
	);
	const { settings: criteria, markers } = restored.investigation;
	assert.deepEqual(JSON.parse(criteria), condition);
	assert.deepEqual(
		markers.map(({ start, end }) => [start, end]),
		[
			[10, 16],
			[30, 36],
		],
	);
	assert.match(markers[0].detail, /A→B .*B→C /);
});

test("CAN event archives preserve the fault criteria and matched waveform evidence", async (t) => {
	mockStorage(t);
	const waveform = canFixture([
		{ id: 0x234, data: [0x00] },
		{ id: 0x123, data: [0xa5], fault: "crc" },
	]);
	const raw = new Uint8Array(captureLayout(settings).bytes).fill(228);
	for (const [index, bit] of waveform.entries()) raw[index] = bit * 228;
	const record = { ...frame, raw: new DataView(raw.buffer) };
	const us = intervalUs(settings);
	const condition = {
		kind: "protocol",
		protocol: "can",
		input: 1,
		bitrate: 1e6 / 10 / us,
		threshold: 0,
		dominantHigh: false,
		fault: "crc",
	};
	const capture = captureEvents(settings, condition, {
		count: 1,
		before: 0,
		after: 0,
	});
	await capture.observe(record, {
		channels: [1],
		values: decode(record.raw, settings, true),
		us,
	});
	const saved = await capture.finish();
	const restored = await disk.importRecording(
		await disk.exportRecording(saved.id),
	);
	assert.deepEqual((await readRecord(restored.id, 0)).raw, record.raw);
	const { description, settings: criteria, markers } = restored.investigation;
	assert.deepEqual(JSON.parse(criteria), condition);
	assert.match(description, /Classic CAN CRC error.*CH1.*dominant low/);
	assert.equal(markers.length, 1);
	const [hit] = markers;
	assert.equal(hit.index, 0);
	assert.ok(hit.start > 120 && hit.end <= waveform.length);
	assert.match(hit.detail, /0x123.*A5.*CRC error/i);
});

test("archive import rejects malformed investigation metadata without adding a recording", async (t) => {
	mockStorage(t);
	const { source } = await archiveSource(investigation);
	const archive = await disk.exportRecording(source.id);
	for (const change of [
		(meta) => {
			meta.count = 129;
		},
		(meta) => {
			meta.count = 2;
		},
		(meta) => {
			meta.before = -1;
		},
		(meta) => {
			meta.after = 129;
		},
		(meta) => {
			meta.description = 42;
		},
		(meta) => {
			meta.settings = "not JSON";
		},
		(meta) => {
			meta.settings = JSON.stringify("x".repeat(65536));
		},
		(meta) => {
			meta.markers[0].detail = "x".repeat(8192);
		},
		(meta) => {
			meta.markers[1].start = 41;
		},
		(meta) => {
			meta.markers[1].end = meta.markers[1].start;
		},
		(meta) => {
			meta.markers[2].index = 2;
		},
		(meta) => {
			meta.markers[2].end = 8193;
		},
		(meta) => {
			meta.gaps.shift();
		},
		(meta) => {
			meta.gaps[1].skipped = 2;
		},
		(meta) => {
			meta.gaps.push({ index: 2, skipped: 1 });
		},
	]) {
		await assert.rejects(
			disk.importRecording(
				await alterArchiveHeader(archive, ({ investigation }) => {
					change(investigation);
				}),
			),
			/invalid recording archive/i,
		);
	}
	assert.deepEqual(await listRecordings(), [source]);
});

test("invalid settings or a malformed later frame prevents import of the entire archive", async (t) => {
	mockStorage(t);
	const { source } = await archiveSource();
	const archive = await disk.exportRecording(source.id);
	for (const change of [
		(header) => {
			header.conversionVersion = 3;
		},
		(header) => {
			header.conversionVersion = null;
		},
		(header) => {
			header.conversionVersion = "2";
		},
		(header) => {
			header.settings[0].legacyScale = true;
		},
		(header) => {
			header.complete = "true";
		},
		(header) => {
			header.faults[0].sample = 8192;
		},
		(header) => {
			header.faults[0].index = 2;
		},
		(header) => {
			header.faults.push(header.faults[0]);
		},
		(header) => {
			header.frames[1].settings = header.settings.length;
		},
		(header) => {
			header.frames[1].triggered = "false";
		},
		(header) => {
			header.frames[1].bytes--;
		},
		(header) => {
			header.settings[header.frames[1].settings].channels[1].probe = null;
		},
	]) {
		await assert.rejects(
			disk.importRecording(await alterArchiveHeader(archive, change)),
			/invalid recording archive/i,
		);
	}
	assert.deepEqual(await listRecordings(), [source]);
});

test("an empty interrupted recording remains empty and unfinished when imported", async (t) => {
	mockStorage(t);
	await createRecording(settings, 1024 * 1024);
	const [source] = await listRecordings();
	const imported = await disk.importRecording(
		await disk.exportRecording(source.id),
	);
	assert.deepEqual(imported, { ...source, id: imported.id });
	await assert.rejects(readRecord(imported.id, 0), /frame not found/i);
});

test("a truncated, invalid, or oversized archive is rejected without adding any recordings", async (t) => {
	mockStorage(t);
	const { source } = await archiveSource();
	const archive = await disk.exportRecording(source.id);
	const oneMiB = new Blob([new Uint8Array(1024 * 1024)]);
	for (const malformed of [
		new Blob(["not a recording archive"]),
		archive.slice(0, 10),
		archive.slice(0, archive.size - 1),
		new Blob([archive, Uint8Array.of(0)]),
		new Blob(Array(160).fill(oneMiB)),
	]) {
		await assert.rejects(disk.importRecording(malformed), /archive/i);
	}
	assert.deepEqual(await listRecordings(), [source]);
});
