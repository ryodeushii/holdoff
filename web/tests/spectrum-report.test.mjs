import assert from "node:assert/strict";
import test from "node:test";
import { spectrum, spectrumBandPower } from "../src/spectrum.ts";
import {
	harmonicCsv,
	harmonicRows,
	spectrumBinAt,
} from "../src/spectrum-report.ts";

function near(actual, expected, tolerance) {
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`${actual} ≈ ${expected}`,
	);
}

test("markers read the nearest FFT bin, including Nyquist, without clamping an invalid request", () => {
	const samples = Float64Array.from(
		{ length: 256 },
		(_, i) => 3 * Math.cos((2 * Math.PI * i) / 16) + (i % 2 ? -1 : 1),
	);
	const result = spectrum(samples, 0, samples.length, 2, "rectangular");
	const marker = spectrumBinAt(result, 31750);
	assert.equal(marker.hz, 31250);
	near(marker.amplitude, 3, 1e-10);
	near(spectrumBinAt(result, 250000).amplitude, 1, 1e-10);
	assert.equal(spectrumBinAt(result, 250001), undefined);
	assert.equal(spectrumBinAt(result, -1), undefined);
});

test("band power includes both marker bins, removes DC and counts Nyquist once", () => {
	const samples = Float64Array.from({ length: 256 }, (_, i) => {
		const phase = (2 * Math.PI * i) / 256;
		return (
			12 +
			3 * Math.cos(16 * phase) +
			2 * Math.cos(32 * phase) +
			(i % 2 ? -4 : 4)
		);
	});
	const result = spectrum(samples, 0, samples.length, 2, "rectangular");
	near(spectrumBandPower(result, 16, 32), 6.5, 1e-10);
	near(spectrumBandPower(result, 32, 16), 6.5, 1e-10);
	near(spectrumBandPower(result, 0, 128), 22.5, 1e-10);
	near(spectrumBandPower(result, 127, 128), 16, 1e-10);
	assert.equal(spectrumBandPower(result, 16, 16), undefined);
	assert.equal(spectrumBandPower(result, -1, 16), undefined);
	assert.equal(spectrumBandPower(result, 16, 129), undefined);
});

test("band power recovers an off-bin tone with each window on a zero-padded contiguous gate", () => {
	const samples = new Float64Array(1200).fill(NaN);
	samples.fill(500, 0, 80);
	for (let i = 0; i < 1000; ++i)
		samples[100 + i] = 4 + 2 * Math.sin((2 * Math.PI * 131.35 * i) / 1000);
	samples.fill(-500, 1120);
	for (const window of ["rectangular", "hann", "hamming", "blackman"]) {
		const result = spectrum(samples, 0, samples.length, 1, window);
		assert.deepEqual([result.start, result.end], [100, 1100]);
		near(spectrumBandPower(result, 90, 180), 2, 0.02);
		near(spectrumBandPower(result, 0, 512), 2, 0.02);
	}
});

test("a narrow weak band survives a much stronger out-of-band tone", () => {
	const samples = Float64Array.from(
		{ length: 256 },
		(_, i) => Math.cos((2 * Math.PI * i) / 16) + (i % 2 ? -1e-9 : 1e-9),
	);
	const result = spectrum(samples, 0, samples.length, 1, "rectangular");
	near(spectrumBandPower(result, 127, 128), 1e-18, 1e-23);
});

test("peak-lobe diagnostics separate the dominant tone from other spectral content", () => {
	const samples = Float64Array.from({ length: 256 }, (_, i) => {
		const phase = (2 * Math.PI * i) / 256;
		return 17 + 3 * Math.cos(24 * phase) + 0.3 * Math.sin(48 * phase);
	});
	const result = spectrum(samples, 0, samples.length, 1, "hann");
	near(result.peakLobe.rms, 3 / Math.SQRT2, 1e-10);
	near(result.peakLobe.outsideRms, 0.3 / Math.SQRT2, 1e-10);
});

test("peak-lobe diagnostics are unavailable near DC and Nyquist, but band power is supported", () => {
	for (const signal of [
		(i) => Math.sin((2 * Math.PI * i) / 256),
		(i) => (i % 2 ? -1 : 1),
	]) {
		const samples = Float64Array.from({ length: 256 }, (_, i) => signal(i));
		const result = spectrum(samples, 0, samples.length, 1, "hann");
		assert.ok(result.peak);
		assert.equal(result.peakLobe, undefined);
		assert.ok(spectrumBandPower(result, 0, 128) > 0);
	}
	const constant = spectrum(new Float64Array(256).fill(2), 0, 256, 1);
	assert.equal(spectrumBandPower(constant, 0, 128), 0);
	assert.equal(constant.peakLobe, undefined);
});

test("harmonic rows and export describe the same contiguous gate and THD terms", () => {
	const length = 1000;
	const samples = new Float64Array(1200).fill(NaN);
	for (let i = 0; i < length; ++i) {
		const phase = (2 * Math.PI * 45.25 * i) / length;
		samples[120 + i] = 4 + 2 * Math.sin(phase) + 0.2 * Math.cos(3 * phase);
	}
	const result = spectrum(samples, 50, 1170, 2);
	const rows = harmonicRows(result);
	assert.equal(rows.at(-1).order, result.harmonics);
	near(rows[0].frequencyHz, 22625, 30);
	near(rows[0].amplitude, 2, 0.01);
	near(rows[2].frequencyHz, 67875, 90);
	near(rows[2].amplitude, 0.2, 0.005);
	near(rows[2].dbc, -20, 0.2);
	near(result.thd, 0.1, 0.003);
	assert.equal(result.resolutionHz, 500);
	assert.equal(result.binHz, 500000 / 1024);
	assert.equal(result.mainLobeHalfWidthHz, 1000);
	const csv = harmonicCsv(result, {
		channel: "Math, A",
		unit: "A",
		window: "hann",
		gate: "Selection",
		start: 50,
		end: 1170,
		us: 2,
	});
	const [header, first, , third] = csv.trimEnd().split("\n");
	assert.match(
		header,
		/^harmonic,frequency_hz,amplitude_peak,amplitude_unit,relative_dbc,/,
	);
	assert.match(
		first,
		/^1,[\d.]+,[\d.]+,"A",0,"Math, A",hann,Selection,100,2340,240,2240,1000,488\.28125,500,1000,/,
	);
	assert.match(third, /^3,[\d.]+,[\d.]+,"A",-\d/);
});

test("unresolved and Nyquist-limited harmonics are not exported as measured terms", () => {
	const samples = (cycles) =>
		Float64Array.from({ length: 256 }, (_, i) =>
			Math.cos((2 * Math.PI * cycles * i) / 256),
		);
	const unresolved = spectrum(samples(2), 0, 256, 1);
	assert.equal(unresolved.harmonicLimit, "resolution");
	assert.deepEqual(
		harmonicRows(unresolved).map(({ order }) => order),
		[1],
	);
	assert.equal(unresolved.thd, undefined);
	const nearNyquist = spectrum(samples(43), 0, 256, 1);
	assert.equal(nearNyquist.harmonicLimit, "nyquist");
	assert.deepEqual(
		harmonicRows(nearNyquist).map(({ order }) => order),
		[1, 2],
	);
});
