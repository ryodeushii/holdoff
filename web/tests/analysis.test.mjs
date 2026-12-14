import assert from "node:assert/strict";
import test from "node:test";
import { decodeI2c, decodeSpi, decodeUart } from "../src/decode.ts";
import { spectrum } from "../src/spectrum.ts";

function near(actual, expected, tolerance) {
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`${actual} ≈ ${expected}`,
	);
}

test("Hann FFT reports one-sided peak voltage and harmonic distortion", () => {
	const length = 2048;
	const samples = Float64Array.from({ length }, (_, i) => {
		const phase = (2 * Math.PI * 51.27 * i) / length;
		return 2 + 1.5 * Math.sin(phase) + 0.15 * Math.cos(3 * phase);
	});
	const result = spectrum(samples, 0, length, 1);
	near(result.peak.hz, (51.27 * 1e6) / length, 20);
	near(result.peak.volts, 1.5, 0.01);
	near(result.thd, 0.1, 0.002);
	assert.equal(result.volts[0], 0);
	near(result.binHz, 1e6 / length, 0.001);
});

test("Nyquist voltage is not doubled or treated as an interior peak", () => {
	const samples = Float64Array.from({ length: 256 }, (_, i) =>
		i % 2 ? -2 : 2,
	);
	const result = spectrum(samples, 0, samples.length, 2);
	near(result.peak.hz, 250000, 0.001);
	near(result.peak.volts, 2, 0.001);
	assert.equal(result.thd, undefined);
});

test("FFT analyzes only a contiguous run in the requested interval", () => {
	const samples = new Float64Array(400).fill(NaN);
	for (let i = 45; i < 145; ++i) samples[i] = Math.sin((i * Math.PI) / 5);
	for (let i = 180; i < 300; ++i) samples[i] = 4;
	const result = spectrum(samples, 73, 230, 2);
	assert.deepEqual([result.start, result.end], [73, 145]);
	near(result.peak.hz, 50000, 300);
	assert.equal(spectrum(samples, 0, 40, 2), undefined);
	assert.equal(spectrum(samples, 180, 300, 2).peak, undefined);
});

test("UART returns absolute 8N1 frames, flags bad stops, and does not cross gaps", () => {
	const samples = [1, 1, 1, 1, 1, 1, 1, 1];
	const emit = (value, stop) => {
		for (const bit of [
			0,
			...Array.from({ length: 8 }, (_, i) => (value >> i) & 1),
			stop,
		]) {
			samples.push(...new Array(8).fill(bit));
		}
	};
	emit(0x35, 1);
	emit(0x96, 0);
	samples.push(...new Array(8).fill(1));
	emit(0xa6, 1);
	samples[185] = NaN;
	const data = Float64Array.from(samples);
	assert.deepEqual(decodeUart(data, 4, data.length, 0.5, 8), [
		{ start: 8, end: 88, kind: "UART", detail: "0x35" },
		{ start: 88, end: 168, kind: "UART", detail: "0x96 · framing error" },
	]);
	assert.deepEqual(decodeUart(data, 4, 87, 0.5, 8), []);
});

test("I²C reads address direction, ACK/NACK, repeated START, and STOP", () => {
	const clock = [1, 1, 1];
	const line = [1, 1, 0];
	const set = (scl, sda) => {
		clock.push(scl);
		line.push(sda);
	};
	const byte = (value, nack) => {
		for (const bit of [
			...Array.from({ length: 8 }, (_, i) => (value >> (7 - i)) & 1),
			nack,
		]) {
			set(0, bit);
			set(1, bit);
		}
	};
	byte(0xa0, 0);
	set(0, 1);
	set(1, 1);
	set(1, 0);
	byte(0xa1, 0);
	byte(0x37, 1);
	set(0, 0);
	set(1, 0);
	set(1, 1);
	const scl = Float64Array.from(clock),
		sda = Float64Array.from(line);
	const rows = decodeI2c(scl, sda, 1, clock.length, 0.5);
	assert.deepEqual(
		rows.map(({ kind, detail }) => [kind, detail]),
		[
			["START", ""],
			["Address", "0x50 W · ACK"],
			["Repeated START", ""],
			["Address", "0x50 R · ACK"],
			["Data", "0x37 · NACK"],
			["STOP", ""],
		],
	);
	assert.deepEqual(rows[1], {
		start: 4,
		end: 21,
		kind: "Address",
		detail: "0x50 W · ACK",
	});
	assert.deepEqual(decodeI2c(scl, sda, 6, 21, 0.5), []);
	sda[7] = NaN;
	assert.equal(decodeI2c(scl, sda, 1, 22, 0.5).length, 1);
});

test("SPI samples the configured edges and bit order in all modes with CS framing", () => {
	for (const mode of [0, 1, 2, 3]) {
		const idle = mode >> 1;
		const clock = [],
			mosi = [],
			miso = [],
			cs = [];
		const set = (clk, tx, rx, selected = true) => {
			clock.push(clk);
			mosi.push(tx);
			miso.push(rx);
			cs.push(selected ? 0 : 1);
		};
		const send = (tx, rx, selected) => {
			for (let i = 0; i < 8; ++i) {
				const bit = mode & 1 ? i : 7 - i;
				const out = (tx >> bit) & 1,
					input = (rx >> bit) & 1;
				const leadingSample = (mode & 1) === 0;
				set(
					idle,
					leadingSample ? out : 1 - out,
					leadingSample ? input : 1 - input,
					selected,
				);
				set(1 - idle, out, input, selected);
				set(idle, out, input, selected);
			}
		};
		send(0x77, 0x11, false);
		set(idle, 1, 1);
		send(0x96, 0x53, true);
		set(idle, 0, 0, false);
		const rows = decodeSpi(Float64Array.from(clock), 2, clock.length, 0.5, {
			mode,
			lsb: Boolean(mode & 1),
			mosi: Float64Array.from(mosi),
			miso: Float64Array.from(miso),
			cs: Float64Array.from(cs),
			csActiveHigh: false,
		});
		assert.deepEqual(rows, [
			{
				start: 26 + (mode & 1),
				end: 48 + (mode & 1),
				kind: "SPI",
				detail: "MOSI 0x96 · MISO 0x53",
			},
		]);
	}
});
