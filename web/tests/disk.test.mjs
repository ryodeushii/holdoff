import assert from "node:assert/strict";
import test from "node:test";
import * as disk from "../src/disk.ts";
import { captureLayout } from "../src/settings.ts";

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
function mockStorage(t) {
	const stores = new Map();
	let commitError;
	let holdCommit;
	const db = {
		createObjectStore(name, options) {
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
	useIndexedDB(t, {
		open() {
			const req = { result: db };
			queueMicrotask(() => {
				if (stores.size === 0) req.onupgradeneeded();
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

async function archiveSource() {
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
	const writer = await createRecording(firstSettings, 1024 * 1024);
	for (const [i, item] of captured.entries())
		await writer.append(item, i === 1 ? 0 : undefined);
	return { writer, captured, source: (await listRecordings())[0] };
}

test("archives replay all committed raw frames and applied settings without replacing the source", async (t) => {
	mockStorage(t);
	const { captured, source } = await archiveSource();
	const archive = await disk.exportRecording(source.id);
	const imported = await disk.importRecording(archive);
	assert.notEqual(imported.id, source.id);
	assert.deepEqual(imported.faults, [{ index: 1, sample: 0 }]);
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

async function alterArchiveHeader(file, change) {
	const prefix = new Uint8Array(await file.slice(0, 12).arrayBuffer());
	const view = new DataView(prefix.buffer);
	const end = 12 + view.getUint32(8, true);
	const header = JSON.parse(await file.slice(12, end).text());
	change(header);
	const replacement = new TextEncoder().encode(JSON.stringify(header));
	view.setUint32(8, replacement.byteLength, true);
	return new Blob([prefix, replacement, file.slice(end)]);
}

test("invalid settings or a malformed later frame prevents import of the entire archive", async (t) => {
	mockStorage(t);
	const { source } = await archiveSource();
	const archive = await disk.exportRecording(source.id);
	for (const change of [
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
