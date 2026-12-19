import assert from "node:assert/strict";
import test from "node:test";
import {
	captureQuality,
	displayQualitySummary,
} from "../src/capture-quality.ts";
import { plotMetadata } from "../src/plot-export-data.ts";
import { decode, defaults, voltsPerCode } from "../src/settings.ts";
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
	const [first, third, fourth] = captureQuality(frame, 0, 3);
	assert.equal(first.step, 0.01);
	assert.equal(first.clipped, 1);
	assert.equal(third.step, 0.25);
	assert.equal(third.missing, 1);
	assert.equal(third.rails, 1);
	assert.equal(third.clipped, 0);
	assert.equal(fourth.step, undefined);
	assert.equal(fourth.codeSpan, 0);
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
test("capture-quality display uses engineering units without changing export metadata", () => {
	const [line] = displayQualitySummary(frame, 1, 3);
	assert.match(line, /0 near rail · 10\.00 mV\/code · 100 code span/);
});
test("without raw data clipping and conversion are unknown, not zero", () => {
	const quality = captureQuality({ ...frame, raw: undefined }, 0, 3)[1];
	assert.equal(quality.missing, 1);
	assert.equal(quality.rails, undefined);
	assert.equal(quality.step, undefined);
	assert.equal(quality.codeSpan, undefined);
	assert.equal(quality.calibration, "unknown");
});

function adc(codes) {
	const bytes = Uint8Array.from(codes);
	return {
		...frame,
		channels: [1],
		values: [Float64Array.from(bytes, (code) => (code - 128) / 100)],
		raw: new DataView(bytes.buffer),
	};
}

test("small gate swings warn below 16 ADC steps, not at the boundary", () => {
	const [small] = captureQuality(adc([70, 85]), 0, 2);
	const [adequate] = captureQuality(adc([70, 86]), 0, 2);
	assert.equal(small.codeSpan, 15);
	assert.equal(small.lowResolution, true);
	assert.equal(adequate.lowResolution, false);
});

test("rapid variation flags noisy samples, not isolated digital edges or gaps", () => {
	const clean = new Array(128).fill(0).map((_, i) => (i % 32 < 16 ? 60 : 160));
	const noisy = clean.map((code, i) => code + (i % 2 ? 18 : -18));
	const [square] = captureQuality(adc(clean), 0, clean.length);
	const capture = adc(noisy);
	const [varying] = captureQuality(capture, 0, noisy.length);
	assert.equal(square.excessNoise, false);
	assert.equal(varying.excessNoise, true);
	assert.ok(varying.noise.sigma > 0.3);
	for (let i = 2; i < noisy.length; i += 3) capture.values[0][i] = NaN;
	const [gapped] = captureQuality(capture, 0, noisy.length);
	assert.equal(gapped.noise, undefined);
});

test("the effective code step and fit state come from the saved input settings, even in a flat gate", () => {
	const settings = {
		...defaults,
		calibration: {
			name: "Saved fit",
			date: "2026-01-01T00:00:00.000Z",
			reference: "Test source",
			entries: [
				{
					channel: 2,
					slot: 2,
					volts: 0.2,
					probe: 1,
					position: 128,
					ac: false,
					bandwidth: false,
					measured: [0, 1],
					referenceVolts: [0, 2],
				},
			],
		},
	};
	const raw = new DataView(
		new Uint8Array(settings.samples * 2).fill(128).buffer,
	);
	const capture = {
		...frame,
		channels: [3, 4],
		values: decode(raw, settings, true),
		raw,
		acquisition: {
			settings,
			profile: "6204BD V1.00/E005 · estimated volts v2",
			sequence: 1,
			usbCompletedMs: 0,
		},
	};
	const [matched, unmatched] = captureQuality(capture, 0, 64);
	assert.equal(matched.calibration, "applied");
	assert.equal(matched.step, voltsPerCode(defaults, 2) * 2);
	assert.equal(unmatched.calibration, "unmatched");
	assert.equal(unmatched.step, voltsPerCode(defaults, 3));
	assert.equal(matched.codeSpan, 0);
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
