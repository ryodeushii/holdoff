import assert from "node:assert/strict";
import test from "node:test";
import { captureQuality } from "../src/capture-quality.ts";
import { plotMetadata } from "../src/plot-export-data.ts";
import { pulseResolution } from "../src/trigger.ts";

const frame = {
	name: "Three inputs",
	channels: [1, 3, 4],
	ranges: [1, 1, 1],
	us: 0.25,
	values: [
		Float64Array.of(0, 1, 2),
		Float64Array.of(NaN, 1, 2),
		Float64Array.of(0, 0, 0),
	],
	raw: new DataView(
		Uint8Array.of(0, 1, 255, 100, 100, 0, 250, 100, 200, 255, 254, 100).buffer,
	),
};

test("three-input packing skips the disabled channel, counts rail hits only on usable samples and preserves recorded slopes", () => {
	assert.deepEqual(captureQuality(frame, 0, 3), [
		{ channel: 1, missing: 0, rails: 1, step: 0.01 },
		{ channel: 3, missing: 1, rails: 1, step: 0.25 },
		{ channel: 4, missing: 0, rails: 0, step: undefined },
	]);
});
test("export reports only the selected evidence, not rail hits outside the gate", () => {
	const meta = plotMetadata(
		frame,
		{ first: 0, span: 3, cursor: 1, region: { start: 1, end: 3 } },
		{ interval: "3 samples", processing: "", channels: [] },
	);
	assert.match(
		meta.details.join(" "),
		/CH1 · 0 missing · 0 near rail · 10 mV\/code/,
	);
	assert.match(
		meta.details.join(" "),
		/CH3 · 0 missing · 1 near rail · 250 mV\/code/,
	);
});
test("without raw data clipping and conversion are unknown, not zero", () => {
	assert.deepEqual(captureQuality({ ...frame, raw: undefined }, 0, 3)[1], {
		channel: 3,
		missing: 1,
		rails: undefined,
		step: undefined,
	});
});
test("pulse limit rounds at half ticks and shows the quantized equality window only for equality checks", () => {
	const mode = { kind: "pulse", relation: "equal", widthNs: 96 };
	assert.match(pulseResolution(mode), /128 ns .*64–128 ns/);
	assert.match(pulseResolution({ ...mode, widthNs: 95 }), /setting: 64 ns/);
	assert.doesNotMatch(
		pulseResolution({ ...mode, relation: "longer than" }),
		/Equality/,
	);
});
