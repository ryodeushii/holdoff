import assert from "node:assert/strict";
import test from "node:test";
import { HistoryRing, MiB, validRetention } from "../src/history.ts";
import { defaults } from "../src/settings.ts";

function frame(sequence, time = sequence * 20) {
	return {
		sequence,
		time,
		settings: defaults,
		raw: new DataView(new ArrayBuffer(65536)),
		triggered: true,
	};
}

test("raw budget wraps repeatedly while previous bookmarks keep the original transfer", () => {
	const bookmark = frame(1);
	bookmark.raw.setUint8(0, 177);
	const history = new HistoryRing(bookmark, { seconds: 60, memory: 1 });
	for (let i = 2; i <= 51; i++) history.push(frame(i));
	assert.equal(history.bytes, MiB);
	assert.equal(history.length, 16);
	assert.deepEqual(
		Array.from({ length: 16 }, (_, i) => history.at(i).sequence),
		Array.from({ length: 16 }, (_, i) => 36 + i),
	);
	assert.equal(bookmark.raw.getUint8(0), 177);
	assert.throws(() => history.at(-1), RangeError);
	assert.throws(() => history.at(16), RangeError);
});
test("retention is elapsed host time, including trigger waits, not a frame count", () => {
	const history = new HistoryRing(frame(1, 0), { seconds: 1, memory: 1 });
	history.push(frame(2, 980));
	history.push(frame(3, 1000));
	assert.equal(history.length, 3);
	history.push(frame(4, 1001));
	assert.equal(history.at(0).sequence, 2);
	const latest = frame(5, 10000);
	history.push(latest);
	assert.equal(history.length, 1);
	assert.equal(history.at(0), latest);
	assert.equal(history.bytes, 65536);
});
test("invalid preferences cannot defeat the raw memory cap", () => {
	for (const value of [
		null,
		{},
		{ seconds: 0, memory: 1 },
		{ seconds: 60, memory: Infinity },
		{ seconds: 1, memory: 1025 },
		{ seconds: 1.5, memory: 4 },
	])
		assert.equal(validRetention(value), false);
});
