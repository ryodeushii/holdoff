import assert from "node:assert/strict";
import test from "node:test";
import { loadSweep, saveSweep } from "../src/sweep-file.ts";

const plan = {
	start: 100,
	end: 1000,
	count: 4,
	dwellMs: 100,
	minimumCycles: 8,
	log: false,
	reference: 2,
	response: 4,
};
const point = {
	hz: 100,
	elapsedMs: 107,
	gainDb: -6,
	phaseDeg: -45,
	referenceVpp: 1,
	responseVpp: 0.5,
};
const record = {
	plan,
	points: [point, { hz: 400, elapsedMs: 109, issue: "Reference clipped" }],
	vpp: 1,
	offset: 0,
};
test("partial sweep playback preserves order and gaps", () =>
	assert.deepEqual(loadSweep(saveSweep(record)), record));

test("summary-only legacy files open without evidence or a repeat", () => {
	const { minimumCycles: _, ...oldPlan } = plan;
	const replay = loadSweep(
		JSON.stringify({
			format: "open-hantek/sweep-1",
			...record,
			plan: oldPlan,
		}),
	);
	assert.equal(replay.plan.minimumCycles, 4);
	assert.deepEqual(replay.points, record.points);
	assert.equal(replay.repeat, undefined);
});

const raw = new DataView(new ArrayBuffer(8192));
raw.setUint8(32, 127);
raw.setUint8(33, 255);
const invalidWithEvidence = {
	hz: 100,
	elapsedMs: 110,
	issue: "Response CH4 is clipped.",
	evidence: {
		raw,
		triggered: false,
		timeUs: 10000,
		firstSample: 16,
		endSample: 4096,
		fittedSamples: 4080,
		reference: { channel: 2, enabled: true, volts: 0.2, ac: false, probe: 1 },
		response: { channel: 4, enabled: true, volts: 0.5, ac: true, probe: 10 },
	},
};

test("saved sweep evidence retains raw codes, channel settings and the separate repeat", () => {
	const original = {
		...record,
		points: [invalidWithEvidence],
		repeat: {
			vpp: 0.5,
			offset: 0.1,
			point: { ...point, evidence: invalidWithEvidence.evidence },
		},
	};
	const replay = loadSweep(saveSweep(original));
	assert.deepEqual(replay, original);
	assert.equal(replay.points[0].evidence.raw.getUint8(32), 127);
	assert.equal(replay.repeat.point.evidence.raw.getUint8(33), 255);
});

test("replay rejects evidence with wrong lane assignments, depth or fit span", () => {
	const original = { ...record, points: [invalidWithEvidence] };
	for (const patch of [
		{ raw: btoa("short") },
		{ reference: { ...invalidWithEvidence.evidence.reference, channel: 4 } },
		{ fittedSamples: 20 },
		{ fittedSamples: 4096 },
		{ timeUs: 0.25 },
	]) {
		const saved = JSON.parse(saveSweep(original));
		Object.assign(saved.points[0].evidence, patch);
		assert.throws(() => loadSweep(JSON.stringify(saved)));
	}
	assert.throws(() =>
		loadSweep(
			saveSweep({
				...original,
				repeat: { vpp: 1, offset: 0, point: { ...point, hz: 400 } },
			}),
		),
	);
});
test("replay rejects inconsistent frequency, levels and measurements", () => {
	for (const patch of [
		{ vpp: 9 },
		{ points: [] },
		{ points: [{ ...point, hz: 101 }] },
		{ points: [{ ...point, phaseDeg: 181 }] },
		{ points: [{ ...point, issue: "no signal" }] },
		{ points: [{ hz: 100, elapsedMs: 1, issue: "=1+1" }] },
	])
		assert.throws(() => loadSweep(saveSweep({ ...record, ...patch })));
});
