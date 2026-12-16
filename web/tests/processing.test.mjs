import assert from "node:assert/strict";
import test from "node:test";
import { displayProcessing } from "../src/processing-data.ts";

function frame(samples, sequence = 1, overrides = {}) {
	return {
		name: `Frame ${sequence}`,
		triggered: true,
		channels: [3],
		values: [Float64Array.from(samples)],
		ranges: [0.5],
		us: 1,
		displayContinuity: { sequence, time: sequence * 10, settingsKey: "A" },
		...overrides,
	};
}

const samples = (result) => Array.from(result.values[0]);

test("deskew advances a late probe without extrapolating or interpolating across missing samples", () => {
	const display = displayProcessing();
	display.restore({ channels: { 3: { deskewNs: 500 } } });
	assert.deepEqual(samples(display.update(frame([0, 2, NaN, 8, 10]))), [
		1,
		NaN,
		NaN,
		9,
		NaN,
	]);
});

test("inversion and calibration change values, but Y gain changes only the display scale", () => {
	const display = displayProcessing();
	display.restore({
		overlay: true,
		channels: {
			3: { invert: true, factor: 4, offset: 1, unit: "kPa", gain: 2 },
		},
	});
	const input = frame([0, 1, -2], 1, {
		channels: [3, 1],
		values: [Float64Array.of(0, 1, -2), Float64Array.of(9, 8, 7)],
		ranges: [0.5, 0.25],
	});
	const result = display.update(input);
	assert.deepEqual(result.values, [Float64Array.of(1, -3, 9), input.values[1]]);
	assert.deepEqual(result.ranges, [1, 0.25]);
	assert.deepEqual(result.units, ["kPa", "V"]);
	assert.equal(result.overlay, true);
	assert.deepEqual(input.values[0], Float64Array.of(0, 1, -2));
});

test("display IIR attenuates fast changes and starts afresh after a gap", () => {
	const display = displayProcessing();
	display.restore({ filter: true, cutoffHz: 10_000 });
	const result = display.update(frame([2, 6, 6, NaN, -4, -4]));
	const [first, rise, next, hole, restart, flat] = samples(result);
	assert.equal(first, 2);
	assert.ok(rise > first && rise < next && next < 6);
	assert.deepEqual([hole, restart, flat], [NaN, -4, -4]);
});

test("the labeled cutoff is the digital half-power frequency", () => {
	const display = displayProcessing();
	display.restore({ filter: true, cutoffHz: 125_000 });
	const input = Float64Array.from({ length: 256 }, (_, i) =>
		Math.sin((Math.PI * i) / 4),
	);
	const [output] = display.update(frame(input)).values;
	let inputPower = 0,
		outputPower = 0;
	for (let i = 128; i < input.length; i++) {
		inputPower += input[i] ** 2;
		outputPower += output[i] ** 2;
	}
	assert.ok(Math.abs(outputPower / inputPower - 0.5) < 1e-10);
});

test("out-of-band display cutoff is reported and does not pretend to filter", () => {
	const display = displayProcessing();
	display.restore({ filter: true, cutoffHz: 500_000 });
	const result = display.update(frame([2, 8]));
	assert.deepEqual(samples(result), [2, 8]);
	assert.match(result.summary, /Nyquist/);
});

function tonePower(display, frequencyHz) {
	const input = Float64Array.from({ length: 5096 }, (_, i) =>
		Math.sin(2 * Math.PI * frequencyHz * 1e-6 * i),
	);
	const [output] = display.update(
		frame(input, 1, { displayContinuity: undefined }),
	).values;
	let power = 0;
	for (let i = 4096; i < input.length; i++) power += output[i] ** 2;
	return power / 500;
}

test("high-pass rejects DC and attenuates a tone by 3 dB at the digital cutoff", () => {
	const display = displayProcessing();
	display.restore({ filterType: "highpass", cutoffHz: 125_000 });
	assert.deepEqual(samples(display.update(frame([2, 2, 2, 2]))), [0, 0, 0, 0]);
	assert.ok(tonePower(display, 5_000) < 0.01);
	assert.ok(Math.abs(tonePower(display, 125_000) - 0.5) < 1e-10);
	assert.ok(tonePower(display, 499_000) > 0.999);
});

for (const filterType of ["bandpass", "notch"]) {
	test(`${filterType} has two calibrated digital half-power edges`, () => {
		const display = displayProcessing();
		display.restore({ filterType, lowerHz: 56_000, upperHz: 219_000 });
		assert.ok(Math.abs(tonePower(display, 56_000) - 0.5) < 1e-10);
		assert.ok(Math.abs(tonePower(display, 219_000) - 0.5) < 1e-10);
	});

	test(`${filterType} separates the center tone from tones outside its band`, () => {
		const display = displayProcessing();
		display.restore({ filterType, lowerHz: 100_000, upperHz: 400_000 });
		// Complementary edges place the center at one quarter of the sample rate.
		const pass = filterType === "bandpass";
		assert.ok(Math.abs(tonePower(display, 250_000) - Number(pass)) < 1e-10);
		for (const tone of [1_000, 499_000])
			assert.ok(Math.abs(tonePower(display, tone) - Number(!pass)) < 0.001);
	});
}

test("a narrow notch rejects its center without attenuating nearby passband tones", () => {
	const display = displayProcessing();
	display.restore({ filterType: "notch", lowerHz: 249_000, upperHz: 251_000 });
	assert.ok(tonePower(display, 250_000) < 1e-10);
	assert.ok(tonePower(display, 240_000) > 0.98);
	assert.ok(tonePower(display, 260_000) > 0.98);
});

test("new display filters reset after nonfinite samples and at each capture", () => {
	for (const filterType of ["highpass", "bandpass", "notch"]) {
		const display = displayProcessing();
		display.restore({ filterType });
		const input = frame([90, -100, Infinity, 4, 5, 6, NaN, 4, 5, 6]);
		const result = samples(display.update(input));
		const independent = samples(display.update(frame([4, 5, 6], 2)));
		assert.equal(result[2], NaN);
		assert.equal(result[6], NaN);
		assert.deepEqual(result.slice(3, 6), independent);
		assert.deepEqual(result.slice(7), independent);
		assert.deepEqual(Array.from(input.values[0]), [
			90,
			-100,
			Infinity,
			4,
			5,
			6,
			NaN,
			4,
			5,
			6,
		]);
	}
});

test("unsafe frequencies and missing sample rates bypass with clear reasons", () => {
	const display = displayProcessing();
	for (const [settings, us, reason] of [
		[{ filterType: "highpass", cutoffHz: null }, 1, /valid cutoff/i],
		[
			{ filterType: "bandpass", lowerHz: 1e3, upperHz: 1e3 },
			1,
			/lower edge.*below.*upper/i,
		],
		[
			{ filterType: "notch", lowerHz: 30e3, upperHz: 20e3 },
			1,
			/lower edge.*below.*upper/i,
		],
		[
			{ filterType: "notch", lowerHz: 30e3, upperHz: 250e3 },
			2,
			/Nyquist.*250 kHz/i,
		],
		[
			{ filterType: "highpass", cutoffHz: 6e3 },
			NaN,
			/sample interval is unavailable/i,
		],
		[
			{
				filterType: "bandpass",
				lowerHz: 100_000,
				upperHz: 100_000.00000000001,
			},
			1,
			/numerical resolution/i,
		],
	]) {
		display.restore(settings);
		const input = frame([1, 3, 2], 1, { us });
		const result = display.update(input);
		assert.equal(result.values[0], input.values[0]);
		assert.match(result.summary, /bypassed/i);
		assert.match(result.summary, reason);
	}
});

test("saved filters survive JSON round trips and legacy booleans restore their low-pass setting", () => {
	const display = displayProcessing();
	for (const settings of [
		{ filter: true, cutoffHz: 50_000 },
		{ filter: false, cutoffHz: 50_000 },
		{ filterType: "highpass", cutoffHz: 100_000 },
		{ filterType: "notch", lowerHz: 100_000, upperHz: 300_000 },
		{ filterType: "bandpass", lowerHz: null, upperHz: 300_000 },
	]) {
		const input = frame([1, 3, 2, 9]);
		display.restore(settings);
		const result = display.update(input);
		const restored = displayProcessing();
		restored.restore(JSON.parse(JSON.stringify(display.save())));
		assert.deepEqual(restored.update(input), result);
	}
});

test("rolling averages count captures, not paints or equivalent replay decodes", () => {
	const display = displayProcessing();
	display.restore({ mode: "average", depth: 2 });
	const first = frame([1, 3]);
	display.update(first);
	display.update(first);
	const second = frame([5, 7], 2);
	assert.deepEqual(samples(display.update(second)), [3, 5]);
	assert.deepEqual(samples(display.update(frame([5, 7], 2))), [3, 5]);
	assert.deepEqual(samples(display.update(frame([13, 17], 3))), [9, 12]);
});

test("averaging forgets invalid continuity and uses only trigger-aligned frames", () => {
	const display = displayProcessing();
	display.restore({ mode: "average", depth: 8 });
	const steps = [
		frame([2]),
		frame([4], 2),
		frame([8], 4),
		frame([16], 5, {
			displayContinuity: { sequence: 5, time: 50, settingsKey: "B" },
		}),
		frame([20], 6, {
			displayContinuity: { sequence: 6, time: 3000, settingsKey: "B" },
		}),
		frame([26], 7, {
			displayContinuity: { sequence: 7, time: 2999, settingsKey: "B" },
		}),
		frame([32], 8, {
			displayContinuity: {
				sequence: 8,
				time: 3010,
				settingsKey: "B",
				gap: true,
			},
		}),
		frame([40], 9, {
			displayContinuity: { sequence: 9, time: 3020, settingsKey: "B" },
		}),
		frame([NaN], 10, {
			displayContinuity: { sequence: 10, time: 3030, settingsKey: "B" },
		}),
		frame([48], 11, {
			displayContinuity: { sequence: 11, time: 3040, settingsKey: "B" },
		}),
		frame([64], 12, { triggered: false }),
		frame([70], 13, { triggered: false }),
		frame([80], 14, { displayContinuity: undefined }),
		frame([84], 15, { displayContinuity: undefined }),
	];
	assert.deepEqual(
		steps.map((input) => samples(display.update(input))[0]),
		[2, 3, 8, 16, 20, 26, 32, 36, NaN, 48, 64, 70, 80, 84],
	);
});

test("persistence never carries a trace into a different physical channel", () => {
	const display = displayProcessing();
	display.restore({ persistence: 8 });
	display.update(frame([1]));
	const result = display.update(frame([2], 2, { channels: [1] }));
	assert.deepEqual(samples(result), [2]);
	assert.deepEqual(result.trails, []);
});

test("persistence fades older frames and keeps only the configured number of trails", () => {
	const display = displayProcessing();
	display.restore({ persistence: 2 });
	for (let i = 1; i < 4; i++) display.update(frame([i], i));
	const result = display.update(frame([4], 4));
	assert.deepEqual(
		result.trails.map((trail) => trail.values[0][0]),
		[2, 3],
	);
	assert.ok(result.trails[0].alpha > 0);
	assert.ok(result.trails[0].alpha < result.trails[1].alpha);
	assert.ok(result.trails[1].alpha < 1);
});

test("envelope carries samplewise extremes behind the latest frame and reset clears only history", () => {
	const display = displayProcessing();
	display.restore({ mode: "envelope", depth: 2 });
	display.update(frame([1, 8]));
	const input = frame([4, 3], 2);
	const result = display.update(input);
	assert.deepEqual(samples(result), [4, 3]);
	assert.deepEqual(
		result.trails.map((trail) => Array.from(trail.values[0])),
		[
			[1, 3],
			[4, 8],
		],
	);
	display.reset();
	assert.deepEqual(display.update(input).trails, []);
	assert.equal(display.save().mode, "envelope");
});

test("restoring preset settings never restores waveform history or accepts malformed calibration", () => {
	const display = displayProcessing();
	display.restore({ mode: "average", depth: 8 });
	display.update(frame([1]));
	display.update(frame([7], 2));
	display.restore(JSON.parse(JSON.stringify(display.save())));
	assert.deepEqual(samples(display.update(frame([21], 3))), [21]);
	display.restore(
		JSON.parse(
			'{"persistence":999999,"channels":{"3":{"unit":"Pa","factor":0,"offset":8,"gain":"4"},"__proto__":{"invert":true}}}',
		),
	);
	const result = display.update(frame([5], 4));
	assert.deepEqual(samples(result), [5]);
	assert.deepEqual(result.ranges, [0.5]);
	assert.deepEqual(result.units, ["V"]);
	assert.deepEqual(result.trails, []);
});
