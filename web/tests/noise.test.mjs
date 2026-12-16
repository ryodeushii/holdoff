import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeNoise } from "../src/noise.ts";
import { spectrumBinPsd } from "../src/spectrum.ts";

function near(actual, expected, tolerance) {
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`${actual} ≉ ${expected}`,
	);
}

const tone = (hz, t, phase = 0) => Math.sin(2 * Math.PI * hz * t + phase);

function capture(count, rate, sample) {
	return Float64Array.from({ length: count }, (_, i) => sample(i / rate, i));
}

function report(samples, rate) {
	return analyzeNoise(samples, 0, samples.length, 1e6 / rate);
}

function seededNoise(seed = 47) {
	return () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 2 ** 31 - 0.5;
	};
}

test("DC, AC RMS and total RMS describe finite gate samples, without bridging gaps in the FFT", () => {
	const samples = Float64Array.of(99, 2, NaN, 4, Infinity, 4, 2, 99);
	const result = analyzeNoise(samples, 1, 7, 100);
	assert.equal(result.stats.count, 4);
	assert.equal(result.stats.dc, 3);
	assert.equal(result.stats.acRms, 1);
	near(result.stats.rms, Math.sqrt(10), 1e-14);
	assert.equal(result.stats.histogram.min, 2);
	assert.equal(result.stats.histogram.max, 4);
	assert.equal(result.stats.histogram.bins[0], 2);
	assert.equal(result.stats.histogram.bins.at(-1), 2);
	assert.equal(result.periodogram, undefined);
});

test("no finite samples is distinct from a constant trace", () => {
	const empty = report(Float64Array.of(NaN, Infinity), 1000);
	assert.equal(empty.stats, undefined);
	const constant = report(new Float64Array(1024).fill(-3), 1000);
	assert.deepEqual([...constant.stats.histogram.bins], [1024]);
	assert.equal(constant.stats.acRms, 0);
	assert.equal(constant.kind, "no-ac");
	assert.equal(constant.density, 0);
});

test("spectral density integrates back to mean square, including the Nyquist endpoint", () => {
	const samples = capture(
		4096,
		4096,
		(t, i) => 4 + 0.5 * tone(200, t) + (i % 2 ? 0.25 : -0.25),
	);
	const result = report(samples, 4096);
	const spec = result.periodogram;
	let integrated = 0;
	for (let bin = 1; bin < spec.volts.length; ++bin) {
		const width = bin === spec.volts.length - 1 ? spec.binHz / 2 : spec.binHz;
		integrated += spectrumBinPsd(spec, bin) * width;
	}
	near(integrated, 0.1875, 1e-10);
	near(result.density, Math.sqrt(0.1875 / (2048 - 0.5)), 1e-9);
});

test("mains evidence uses repeatable off-bin fundamentals and measures only supported harmonic lines", () => {
	for (const nominal of [50, 60]) {
		const frequency = nominal + 0.28;
		const random = seededNoise();
		const result = report(
			capture(
				7153,
				8000,
				(t) =>
					1.2 +
					tone(frequency, t) +
					0.17 * tone(3 * frequency, t) +
					0.05 * random(),
			),
			8000,
		);
		assert.equal(result.kind, "periodic");
		assert.equal(result.mains.status, "checked");
		assert.deepEqual(
			result.mains.families.map(({ nominal }) => nominal),
			[nominal],
		);
		assert.deepEqual(
			result.mains.families[0].lines.map(({ order }) => order),
			[1, 3],
		);
		near(result.mains.families[0].lines[0].hz, frequency, 0.3);
	}
});

test("simultaneous 50 and 60 Hz lines are both reported, not forced into one family", () => {
	const result = report(
		capture(
			8192,
			8192,
			(t) => 0.02 * tone(50, t) + 0.015 * tone(60, t) + tone(299, t),
		),
		8192,
	);
	assert.equal(result.mains.status, "checked");
	assert.deepEqual(
		result.mains.families.map(({ nominal }) => nominal),
		[50, 60],
	);
});

test("a 55 Hz line is periodic but not a candidate for either mains frequency", () => {
	const result = report(
		capture(1024, 1024, (t) => tone(55, t)),
		1024,
	);
	assert.equal(result.kind, "periodic");
	assert.equal(result.mains.status, "checked");
	assert.deepEqual(result.mains.families, []);
});

test("a harmonic without its fundamental does not establish a mains family", () => {
	const result = report(
		capture(8192, 8192, (t) => tone(120, t)),
		8192,
	);
	assert.equal(result.kind, "periodic");
	assert.equal(result.mains.status, "checked");
	assert.deepEqual(result.mains.families, []);
});

test("mains needs both duration and bandwidth; gaps do not count as observed time", () => {
	const shortRuns = capture(8192, 8000, (t, i) =>
		i % 2048 === 2047 ? NaN : tone(50, t),
	);
	const short = report(shortRuns, 8000);
	assert.equal(short.mains.status, "short-gate");
	assert.equal(short.periodogram.end - short.periodogram.start, 2047);
	const slow = report(
		capture(512, 110, (t) => tone(50, t)),
		110,
	);
	assert.equal(slow.mains.status, "bandwidth");
});

test("a tone confined to part of the gate does not pass persistent line detection", () => {
	const result = report(
		capture(8192, 8192, (t) => (t < 0.3 ? tone(60, t) : 0)),
		8192,
	);
	assert.deepEqual(result.mains.families, []);
	assert.equal(result.kind, "inconclusive");
});

test("seeded broadband and broadband plus a small tone lead to different assessments", () => {
	const make = (amplitude) => {
		const random = seededNoise();
		return report(
			capture(8192, 8192, (t) => random() + amplitude * tone(801, t)),
			8192,
		);
	};
	const broadband = make(0);
	assert.equal(broadband.kind, "broadband");
	assert.deepEqual(broadband.mains.families, []);
	assert.deepEqual(broadband.interleave, []);
	assert.equal(make(0.12).kind, "mixed");
});

test("repeatable sample-phase patterns flag possible two-way and four-way offset spurs", () => {
	for (const [lanes, offsets] of [
		[2, [0.07, -0.07]],
		[4, [0.08, 0, -0.08, 0]],
	]) {
		const random = seededNoise();
		const result = report(
			capture(
				8192,
				8000,
				(t, i) => 2 + tone(141, t) + offsets[i % lanes] + 0.02 * random(),
			),
			8000,
		);
		assert.deepEqual(
			result.interleave.map(({ lanes }) => lanes),
			[lanes],
		);
		assert.equal(result.interleave[0].hz, 8000 / lanes);
	}
});

test("an in-band near-Nyquist tone is not evidence of a two-way offset spur", () => {
	const result = report(
		capture(8192, 8192, (t) => tone(4091, t)),
		8192,
	);
	assert.deepEqual(result.interleave, []);
});
