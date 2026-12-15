import assert from "node:assert/strict";
import test from "node:test";
import { createRecording, listRecordings, readRecord } from "../src/disk.ts";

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
