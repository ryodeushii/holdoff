import assert from "node:assert/strict";
import test from "node:test";
import { intervalUs } from "../src/settings.ts";
import { switchCapture } from "../src/sweep.ts";
import { loadSweep, maxSweepFileBytes, saveSweep } from "../src/sweep-file.ts";
import { defaultSwitching } from "../src/switching.ts";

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
test("partial sweep playback preserves order and gaps", () => {
	assert.deepEqual(loadSweep(saveSweep(record)), record);
	assert.deepEqual(loadSweep(saveSweep({ ...record, repeats: [] })), record);
});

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
	assert.equal(replay.repeats, undefined);
});

test("legacy single-repeat files retain summary-only results", () => {
	const repeat = { vpp: 0.5, offset: 0.1, point };
	for (const version of [1, 2]) {
		const replay = loadSweep(
			JSON.stringify({
				format: `open-hantek/sweep-${version}`,
				...record,
				repeat,
			}),
		);
		assert.deepEqual(replay.points, record.points);
		assert.deepEqual(replay.repeats, [repeat]);
	}
});

function captured({
	hz = 100,
	phase = -45,
	referencePeak = 64,
	clip = false,
} = {}) {
	const timeUs = 10000;
	const samples = 4096;
	const raw = new DataView(new ArrayBuffer(2 * samples));
	const step = (2 * Math.PI * hz * intervalUs({ timeUs })) / 1e6;
	const phaseRad = (phase * Math.PI) / 180;
	for (let i = 16; i < samples; i++) {
		const t = step * i;
		raw.setUint8(2 * i, Math.round(128 + referencePeak * Math.sin(t)));
		raw.setUint8(
			2 * i + 1,
			clip ? 255 : Math.round(128 + 32 * Math.sin(t + phaseRad)),
		);
	}
	return {
		hz,
		elapsedMs: 110,
		evidence: {
			raw,
			triggered: false,
			timeUs,
			firstSample: 16,
			endSample: samples,
			fittedSamples: samples - 16,
			reference: { channel: 2, enabled: true, volts: 0.2, ac: false, probe: 1 },
			response: { channel: 4, enabled: true, volts: 0.2, ac: true, probe: 1 },
		},
	};
}

const points = [captured(), captured({ hz: 400 })];
const repeats = [
	{ vpp: 0.5, offset: 0.1, point: captured({ phase: 179 }) },
	{ vpp: 0.7, offset: -0.1, point: captured({ phase: -179 }) },
	{ vpp: 1, offset: 0, point: captured({ referencePeak: 1 }) },
	{ vpp: 1, offset: 0, point: captured({ hz: 400, clip: true }) },
];
const multi = { ...record, points, repeats };

test("sweep-3 preserves partial order and refits all points and trials from ADC codes", () => {
	const file = JSON.parse(saveSweep(multi));
	assert.equal(file.format, "open-hantek/sweep-3");
	assert.equal(file.repeat, undefined);
	for (const p of [...file.points, ...file.repeats.map(({ point }) => point)]) {
		Object.assign(p, {
			gainDb: 200,
			phaseDeg: 0,
			referenceVpp: 3,
			issue: "Stale",
		});
		p.evidence.fittedSamples = 1;
	}
	const replay = loadSweep(JSON.stringify(file));
	assert.deepEqual(
		replay.points.map(({ hz }) => hz),
		[100, 400],
	);
	assert.ok(Math.abs(replay.points[0].gainDb + 6.02) < 0.04);
	assert.ok(Math.abs(replay.points[0].phaseDeg + 45) < 0.2);
	assert.equal(replay.points[0].issue, undefined);
	assert.equal(replay.points[0].evidence.reference.channel, 2);
	assert.equal(replay.points[0].evidence.response.ac, true);
	assert.equal(
		replay.points[0].evidence.raw.getUint8(32),
		points[0].evidence.raw.getUint8(32),
	);
	assert.ok(replay.points[0].evidence.fittedSamples > 1);
	assert.deepEqual(
		replay.repeats.map(({ vpp, offset, point }) => [vpp, offset, point.hz]),
		[
			[0.5, 0.1, 100],
			[0.7, -0.1, 100],
			[1, 0, 100],
			[1, 0, 400],
		],
	);
	assert.ok(Math.abs(replay.repeats[0].point.phaseDeg - 179) < 0.2);
	assert.ok(Math.abs(replay.repeats[1].point.phaseDeg + 179) < 0.2);
	assert.match(replay.repeats[2].point.issue, /Reference CH2/);
	assert.match(replay.repeats[3].point.issue, /Response CH4 is clipped/);
	assert.equal(replay.repeats[3].point.evidence.raw.getUint8(33), 255);
});

test("older sine formats refit ADC-backed points and their single repeat", () => {
	const file = JSON.parse(
		saveSweep({ ...multi, repeats: repeats.slice(0, 1) }),
	);
	assert.equal(file.format, "open-hantek/sweep-2");
	assert.equal(file.repeat.point.hz, 100);
	for (const version of [1, 2]) {
		file.format = `open-hantek/sweep-${version}`;
		const replay = loadSweep(JSON.stringify(file));
		assert.ok(Math.abs(replay.points[0].gainDb + 6.02) < 0.04);
		assert.ok(Math.abs(replay.repeats[0].point.phaseDeg - 179) < 0.2);
	}
});

test("switching-1 still saves and reopens its single repeat", () => {
	const plan = {
		...record.plan,
		switching: { spec: defaultSwitching, duty: 50, phase: 0 },
	};
	const { samples, timeUs } = switchCapture(100, plan.minimumCycles, 50);
	const square = captured();
	square.evidence = {
		...square.evidence,
		timeUs,
		raw: new DataView(new ArrayBuffer(2 * samples)),
		response: { ...square.evidence.response, ac: false },
	};
	const repeat = { vpp: 1, offset: 0, point: square };
	const original = { ...record, plan, points: [square], repeats: [repeat] };
	const file = JSON.parse(saveSweep(original));
	assert.equal(file.format, "open-hantek/switching-1");
	assert.equal(file.repeat.point.hz, 100);
	assert.equal(file.repeats, undefined);
	assert.match(
		loadSweep(JSON.stringify(file)).repeats[0].point.issue,
		/clipping/,
	);
	assert.equal(
		loadSweep(saveSweep({ ...original, repeats: [] })).repeats,
		undefined,
	);
	assert.throws(() => saveSweep({ ...original, repeats: [repeat, repeat] }));
});

test("raw sweep replay retains historical scale and refits versioned captures", () => {
	const file = JSON.parse(saveSweep(multi));
	const old = loadSweep(JSON.stringify(file));
	file.points[0].evidence.conversionVersion = 2;
	const current = loadSweep(JSON.stringify(file));
	assert.ok(
		Math.abs(
			current.points[0].referenceVpp / old.points[0].referenceVpp -
				24.15 / 24.90234375,
		) < 1e-10,
	);
	assert.equal(
		loadSweep(saveSweep(old)).points[0].referenceVpp,
		old.points[0].referenceVpp,
	);
});

test("replay rejects malformed ADC evidence", () => {
	for (const patch of [
		{ raw: btoa("short") },
		{ conversionVersion: 3 },
		{ conversionVersion: null },
		{ raw: "***" },
		{ raw: null },
		{ reference: { ...points[0].evidence.reference, channel: 4 } },
		{ timeUs: 0.25 },
		{ triggered: "false" },
	]) {
		const saved = JSON.parse(saveSweep(multi));
		Object.assign(saved.points[0].evidence, patch);
		assert.throws(() => loadSweep(JSON.stringify(saved)));
	}
});

test("sweep-3 rejects missing raw, mixed repeat schemas and invalid trials", () => {
	for (const tamper of [
		(f) => delete f.points[0].evidence,
		(f) => delete f.repeats[0].point.evidence.raw,
		(f) => {
			f.repeats[0].point.hz = 700;
		},
		(f) => {
			f.repeats[0].offset = "0.1";
		},
		(f) => {
			f.repeats[0] = null;
		},
		(f) => {
			f.repeats = "not a list";
		},
		(f) => {
			f.repeats = [];
		},
		(f) => {
			f.repeat = f.repeats[0];
		},
	]) {
		const file = JSON.parse(saveSweep(multi));
		tamper(file);
		assert.throws(() => loadSweep(JSON.stringify(file)));
	}
});

test("sweep-3 accepts a single trial but cannot save multiple summary-only trials", () => {
	const file = JSON.parse(saveSweep(multi));
	file.repeats.length = 1;
	assert.equal(loadSweep(JSON.stringify(file)).repeats.length, 1);
	assert.throws(() =>
		saveSweep({
			...multi,
			repeats: [...repeats, { vpp: 1, offset: 0, point }],
		}),
	);
});

test("the total additional trial count and file size are bounded", () => {
	const atLimit = {
		...multi,
		repeats: Array.from({ length: 128 }, (_, i) => repeats[i % repeats.length]),
	};
	const file = JSON.parse(saveSweep(atLimit));
	assert.equal(loadSweep(JSON.stringify(file)).repeats.length, 128);
	file.repeats.push(file.repeats[0]);
	assert.throws(() => loadSweep(JSON.stringify(file)));
	assert.throws(() =>
		saveSweep({ ...atLimit, repeats: [...atLimit.repeats, repeats[0]] }),
	);
	assert.throws(() =>
		loadSweep(" ".repeat(maxSweepFileBytes) + saveSweep(record)),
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
