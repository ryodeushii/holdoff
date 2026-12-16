import assert from "node:assert/strict";
import test from "node:test";
import { inspectionLog, serializeInspection } from "../src/inspection.ts";
import {
	compareLiveVerdicts,
	liveVerdicts,
	parseLiveVerdicts,
} from "../src/inspection-verdicts.ts";
import { conversionProfile } from "../src/record.ts";
import { defaults } from "../src/settings.ts";

const recording = { started: 100, count: 2, complete: true };
const frame = (sequence, values, usbCompletedMs = 100 + sequence / 2) => ({
	name: `Frame ${sequence}`,
	channels: [4],
	values: [Float64Array.from(values)],
	us: 1,
	ranges: [1],
	triggered: false,
	acquisition: {
		profile: conversionProfile,
		settings: defaults,
		sequence,
		usbCompletedMs,
	},
});
const frames = [frame(1, [0, 0, 0, 0]), frame(2, [0, 0, 1.5, 0])];
const check = {
	spec: {
		channel: 4,
		startUs: 0,
		endUs: 4,
		metric: ["period", "Period", "µs"],
	},
	comparison: {
		frame: frames[0],
		input: 4,
		reference: 4,
		alignment: "start",
		shiftUs: 0,
		tolerance: 1,
	},
};
const inspection = serializeInspection(check);

function baseline(source = frames) {
	const log = inspectionLog(check);
	return parseLiveVerdicts(
		JSON.stringify(
			liveVerdicts(
				inspection,
				recording.started,
				source.map(({ acquisition, ...rest }) => ({
					sequence: acquisition.sequence,
					time: acquisition.usbCompletedMs,
					...log.visit({ ...rest, acquisition }),
				})),
			),
		),
	);
}
function compare({
	source = frames,
	live = baseline(),
	meta = recording,
} = {}) {
	const replay = inspectionLog(check);
	const comparison = compareLiveVerdicts(live, inspection, inspection, meta);
	for (const item of source) comparison.visit(item, replay.visit(item));
	return comparison.result();
}

test("portable evidence verifies committed frames and reports the first failure sample", () => {
	const result = compare({
		source: frames.map((f) => ({ ...f, name: "Replay" })),
	});
	assert.equal(result.state, "agree");
	assert.match(result.detail, /2 frames/);
	assert.match(result.detail, /first failure.*#2.*sample 2/i);
});

test("equal aggregate counts cannot hide changed failure positions or reasons", () => {
	const changed = compare({ source: [frames[0], frame(2, [0, 1.5, 0, 0])] });
	assert.equal(changed.state, "different");
	assert.match(changed.detail, /live.*sample 2.*replay.*sample 1/i);

	const live = baseline();
	live.frames[1].reason = "Different check";
	assert.equal(compare({ live }).state, "different");
});

test("absent coverage or changed frame provenance cannot report agreement", () => {
	assert.equal(compare({ source: frames.slice(0, 1) }).state, "unverified");
	assert.equal(
		compare({ source: [frames[0], frame(2, [0, 0, 1.5, 0], 102)] }).state,
		"unverified",
	);
	const gap = [frame(1, [NaN, 0, 0, 0]), frames[1]];
	assert.equal(
		compare({ source: gap, live: baseline(gap) }).state,
		"unverified",
	);
	assert.throws(
		() => compare({ meta: { ...recording, complete: false } }),
		/unfinished/i,
	);
	assert.throws(
		() => compare({ meta: { ...recording, started: 101 } }),
		/recording/i,
	);
	assert.throws(
		() => compare({ meta: { ...recording, count: 3 } }),
		/every frame/i,
	);
});

test("definition formatting and property order do not alter frozen test identity", () => {
	const reordered = JSON.stringify(
		Object.fromEntries(Object.entries(JSON.parse(inspection)).reverse()),
		null,
		2,
	);
	const comparison = compareLiveVerdicts(
		baseline(),
		reordered,
		inspection,
		recording,
	);
	const log = inspectionLog(check);
	for (const item of frames) comparison.visit(item, log.visit(item));
	assert.equal(comparison.result().state, "agree");
});

test("offline input rejects an incompatible frozen test and malformed evidence", () => {
	const other = serializeInspection({
		...check,
		spec: { ...check.spec, endUs: 5 },
	});
	const otherProfile = { ...baseline(), profile: "another-profile" };
	assert.throws(() => compare({ live: otherProfile }), /conversion profile/i);
	const live = baseline();
	for (const definitions of [
		[other, inspection],
		[inspection, other],
	]) {
		assert.throws(
			() => compareLiveVerdicts(live, ...definitions, recording),
			/frozen test/i,
		);
	}
	assert.throws(() =>
		parseLiveVerdicts(JSON.stringify({ ...live, frames: [] })),
	);
	assert.throws(() =>
		parseLiveVerdicts(
			JSON.stringify({ ...live, frames: [live.frames[1], live.frames[0]] }),
		),
	);
	assert.throws(() =>
		parseLiveVerdicts(
			JSON.stringify({ ...live, frames: [{ ...live.frames[0], sample: -1 }] }),
		),
	);
});
