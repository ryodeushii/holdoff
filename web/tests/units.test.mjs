import assert from "node:assert/strict";
import test from "node:test";
import { parseVolts } from "../src/level.ts";
import { reading } from "../src/readings.ts";
import { nominal, quantity } from "../src/units.ts";

test("readings use SI prefixes instead of exponents", () => {
	for (const [value, unit, expected] of [
		[-0.01771, "V", "−17.71 mV"],
		[1000, "Hz", "1.000 kHz"],
		[999.6, "Hz", "999.6 Hz"],
		[292.9307, "µs", "292.9 µs"],
		[1000, "µs", "1.000 ms"],
		[0.8, "µs", "800.0 ns"],
		[2_000_000, "µs", "2.000 s"],
		[0.002716554, "V/µs", "2.717 mV/µs"],
		[1.5, "V", "1.500 V"],
		[2.5e-13, "A", "0.2500 pA"],
		[4.7e10, "Ω", "47.00 GΩ"],
	])
		assert.equal(quantity(value, unit), expected);
});

test("rounding across a prefix boundary moves to the larger prefix", () => {
	assert.equal(quantity(999.96, "Hz"), "1.000 kHz");
	assert.equal(quantity(-0.99996, "V"), "−1.000 V");
	assert.equal(quantity(999.4, "Hz", { digits: 3 }), "999 Hz");
});

test("zero, missing and negligible values have stable text", () => {
	assert.equal(quantity(0, "mV"), "0 V");
	assert.equal(quantity(Number.NaN, "V"), "—");
	assert.equal(quantity(Number.POSITIVE_INFINITY, "Hz"), "—");
	assert.equal(quantity(-1e-15, "V", { resolution: 1e-3 }), "0 V");
});

test("resolution caps decimals without changing the prefix", () => {
	assert.equal(quantity(0.9947025, "V", { resolution: 0.0078 }), "995 mV");
	assert.equal(quantity(292.9307, "µs", { resolution: 0.8 }), "292.9 µs");
	assert.equal(
		quantity(1.23456, "V", { digits: 6, resolution: 0.01 }),
		"1.23 V",
	);
	assert.equal(quantity(1.23456, "V", { resolution: 0 }), "1.235 V");
});

test("settings read as exact values without padding zeros", () => {
	for (const [value, unit, expected] of [
		[0.2, "V", "200 mV"],
		[0.002, "V", "2 mV"],
		[1, "V", "1 V"],
		[100, "V", "100 V"],
		[-1.25, "V", "−1.25 V"],
		[1_250_000, "S/s", "1.25 MS/s"],
		[0, "V", "0 V"],
	])
		assert.equal(nominal(value, unit), expected);
});

test("a displayed trigger level parses back to the same volts", () => {
	for (const volts of [-1.25, 0.5, 0.002, 0])
		assert.equal(parseVolts(nominal(volts, "V")), volts);
});

test("each reading carries the unit of its trace", () => {
	assert.equal(reading(-0.01771, "mean", "V"), "−17.71 mV");
	assert.equal(reading(0.25, "rms", "A"), "250.0 mA");
	assert.equal(reading(999.6, "frequency", "V"), "999.6 Hz");
	assert.equal(reading(50, "duty", "V"), "50.0 %");
	// Slopes are measured per µs and shown per ms.
	assert.equal(reading(0.002716554, "slope", "V"), "2.717 V/ms");
	assert.equal(reading(0.5, "peak", ""), "0.5000");
	assert.equal(reading(Number.NaN, "frequency", "V"), "—");
});

test("long times stay in seconds", () => {
	assert.equal(quantity(3600, "s"), "3600 s");
	assert.equal(quantity(86_400, "s"), "86400 s");
});

test("units that cannot take a prefix keep their meaning", () => {
	assert.equal(quantity(50, "%", { digits: 3 }), "50.0 %");
	assert.equal(quantity(-12.345, "°"), "−12.35°");
	assert.equal(quantity(0.5, "V²"), "0.5000 V²");
	assert.equal(quantity(1.5e-7, "V²"), "1.5×10⁻⁷ V²");
	assert.equal(quantity(2.5e7, "ratio"), "2.5×10⁷ ratio");
	assert.equal(quantity(-32.11, "dB"), "−32.11 dB");
	assert.equal(quantity(0.25, ""), "0.2500");
});
