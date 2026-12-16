import assert from "node:assert/strict";
import test from "node:test";
import { decodedCsv, decodeI2c, decodeSpi, decodeUart } from "../src/decode.ts";
import { inspectSpi, inspectUart } from "../src/protocol.ts";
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
	assert.deepEqual(decodeUart(data, 4, 84, 0.5, 8), []);
	assert.deepEqual(decodeUart(data, 4, 85, 0.5, 8), [
		{ start: 8, end: 85, kind: "UART", detail: "0x35" },
	]);
});

test("decoded CSV keeps original times and flags only boundaries that cut a UART frame", () => {
	const period = 8;
	const rx = new Float64Array(360).fill(1);
	for (const [at, value] of [
		[40, 0x37],
		[120, 0x92],
	]) {
		for (let bit = 0; bit < 9; ++bit) {
			const from = at + bit * period;
			rx.fill(bit === 0 ? 0 : (value >> (bit - 1)) & 1, from, from + period);
		}
	}
	const decode = (start, end) => decodeUart(rx, start, end, 0.5, period);
	const csv = (region, query) =>
		decodedCsv(decode(0, rx.length), 2, region, query);
	const details = (text) => text.split("\r\n").slice(1, -1);

	assert.deepEqual(details(csv({ start: 50, end: 100 })), [
		'80,240,"UART","0x37",true,true',
	]);
	assert.deepEqual(details(csv({ start: 40, end: 120 })), [
		'80,240,"UART","0x37",false,false',
	]);
	assert.deepEqual(details(csv({ start: 120, end: 200 })), [
		'240,400,"UART","0x92",false,false',
	]);
	assert.deepEqual(details(csv({ start: 115, end: 125 })), [
		'80,240,"UART","0x37",true,false',
		'240,400,"UART","0x92",false,true',
	]);
	assert.deepEqual(details(csv(undefined, "uart 0x92")), [
		'240,400,"UART","0x92",false,false',
	]);
	assert.equal(csv({ start: 40, end: 120 }, "0x92"), undefined);
});

test("offscreen I²C export uses earlier START context but does not recover bytes across sample gaps", () => {
	const clock = new Float64Array(220).fill(1);
	const line = new Float64Array(220).fill(1);
	line.fill(0, 100, 103);
	let i = 103;
	for (const value of [0xa0, 0x37]) {
		for (let bit = 7; bit >= -1; --bit) {
			clock[i] = 0;
			line[i] = line[i + 1] = bit < 0 ? 0 : (value >> bit) & 1;
			i += 2;
		}
	}
	line.fill(0, i, 142);
	const decode = (start, end) => decodeI2c(clock, line, start, end, 0.5);
	const selected = { start: 129, end: 138 };
	assert.deepEqual(decode(0, 64), []);
	assert.deepEqual(decode(selected.start, selected.end), []);
	const csv = () => decodedCsv(decode(0, clock.length), 0.5, selected);
	assert.match(csv(), /\r\n61,69\.5,"Data","0x37 · ACK",true,true\r\n$/);
	// The hole is outside the selection, but inside the data byte.
	line[126] = NaN;
	assert.equal(csv(), undefined);
});

test("UART inspection reports captured sample decisions with a fractional bit period", () => {
	const rx = new Float64Array(60).fill(3.3);
	rx.fill(0.2, 4, 49);
	rx[10] = 1.65;
	rx[28] = 2.8;
	const [row] = decodeUart(rx, 1, rx.length, 1.65, 4.5);
	assert.equal(row.detail, "0x11 · framing error");
	const inspection = inspectUart(rx, row, 1.65, 4.5);
	assert.equal(inspection.samplesPerBit, 4.5);
	assert.deepEqual(inspection.roles, ["RX"]);
	assert.deepEqual(
		inspection.bits.map(({ label, index, readings }) => [
			label,
			index,
			readings[0].value,
			readings[0].logic,
		]),
		[
			["Start", 6, 0.2, 0],
			["Bit 0", 10, 1.65, 1],
			["Bit 1", 15, 0.2, 0],
			["Bit 2", 19, 0.2, 0],
			["Bit 3", 24, 0.2, 0],
			["Bit 4", 28, 2.8, 1],
			["Bit 5", 33, 0.2, 0],
			["Bit 6", 37, 0.2, 0],
			["Bit 7", 42, 0.2, 0],
			["Stop", 46, 0.2, 0],
		],
	);
	const stricter = inspectUart(
		rx,
		decodeUart(rx, 1, rx.length, 1.66, 4.5)[0],
		1.66,
		4.5,
	);
	assert.deepEqual(stricter.bits[1].readings[0], { value: 1.65, logic: 0 });
	assert.equal(rx[10], 1.65);
	const gapped = rx.slice();
	gapped[29] = NaN;
	assert.deepEqual(decodeUart(gapped, 1, gapped.length, 1.65, 4.5), []);
	assert.equal(inspectUart(gapped, row, 1.65, 4.5), undefined);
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
			["Data", "0x37 · NACK (read end)"],
			["STOP", ""],
		],
	);
	assert.deepEqual(rows[1], {
		start: 4,
		end: 21,
		kind: "Address",
		detail: "0x50 W · ACK",
		i2c: { address: 0x50, direction: "write", response: "ack" },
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
		const sclk = Float64Array.from(clock);
		const signals = {
			mode,
			lsb: Boolean(mode & 1),
			mosi: Float64Array.from(mosi, (bit) => (bit ? 2.75 : 0.25)),
			miso: Float64Array.from(miso, (bit) => (bit ? 3.25 : -0.25)),
			cs: Float64Array.from(cs),
			csActiveHigh: false,
		};
		const rows = decodeSpi(sclk, 2, clock.length, 0.5, signals);
		assert.deepEqual(rows, [
			{
				start: 26 + (mode & 1),
				end: 48 + (mode & 1),
				kind: "SPI",
				detail: "MOSI 0x96 · MISO 0x53",
			},
		]);
		const inspection = inspectSpi(sclk, rows[0], 0.5, signals);
		assert.deepEqual(inspection.roles, ["SCLK", "MOSI", "MISO", "CS"]);
		assert.equal(
			inspection.edge,
			["rising", "falling", "falling", "rising"][mode],
		);
		assert.equal(inspection.samplesPerBit, 3);
		assert.deepEqual(
			inspection.bits.map(({ label, index }) => [label, index]),
			Array.from({ length: 8 }, (_, i) => [
				`Bit ${mode & 1 ? i : 7 - i}`,
				26 + (mode & 1) + 3 * i,
			]),
		);
		assert.deepEqual(
			inspection.bits[0].readings.map(({ value, logic }) => [value, logic]),
			[
				[mode === 0 || mode === 3 ? 1 : 0, mode === 0 || mode === 3 ? 1 : 0],
				mode & 1 ? [0.25, 0] : [2.75, 1],
				mode & 1 ? [3.25, 1] : [-0.25, 0],
				[0, 0],
			],
		);
		signals.cs[30] = NaN;
		assert.deepEqual(decodeSpi(sclk, 2, clock.length, 0.5, signals), []);
		assert.equal(inspectSpi(sclk, rows[0], 0.5, signals), undefined);
	}
});

test("SPI inspection uses actual edge intervals and works with MISO alone", () => {
	const instants = [3, 5, 8, 11, 16, 19, 21, 26];
	const clock = new Float64Array(32);
	for (const i of [...instants, 29]) clock[i] = 3.3;
	const miso = new Float64Array(clock.length).fill(0.1);
	miso[3] = 2.8;
	miso[26] = 2.7;
	const signals = { miso, mode: 0, lsb: false, csActiveHigh: false };
	const rows = decodeSpi(clock, 1, clock.length, 1.65, signals);
	assert.equal(rows.length, 1);
	assert.equal(rows[0].detail, "MISO 0x81");
	const inspection = inspectSpi(clock, rows[0], 1.65, signals);
	assert.deepEqual(inspection.roles, ["SCLK", "MISO"]);
	assert.deepEqual(
		inspection.bits.map(({ index }) => index),
		instants,
	);
	assert.equal(inspection.samplesPerBit, 23 / 7);
});
