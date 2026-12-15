import assert from "node:assert/strict";
import test from "node:test";
import {
	chirp,
	formula,
	modulation,
	multitone,
	noise,
} from "../src/recipes.ts";

function near(actual, expected) {
	assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≈ ${expected}`);
}

test("formula samples one half-open period and supports safe arithmetic", () => {
	const wave = formula("sin(2*pi*x)");
	assert.equal(wave.length, 4096);
	near(wave[1024], 1);
	near(wave[3072], -1);
	near(wave[4095], -Math.sin(Math.PI / 2048));
	near(
		formula(
			"-2^2 + 2^3^2 / 128 + 2^-2 + 3*2 - 1 + .5e1 + abs(-2) + sqrt(4) + exp(0) + cos(pi)",
		)[0],
		14.25,
	);
	near(formula("(-2)^2")[0], 4);
});

test("formula rejects invalid syntax, overlong input and nonfinite intermediates", () => {
	for (const text of [
		"",
		"x()",
		"sin x",
		"2x",
		"x;1",
		"Math.sin(x)",
		"constructor(x)",
		"(x",
		"x )",
	]) {
		assert.throws(() => formula(text), /formula/i, text);
	}
	for (const text of ["1e999", "sqrt(-x)", "1/(1/x)", "exp(1000)"])
		assert.throws(() => formula(text), /finite/i, text);
	assert.throws(() => formula(`${" ".repeat(1024)}x`), /too long/i);
	assert.throws(
		() => formula(`${"( ".repeat(128)}x${")".repeat(128)}`),
		/complex/i,
	);
});

test("noise repeats a seed, varies across seeds and covers both polarities", () => {
	const wave = noise(0);
	assert.equal(wave.length, 4096);
	assert.deepEqual(noise(0), wave);
	assert.notDeepEqual(noise(0xffff_ffff), wave);
	assert.ok(wave.every((value) => value >= -1 && value < 1));
	assert.ok(wave.some((value) => value > 0.8));
	assert.ok(wave.some((value) => value < -0.8));
	for (const seed of [-1, 0.5, 0x1_0000_0000, NaN, Infinity])
		assert.throws(() => noise(seed), /seed/i);
});

test("multitone sums coherent sine tones with signed amplitudes and degree offsets", () => {
	const wave = multitone(" 1, 2, 0\r\n\r\n2, -5e-1, 450\r\n");
	assert.equal(wave.length, 4096);
	near(wave[0], -0.5);
	near(wave[512], Math.SQRT2);
	near(wave[1024], 2.5);
	near(wave[2048], -0.5);
	near(multitone("2047,1,0")[1], Math.sin((2047 * Math.PI) / 2048));
});

test("multitone rejects malformed rows, inexact cycle counts and overflow", () => {
	for (const text of ["", "1,1", "1,,0", "1,1,0,0", "1,0x10,0", "1,1,1e999"]) {
		assert.throws(() => multitone(text), /tone/i, text);
	}
	for (const cycles of [0, -1, 1.5, 2048])
		assert.throws(() => multitone(`${cycles},1,0`), /cycles/i);
	assert.throws(() => multitone("1,1,0\n".repeat(65)), /64/);
	assert.throws(() => multitone("1,1e308,90\n1,1e308,90"), /finite/i);
});

test("AM depth scales the envelope and FM deviation sets the phase excursion", () => {
	const am = modulation("AM", 1, 1, 100);
	const fm = modulation("FM", 4, 1, 1);
	assert.equal(am.length, 4096);
	assert.equal(fm.length, 4096);
	near(am[1024], 2);
	near(am[3072], 0);
	near(modulation("AM", 1, 1, 50)[3072], -0.5);
	near(fm[1024], Math.sin(1));
	near(fm[3072], -Math.sin(1));
	near(modulation("FM", 4, 2, 1)[512], -Math.sin(0.5));
	for (const mode of ["AM", "FM"]) {
		near(modulation(mode, 2047, 2047, 0)[1], Math.sin((2047 * Math.PI) / 2048));
	}
});

test("modulation rejects invalid controls and upper sidebands at Nyquist", () => {
	assert.throws(() => modulation("PM", 1, 1, 1), /mode/i);
	assert.throws(() => modulation("AM", 1.5, 1, 1), /carrier/i);
	assert.throws(() => modulation("FM", 4, 0, 1), /modulation/i);
	assert.throws(() => modulation("AM", 1, 1, 101), /depth/i);
	assert.throws(() => modulation("AM", 2047, 1, 1), /nyquist/i);
	assert.throws(() => modulation("FM", 1, 1, 1.01), /deviation/i);
	assert.throws(() => modulation("FM", 2046, 1, 1), /nyquist/i);
	assert.throws(() => modulation("FM", 4, 1, NaN), /deviation/i);
});

test("chirp integrates changing frequency in either direction", () => {
	const linear = chirp(0, 2, false);
	assert.equal(linear.length, 4096);
	near(linear[2048], 1);
	near(chirp(2, 0, false)[2048], -1);
	const log = chirp(Math.LN2 / 4, Math.LN2, true);
	near(log[2048], Math.SQRT1_2);
	near(chirp(Math.LN2, Math.LN2 / 4, true)[2048], 1);
	near(chirp(1, 1, true)[1024], 1);
	near(chirp(1, 1 + Number.EPSILON, true)[1024], 1);
	assert.ok(chirp(Number.MIN_VALUE, 2047, true).every(Number.isFinite));
});

test("chirp rejects negative, nonfinite and Nyquist endpoints and log zero", () => {
	for (const [start, end, log] of [
		[-1, 1, false],
		[1, 2048, false],
		[NaN, 1, false],
		[1, Infinity, true],
		[0, 1, true],
		[1, 0, true],
	]) {
		assert.throws(() => chirp(start, end, log), /chirp/i);
	}
});
