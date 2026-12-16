import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serialize } from "../src/record.ts";
import { saveSweep } from "../src/sweep-file.ts";

const script = fileURLToPath(
	new URL("../../scripts/qualify.mjs", import.meta.url),
);
function run(t, mode, text, ...args) {
	const directory = mkdtempSync(join(tmpdir(), "hantek-qualification-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const file = join(directory, "capture.json");
	writeFileSync(file, text);
	return spawnSync(process.execPath, [script, mode, file, ...args], {
		encoding: "utf8",
	});
}

function session(frame) {
	return serialize(frame, {
		first: 0,
		span: frame.values[0].length,
		cursor: 0,
		shifts: [0, 0, 0, 0, 0],
		math: "",
	});
}

test("plateau uses physical CH4 bytes, preserves sample classes and refuses Auto gaps", (t) => {
	const bytes = new Uint8Array(32 * 4);
	for (let i = 0; i < 32; ++i) bytes[i * 4 + 3] = 100 + (i % 4) * 3;
	const frame = {
		channels: [1, 2, 4],
		us: 0.8,
		ranges: [1, 1, 1],
		triggered: false,
		values: Array.from({ length: 3 }, () => new Float64Array(32)),
		raw: new DataView(bytes.buffer),
	};
	const text = session(frame);
	const result = run(t, "plateau", text, 4, 17, 26);
	assert.equal(result.status, 0, result.stderr);
	const { classes, spreadCodes } = JSON.parse(result.stdout);
	assert.ok(classes.every((entry) => !("meanResidualCode" in entry)));
	assert.deepEqual(
		classes.map(({ count, meanCode }) => [count, meanCode]),
		[
			[2, 100],
			[3, 103],
			[2, 106],
			[2, 109],
		],
	);
	assert.equal(spreadCodes, 9);
	const complete = run(t, "plateau", text, 4, 17, 25);
	assert.equal(complete.status, 0, complete.stderr);
	assert.deepEqual(
		JSON.parse(complete.stdout).classes.map((entry) => entry.meanResidualCode),
		[-4.5, -1.5, 1.5, 4.5],
	);
	const stale = run(t, "plateau", text, 4, 15, 26);
	assert.notEqual(stale.status, 0);
	assert.match(stale.stderr, /valid sample window/i);
});

test("periodic estimate finds the observed period and relative tone amplitudes from bytes", (t) => {
	const period = 62;
	const data = Uint8Array.from({ length: 1024 }, (_, i) => {
		const phase = (2 * Math.PI * i) / period;
		return Math.round(130 + 60 * Math.sin(phase) + 15 * Math.cos(3 * phase));
	});
	const text = session({
		channels: [3],
		us: 1,
		ranges: [1],
		triggered: true,
		values: [new Float64Array(data.length)],
		raw: new DataView(data.buffer),
	});
	const result = run(t, "periodic", text, 3, 16_000, 1, 3);
	assert.equal(result.status, 0, result.stderr);
	const { periodSamples, correlation, tones } = JSON.parse(result.stdout);
	assert.equal(periodSamples, 62);
	assert.equal(correlation, 1);
	assert.ok(Math.abs(tones[0].peakCodes - 60) < 0.2);
	assert.ok(Math.abs(tones[1].peakCodes - 15) < 0.2);
});

test("sweep refits reversed channel order instead of trusting reported gain and phase", (t) => {
	const raw = new DataView(new ArrayBuffer(8192));
	for (let i = 0; i < 4096; ++i) {
		const phase = (2 * Math.PI * i) / 125;
		raw.setUint8(2 * i, Math.round(128 - 32 * Math.cos(phase))); // CH3 response
		raw.setUint8(2 * i + 1, Math.round(128 + 64 * Math.sin(phase))); // CH4 reference
	}
	const input = { enabled: true, volts: 0.2, ac: false, probe: 1 };
	const text = saveSweep({
		plan: {
			start: 10000,
			end: 20000,
			count: 2,
			log: false,
			dwellMs: 100,
			minimumCycles: 8,
			reference: 4,
			response: 3,
		},
		vpp: 1,
		offset: 0,
		points: [
			{
				hz: 10000,
				elapsedMs: 120,
				referenceVpp: 1,
				responseVpp: 1,
				gainDb: 0,
				phaseDeg: 0,
				evidence: {
					raw,
					timeUs: 200,
					triggered: true,
					fittedSamples: 4001,
					reference: { ...input, channel: 4 },
					response: { ...input, channel: 3 },
				},
			},
		],
	});
	const result = run(t, "sweep", text);
	assert.equal(result.status, 0, result.stderr);
	const [
		{
			points: [point],
		},
	] = JSON.parse(result.stdout);
	assert.ok(Math.abs(point.gainDb + 6.0206) < 0.04);
	assert.ok(Math.abs(point.phaseDeg + 90) < 0.1);
	assert.ok(Math.abs(point.phaseEquivalentDelayNs - 25000) < 28);
});
