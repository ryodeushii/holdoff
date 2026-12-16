import assert from "node:assert/strict";
import test from "node:test";
import { spectrum, spectrumBandPower, spectrumNoise } from "../src/spectrum.ts";
import {
	harmonicCsv,
	harmonicRows,
	spectrumBinAt,
	spectrumCsv,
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

test("noise includes selected AC bins and half a cell at Nyquist", () => {
	const samples = Float64Array.from(
		{ length: 256 },
		(_, i) => 5 + 2 * Math.cos((2 * Math.PI * i) / 16) + (i % 2 ? -3 : 3),
	);
	const result = spectrum(samples, 0, samples.length, 2, "rectangular");
	const whole = spectrumNoise(result, 128, 0, false);
	assert.equal(whole.bins, 128);
	assert.equal(whole.excluded, 0);
	assert.equal(whole.bandwidthHz, 127.5 * result.binHz);
	near(whole.rms, Math.sqrt(11), 1e-10);
	near(whole.density, Math.sqrt(11 / whole.bandwidthHz), 1e-10);

	const edge = spectrumNoise(result, 128, 128, false);
	assert.equal(edge.bins, 1);
	assert.equal(edge.bandwidthHz, result.binHz / 2);
	near(edge.rms, 3, 1e-10);
	assert.equal(spectrumNoise(result, 0, 0, false), undefined);
	for (const bin of [-1, 129, 1.1, NaN, Infinity])
		assert.equal(spectrumNoise(result, bin, 16, false), undefined);

	const constant = spectrum(new Float64Array(256).fill(5), 0, 256, 2);
	assert.deepEqual(spectrumNoise(constant, 1, 1, true), {
		rms: 0,
		density: 0,
		bandwidthHz: constant.binHz,
		bins: 1,
		excluded: 0,
	});
});

test("noise exclusion removes only selected peak and resolved harmonic lobes", () => {
	const samples = Float64Array.from({ length: 256 }, (_, i) => {
		const phase = (2 * Math.PI * i) / 256;
		return (
			3 * Math.cos(24 * phase) +
			Math.cos(48 * phase) +
			0.5 * Math.cos(34 * phase)
		);
	});
	const result = spectrum(samples, 0, 256, 1, "hann");
	const noise = spectrumNoise(result, 50, 24, true);
	assert.equal(noise.excluded, 8); // 24–26 and 46–50
	assert.equal(noise.bins, 19);
	assert.equal(noise.bandwidthHz, 19 * result.binHz);
	near(noise.rms, 0.5 / Math.SQRT2, 1e-10);
	assert.equal(spectrumNoise(result, 22, 26, true), undefined);
	assert.equal(spectrumNoise(result, 30, 40, true).excluded, 0);

	const low = Float64Array.from({ length: 256 }, (_, i) => {
		const phase = (2 * Math.PI * i) / 256;
		return 3 * Math.cos(3 * phase) + Math.cos(6 * phase);
	});
	const unresolved = spectrum(low, 0, 256, 1, "hann");
	const retained = spectrumNoise(unresolved, 6, 8, true);
	assert.equal(retained.excluded, 0);
	assert.ok(retained.rms > 0.5);
});

test("exclusion neither counts DC nor masks an unresolved harmonic at Nyquist", () => {
	const low = Float64Array.from({ length: 256 }, (_, i) =>
		Math.sin((2 * Math.PI * i) / 256),
	);
	const hann = spectrum(low, 0, 256, 1, "hann");
	const ac = spectrumNoise(hann, 0, 4, true);
	assert.equal(ac.excluded, 3);
	assert.equal(ac.bins, 1);

	const edgeTone = Float64Array.from(
		{ length: 256 },
		(_, i) => 4 * Math.cos((2 * Math.PI * i) / 8) + (i % 2 ? -1 : 1),
	);
	const rectangular = spectrum(edgeTone, 0, 256, 1, "rectangular");
	const edge = spectrumNoise(rectangular, 128, 128, true);
	assert.equal(edge.excluded, 0);
	near(edge.rms, 1, 1e-10);
});

test("the exclusion guard follows the window resolution, not the padded bin spacing", () => {
	const samples = Float64Array.from({ length: 1000 }, (_, i) =>
		Math.sin((2 * Math.PI * 131.35 * i) / 1000),
	);
	const rectangular = spectrum(samples, 0, 1000, 1, "rectangular");
	const blackman = spectrum(samples, 0, 1000, 1, "blackman");
	assert.equal(spectrumNoise(rectangular, 125, 145, true).excluded, 2);
	assert.equal(spectrumNoise(blackman, 125, 145, true).excluded, 6);

	const edge = Float64Array.from({ length: 256 }, (_, i) => (i % 2 ? -1 : 1));
	const nyquist = spectrum(edge, 0, 256, 1, "hann");
	const retained = spectrumNoise(nyquist, 124, 128, true);
	assert.equal(retained.excluded, 3);
	assert.equal(retained.bandwidthHz, 2 * nyquist.binHz);
	near(retained.rms, 0, 1e-10);
});

test("seeded noise keeps its RMS and density with padding and missing samples", () => {
	let seed = 0x12345678;
	const samples = new Float64Array(13000).fill(NaN);
	for (let i = 700; i < 12700; ++i) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		samples[i] = 14 + (seed / 2 ** 32 - 0.5) * Math.sqrt(12);
	}
	samples.fill(1e6, 0, 400);
	for (const end of [8892, 13000]) {
		for (const window of ["rectangular", "hann", "blackman"]) {
			const result = spectrum(samples, 0, end, 2, window);
			assert.deepEqual([result.start, result.end], [700, Math.min(12700, end)]);
			const noise = spectrumNoise(result, 0, result.volts.length - 1, false);
			near(noise.rms, 1, 0.025);
			near(noise.density, 1 / Math.sqrt(250000), 0.00006);
		}
	}
});

test("spectrum CSV keeps amplitude and densities distinct and reports actual gate coverage", () => {
	const samples = new Float64Array(320).fill(NaN);
	for (let i = 0; i < 256; ++i)
		samples[32 + i] =
			7 + 4 * Math.cos((2 * Math.PI * i) / 16) + (i % 2 ? -3 : 3);
	const result = spectrum(samples, 0, samples.length, 2, "rectangular");
	const csv = spectrumCsv(result, {
		channel: "CH1",
		unit: "mV",
		window: "rectangular",
		gate: "Visible range",
		start: 0,
		end: samples.length,
		us: 2,
	});
	const [header, ...lines] = csv.trimEnd().split("\n");
	const fields = header.split(",");
	const rows = lines.map((row) =>
		Object.fromEntries(row.split(",").map((value, i) => [fields[i], value])),
	);
	assert.equal(rows.length, 129);
	const tone = rows[16];
	assert.equal(Number(tone.frequency_hz), 31250);
	near(Number(tone.amplitude_peak), 4, 1e-10);
	near(Number(tone.psd), 8 / result.binHz, 1e-10);
	near(Number(tone.asd), Math.sqrt(8 / result.binHz), 1e-10);
	assert.equal(tone.amplitude_unit, '"mV"');
	assert.equal(tone.psd_unit, '"(mV)²/Hz"');
	assert.equal(tone.asd_unit, '"(mV)/√Hz"');
	assert.equal(tone.window, "rectangular");
	assert.equal(tone.gate, "Visible range");
	assert.deepEqual(
		[
			tone.gate_start_us,
			tone.gate_end_us,
			tone.used_start_us,
			tone.used_end_us,
		].map(Number),
		[0, 640, 64, 576],
	);
	assert.equal(Number(tone.gate_samples), 320);
	assert.equal(Number(tone.samples), 256);
	assert.equal(Number(tone.coverage_ratio), 0.8);
	assert.equal(Number(tone.enbw_hz), result.binHz);

	const nyquist = rows.at(-1);
	assert.equal(Number(nyquist.frequency_hz), 250000);
	near(Number(nyquist.amplitude_peak), 3, 1e-10);
	assert.equal(Number(nyquist.bin_width_hz), result.binHz / 2);
	near(Number(nyquist.psd) * Number(nyquist.bin_width_hz), 9, 1e-10);
	assert.equal(Number(rows[0].psd), 0);
	const integratedPower = rows.reduce(
		(sum, row) => sum + Number(row.psd) * Number(row.bin_width_hz),
		0,
	);
	near(integratedPower, 17, 1e-10);
});

test("spectrum CSV escapes spreadsheet formulas, commas, quotes and line breaks", () => {
	const result = spectrum(new Float64Array(250), 0, 250, 1, "hann");
	const csv = spectrumCsv(result, {
		channel: '  =input, "A"\nsecond line',
		unit: "V/s",
		window: "hann",
		gate: "Selection",
		start: 0,
		end: 250,
		us: 1,
	});
	assert.ok(csv.includes(`"'  =input, ""A""\nsecond line"`));
	assert.ok(csv.includes('"(V/s)²/Hz"'));
	assert.ok(csv.includes('"(V/s)/√Hz"'));
	const enbw = csv.match(/,3906\.25,4000,8000,([^,]+),500000\n/);
	near(Number(enbw?.[1]), 6000, 1e-10);
});
