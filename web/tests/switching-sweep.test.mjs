import assert from "node:assert/strict";
import test from "node:test";
import { defaults, intervalUs } from "../src/settings.ts";
import { frequencies, measureSweepPoint, switchCapture } from "../src/sweep.ts";
import { loadSweep, saveSweep } from "../src/sweep-file.ts";
import { defaultSwitching } from "../src/switching.ts";
import { switchingCsv } from "../src/switching-plots.ts";

const plan = {
	start: 1000,
	end: 100000,
	count: 3,
	log: true,
	dwellMs: 100,
	minimumCycles: 4,
	reference: 4,
	response: 3,
	switching: { spec: defaultSwitching, duty: 50, phase: 0 },
};
function makePoint(hz, high = 3.3) {
	const settings = {
		...defaults,
		...switchCapture(hz, 4, 50),
		channels: defaults.channels.map((c) => ({ ...c, volts: 1 })),
	};
	const raw = new DataView(new ArrayBuffer(settings.samples * 2));
	const period = 1e6 / hz,
		delay = period * 0.1;
	// Drive CH4 (lane 1), collector CH3 (lane 0); leave invalid Auto prefix and RAM tail at zero.
	for (let i = 16; i < settings.samples - 4; i++) {
		const t = i * intervalUs(settings);
		raw.setUint8(i * 2 + 1, t % period < period / 2 ? 200 : 128);
		raw.setUint8(
			i * 2,
			(t + period - delay) % period < period / 2
				? 128
				: Math.round(128 + high * 24.90234375),
		);
	}
	return {
		hz,
		elapsedMs: 200,
		...measureSweepPoint(raw, settings, false, hz, 4, defaultSwitching),
	};
}

test("square response retains physical channel order and excludes stale ADC slots", () => {
	const p = makePoint(1000);
	assert.equal(p.switching.logic, "pass");
	assert.ok(Math.abs(p.switching.delayUs - 100) < 1);
	assert.ok(Math.abs(p.switching.oppositeDelayUs - 100) < 1);
	assert.equal(p.evidence.firstSample, 16);
	assert.equal(p.evidence.endSample, 32764);
	const low = makePoint(10000, 1.9);
	assert.equal(low.switching.logic, "fail");
	assert.ok(low.switching.maxV < 2.31);
	assert.ok(low.issue);
});
test("a valid but unrelated drive cannot qualify a sweep point", () => {
	const { raw, timeUs } = makePoint(1000).evidence;
	const settings = {
		...defaults,
		timeUs,
		samples: 32768,
		channels: defaults.channels.map((c) => ({ ...c, volts: 1 })),
	};
	const wrong = measureSweepPoint(
		raw,
		settings,
		false,
		2000,
		4,
		defaultSwitching,
	);
	assert.match(wrong.issue, /does not match 2000 Hz/);
	assert.equal(wrong.switching, undefined);
	assert.equal(wrong.evidence.raw, raw);
});
test("replay recomputes switched results from evidence and exports thresholds and failures", () => {
	const points = [makePoint(1000), makePoint(10000, 1.9)];
	const saved = JSON.parse(saveSweep({ plan, vpp: 3, offset: 1.5, points }));
	saved.points[0].switching.delayUs = 8765;
	saved.points[1].switching.logic = "pass";
	const restored = loadSweep(JSON.stringify(saved));
	assert.deepEqual(restored.points[0].switching, points[0].switching);
	assert.equal(restored.points[1].switching.logic, "fail");
	assert.deepEqual(restored.plan, plan);
	const csv = switchingCsv(restored.points, plan);
	assert.match(csv, /drive_edge,output_edge/);
	assert.match(csv, /"fail"/);
	assert.match(csv, /0.99,2.31/);
	delete saved.points[0].evidence;
	assert.throws(() => loadSweep(JSON.stringify(saved)));
});
test("switching plan rejects unresolved narrow pulses, bad polarity and missing inputs before generation", () => {
	assert.deepEqual(frequencies(plan), [1000, 10000, 100000]);
	for (const patch of [
		{ reference: null, response: null },
		{ end: 12000000, switching: { ...plan.switching, duty: 1 } },
		{
			switching: {
				...plan.switching,
				spec: { ...defaultSwitching, outputEdge: "bad" },
			},
		},
	])
		assert.throws(() => frequencies({ ...plan, ...patch }));
});
