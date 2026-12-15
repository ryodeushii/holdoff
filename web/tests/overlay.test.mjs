import assert from "node:assert/strict";
import test from "node:test";
import { durationMs, preset, shapes, voltage } from "../src/burst.ts";
import { compareBurst } from "../src/overlay.ts";
import { load, serialize } from "../src/record.ts";

const g = { ...preset, loopback: 2 };
const series = (fn) => Float64Array.from({ length: 4096 }, (_, i) => fn(i));
test("Square duty defaults to 50% and rounds to the nearest waveform point", () => {
	const square = { ...g, shape: "Square" };
	for (const [duty, highPoints] of [
		[undefined, 2048],
		[1, 41],
		[99, 4055],
	]) {
		const request = { ...square, duty };
		assert.equal(durationMs(request), 64);
		assert.equal(voltage(request, (highPoints - 1) / 4096), 0.5);
		assert.equal(voltage(request, highPoints / 4096), -0.5);
	}
});
test("continuous validation ignores cycles but rejects loopback and invalid Square duty", () => {
	const request = { ...g, shape: "Square", loopback: null, cycles: NaN };
	assert.equal(durationMs(request, true), 0);
	assert.throws(() => durationMs(request), /whole cycles/);
	assert.throws(
		() => durationMs({ ...request, loopback: 2 }, true),
		/Loopback/,
	);
	for (const duty of [0, 100, 25.5, NaN, null]) {
		const invalid = { ...request, cycles: 64, duty };
		assert.throws(() => durationMs(invalid, true), /Duty/);
		assert.throws(() => durationMs(invalid), /Duty/);
	}
});
test("all shapes align away from record center without fitting away gain or bias", () => {
	for (const shape of shapes) {
		if (shape === "Arbitrary") continue;
		const request = { ...g, shape };
		const samples = series(
			(i) => 0.04 + 0.9 * voltage(request, ((i + 137.5) % 1000) / 1000),
		);
		const result = compareBurst(request, samples, 1);
		assert.ok(Math.abs(result.amplitudeError + 0.1) < 0.002, shape);
		assert.ok(Math.abs(result.frequencyError) < 0.001);
		assert.ok(Math.abs(result.drift) < 0.001);
		for (let i = 0; i < samples.length; i++)
			assert.ok(
				Math.abs(result.difference[i] - (samples[i] - 0.04) * (-1 / 9) - 0.04) <
					0.001,
				shape,
			);
	}
});
test("loopback overlay aligns an asymmetric Square without changing pulse width", () => {
	const request = { ...g, shape: "Square", duty: 33 };
	const samples = series((i) => ((i + 137) % 1024 < 338 ? 0.5 : -0.5));
	const result = compareBurst(request, samples, 1000 / 1024);
	assert.deepEqual(result.ideal, samples);
	assert.equal(result.frequencyError, 0);
});
test("loopback overlay does not apply the generator start phase twice", () => {
	const request = { ...g, phase: 90 };
	const samples = series((i) => Math.cos((2 * Math.PI * (i + 137)) / 1000) / 2);
	const result = compareBurst(request, samples, 1);
	assert.ok(result.rms < 1e-12);
	assert.ok(Math.abs(result.frequencyError) < 1e-9);
});
test("loopback overlay aligns the rising midpoint of an asymmetric Triangle", () => {
	const request = { ...g, shape: "Triangle", symmetry: 20 };
	const samples = series((i) => {
		const p = (i + 137) % 1000;
		return p < 200 ? p / 200 - 0.5 : 0.5 - (p - 200) / 800;
	});
	const result = compareBurst(request, samples, 1);
	assert.ok(result.rms < 1e-12);
});
test("loopback overlay aligns a Falling ramp at its upward reset", () => {
	const request = { ...g, shape: "Falling ramp", phase: 90 };
	const samples = series((i) => 0.5 - ((i + 387.25) % 1000) / 1000);
	const result = compareBurst(request, samples, 1);
	assert.ok(result.rms < 0.0003);
	assert.equal(result.frequencyError, 0);
});
test("loopback overlay aligns to the leading edge of an odd Staircase midpoint", () => {
	const request = { ...g, shape: "Staircase", steps: 5, phase: 45 };
	const samples = series(
		(i) => 0.25 * Math.floor(((i + 265.25) % 1024) / 204.8) - 0.5,
	);
	const result = compareBurst(request, samples, 1000 / 1024);
	// A sampled jump can be off by one sample; plateau interiors still agree.
	for (let i = 0; i < samples.length; i++) {
		const p = ((i + 265.25) % 1024) / 204.8;
		if (Math.abs(p - Math.round(p)) * 204.8 > 1)
			assert.equal(result.ideal[i], samples[i]);
	}
	assert.equal(result.frequencyError, 0);
});
test("loopback overlay skips captures that cannot resolve waveform features", () => {
	const samples = series((i) => (i % 32 < 16 ? 0.5 : -0.5));
	for (const shape of [
		{ shape: "Square", duty: 1 },
		{ shape: "Triangle", symmetry: 1 },
		{ shape: "Staircase", steps: 64 },
	]) {
		assert.equal(
			compareBurst({ ...g, ...shape }, samples, 1000 / 32),
			undefined,
		);
	}
});
test("frequency error and accumulated drift keep their sign; THD measures the second harmonic", () => {
	const samples = series((i) => {
		// Leave room for the hysteresis band before and after all five crossings.
		const a = (2 * Math.PI * (i - 60)) / 990;
		return 0.4 * Math.sin(a) + 0.02 * Math.sin(2 * a);
	});
	const result = compareBurst(g, samples, 1);
	assert.ok(Math.abs(result.frequencyError - 10.101) < 0.001);
	assert.ok(Math.abs(result.drift - 14.4) < 0.001);
	assert.ok(Math.abs(result.thd - 5) < 0.001);
	assert.ok(result.rms > 0.06);
});
test("flat, gapped and short captures do not invent phase or harmonics", () => {
	assert.equal(
		compareBurst(
			g,
			series(() => 0),
			1,
		),
		undefined,
	);
	const samples = series((i) => Math.sin((2 * Math.PI * (i - 50)) / 1000) / 2);
	const single = compareBurst(g, samples.slice(0, 1000), 1);
	assert.equal(single.frequencyError, undefined);
	assert.equal(single.thd, undefined);
	samples[255] = NaN;
	assert.equal(compareBurst(g, samples, 1), undefined);
});
test("sessions preserve comparison settings and reject a different return channel", () => {
	const request = { ...g, shape: "Square", duty: 33 };
	const frame = {
		generator: request,
		channels: [2],
		us: 1,
		ranges: [0.2],
		values: [series((i) => Math.sin(i / 100))],
		triggered: true,
	};
	const view = {
		first: 0,
		span: 4096,
		cursor: 2048,
		shifts: [0, 0, 0, 0, 0],
		math: "",
		overlay: { ideal: false, difference: true },
	};
	const result = load(serialize(frame, view), "loopback.json");
	assert.deepEqual(result.frame.generator, request);
	assert.deepEqual(result.view.overlay, view.overlay);
	assert.throws(
		() => load(serialize({ ...frame, channels: [3] }, view), "wrong.json"),
		/Invalid/,
	);
});
