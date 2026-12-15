import assert from "node:assert/strict";
import test from "node:test";
import { prepareWave, validTable } from "../src/arb.ts";
import { durationMs, preset, voltage } from "../src/burst.ts";
import { compareBurst } from "../src/overlay.ts";
import { load, serialize } from "../src/record.ts";

const table = prepareWave("pulse", [2, 4, 0, 2]);
const g = { ...preset, shape: "Arbitrary", table, loopback: 1 };
test("periodic resampling joins the final interval to the first point and preserves signed bounds", () => {
	const triangle = prepareWave("two points", [1, 3]);
	assert.equal(triangle.samples[0], -1);
	assert.equal(triangle.samples[2048], 1);
	assert.equal(triangle.samples[3072], 0);
	assert.equal(triangle.samples[4095], -1 + 1 / 1024);
	assert.equal(voltage({ ...g, phase: 90, vpp: 4, offset: 1.5 }, 0), 3.5);
	assert.equal(voltage({ ...g, phase: 90, vpp: 4, offset: 1.5 }, 0.25), -0.5);
	assert.equal(voltage(g, 1), voltage(g, 0));
});
test("rejects gaps, flat or lost pulses, invalid scale and undersampled output", () => {
	for (const row of [
		[1],
		[0, NaN],
		[0, Infinity],
		[2, 2],
		Array.from({ length: 8192 }, (_, i) => Number(i === 1)),
	])
		assert.throws(() => prepareWave("bad", row), /sample|swing/);
	for (const value of [
		undefined,
		{},
		{ ...table, samples: [-1, 1] },
		{ ...table, samples: [2, ...table.samples.slice(1)] },
	])
		assert.equal(validTable(value), false);
	assert.throws(() => durationMs({ ...g, table: undefined }), /table/);
	assert.throws(
		() => durationMs({ ...g, hz: 49000, loopback: null }, true),
		/4,096/,
	);
});
test("arbitrary overlay finds an unknown circular shift without removing DC error or claiming frequency", () => {
	const values = Float64Array.from(
		{ length: 4096 },
		(_, i) => voltage(g, (i + 271) / 4096) + 0.01,
	);
	const result = compareBurst(g, values, 1000 / 4096);
	assert.ok(Math.abs(result.rms - 0.01) < 1e-6);
	assert.equal(result.frequencyError, undefined);
	const frame = {
		generator: g,
		values: [values],
		channels: [1],
		us: 1000 / 4096,
		triggered: true,
		ranges: [0.2],
	};
	const view = {
		first: 0,
		span: 4096,
		cursor: 0,
		shifts: [0, 0, 0, 0, 0],
		math: "",
	};
	assert.deepEqual(
		load(serialize(frame, view), "saved.json").frame.generator,
		g,
	);
	assert.throws(
		() =>
			load(
				serialize(
					{
						...frame,
						generator: { ...g, table: { name: "broken", samples: [-1, 1] } },
					},
					view,
				),
				"bad.json",
			),
		/table/,
	);
});
