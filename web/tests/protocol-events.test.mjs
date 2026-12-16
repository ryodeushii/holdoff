import assert from "node:assert/strict";
import test from "node:test";
import {
	decodedCsv,
	decodeI2c,
	decodeUart,
	matchesDecoded,
} from "../src/decode.ts";
import {
	describeCondition,
	matches,
	validateCondition,
} from "../src/events.ts";
import { protocolSamplingIssue } from "../src/protocol-events.ts";
import { canFixture } from "./fixture-can.mjs";

const frame = (...signals) => ({
	channels: signals.map(([channel]) => channel),
	values: signals.map(([, samples]) => Float64Array.from(samples)),
	us: 1,
});
const span = (start, end) => ({ start, end });
const condition = { kind: "protocol", byte: 0xa5, threshold: 1 };
const uart = { ...condition, protocol: "uart", rx: 3, baud: 250_000 };

function uartByte(value, stop = 1) {
	return [
		0,
		...Array.from({ length: 8 }, (_, bit) => (value >> bit) & 1),
		stop,
	].flatMap((bit) => Array(4).fill(bit * 3));
}

test("UART matches only complete exact 8N1 bytes on the configured physical input", () => {
	const damaged = uartByte(0xa5);
	damaged[36] = NaN;
	const rx = [
		3,
		...damaged,
		...uartByte(0xa5, 0),
		3,
		...uartByte(0xa4),
		...uartByte(0xa5),
	];
	const input = frame([1, [3, ...uartByte(0xa5)]], [3, rx]);
	assert.deepEqual(matches(input, uart, 1), [span(122, 162)]);
	assert.deepEqual(matches(input, { ...uart, baud: 260_000 }), []);
	assert.deepEqual(matches(frame([1, rx]), uart), []);
	assert.deepEqual(matches(frame([5, rx]), { ...uart, rx: 5 }), []);
	assert.throws(() => validateCondition({ ...uart, byte: 256 }, [3]), /byte/i);
});

test("the live match limit does not discard bytes after many nonmatches", () => {
	const rx = [3];
	for (let i = 0; i < 600; i++) rx.push(...uartByte(0x55));
	rx.push(...uartByte(0xa5), ...uartByte(0xa5));
	const input = frame([3, rx]);
	assert.deepEqual(matches(input, uart, 1), [span(24001, 24041)]);
	assert.deepEqual(matches(input, uart), [
		span(24001, 24041),
		span(24041, 24081),
	]);
});

const spi = {
	...condition,
	protocol: "spi",
	sclk: 1,
	line: 4,
	role: "MISO",
	cs: 2,
	csActiveHigh: true,
	mode: 3,
	lsb: true,
	byte: 0x96,
};

test("SPI matches the selected line, mode, bit order and chip-select framing", () => {
	const clock = [3, 3];
	const data = [0, 0];
	const cs = [0, 3];
	function sendByte(byte, selected = true) {
		for (let bit = 0; bit < 8; bit++) {
			clock.push(0, 3);
			const v = ((byte >> bit) & 1) * 3;
			data.push(v, v);
			cs.push(selected ? 3 : 0, selected ? 3 : 0);
		}
	}
	sendByte(spi.byte, false);
	clock.push(3);
	data.push(0);
	cs.push(3);
	sendByte(spi.byte);
	data[29] = NaN;
	clock.push(3, 3);
	data.push(0, 0);
	cs.push(0, 3);
	sendByte(spi.byte);
	const input = frame([4, data], [1, clock], [2, cs]);
	assert.deepEqual(matches(input, spi), [span(38, 53)]);
	assert.deepEqual(matches(input, { ...spi, lsb: false }), []);
	assert.deepEqual(matches(frame([1, clock], [4, data]), spi), []);
	assert.throws(
		() => validateCondition({ ...spi, cs: 4 }, input.channels),
		/different physical input/i,
	);
});

test("I²C separates data from the address and does not join bytes across gaps", () => {
	const clock = [3];
	const data = [3];
	function start() {
		clock.push(3);
		data.push(0);
	}
	function sendByte(value, nack = false) {
		for (let bit = 7; bit >= -1; bit--) {
			clock.push(0, 3);
			const v = Number(bit < 0 ? nack : (value >> bit) & 1) * 3;
			data.push(v, v);
		}
	}
	start();
	sendByte(0xa1);
	const damaged = data.length;
	sendByte(0xa5);
	data[damaged + 3] = NaN;
	sendByte(0xa5);
	clock.push(0, 0, 3);
	data.push(0, 3, 3);
	start();
	sendByte(0xa0);
	sendByte(0xa5, true);
	const input = frame([3, clock], [4, data]);
	const i2c = { ...condition, protocol: "i2c", scl: 3, sda: 4, field: "data" };
	assert.deepEqual(matches(input, i2c), [span(79, 96)]);
	assert.deepEqual(matches(input, { ...i2c, field: "address", byte: 0xa1 }), [
		span(3, 20),
	]);
	assert.deepEqual(matches(input, { ...i2c, field: "address", byte: 0xa0 }), [
		span(61, 78),
	]);
	assert.deepEqual(matches(input, { ...i2c, byte: 0xa0 }), []);
});

test("I²C fault search distinguishes 7-bit and 10-bit address NACKs, write data NACKs, and read termination", () => {
	const clock = [3];
	const data = [3];
	function set(scl, sda) {
		clock.push(scl);
		data.push(sda);
	}
	function start() {
		set(0, 3);
		set(3, 3);
		set(3, 0);
	}
	function stop() {
		set(0, 0);
		set(3, 0);
		set(3, 3);
	}
	function byte(value, nack = false) {
		const start = clock.length + 1;
		for (let bit = 7; bit >= -1; bit--) {
			const v = Number(bit < 0 ? nack : (value >> bit) & 1) * 3;
			set(0, v);
			set(3, v);
		}
		return span(start, clock.length);
	}
	start();
	const readAddressNack = byte(0xa1, true);
	start();
	const tenBitHeaderNack = byte(0xf4, true);
	start();
	byte(0xf4);
	const tenBitLowNack = byte(0x2a, true);
	stop();
	start();
	byte(0xa0);
	const writeNack = byte(0x37, true);
	start();
	byte(0xf4);
	byte(0x2a);
	start();
	byte(0xf5);
	const readNack = byte(0x37, true);
	stop();
	start();
	byte(0xa1);
	const damaged = byte(0x37, true);
	data[damaged.end - 1] = NaN;
	stop();
	const input = frame([3, clock], [4, data]);
	const i2c = {
		kind: "protocol",
		protocol: "i2c",
		scl: 3,
		sda: 4,
		threshold: 1,
	};
	const addressFault = { ...i2c, fault: "address-nack" };
	const dataFault = { ...i2c, fault: "data-nack" };
	assert.doesNotThrow(() => validateCondition(addressFault, input.channels));
	assert.match(describeCondition(dataFault), /I²C data NACK/);
	assert.deepEqual(matches(input, addressFault, 1), [
		{ ...readAddressNack, detail: "0x50 R · Address NACK" },
	]);
	assert.deepEqual(matches(input, addressFault), [
		{ ...readAddressNack, detail: "0x50 R · Address NACK" },
		{ ...tenBitHeaderNack, detail: "0xF4 W · Address NACK" },
		{ ...tenBitLowNack, detail: "0x2A · Address NACK" },
	]);
	assert.deepEqual(matches(input, dataFault), [
		{ ...writeNack, detail: "0x37 · Data NACK" },
	]);
	assert.deepEqual(matches(input, { ...i2c, byte: 0x37, field: "data" }), [
		writeNack,
		readNack,
	]);
	const [scl, sda] = input.values;
	const rows = decodeI2c(scl, sda, 0, scl.length, 1);
	assert.deepEqual(
		rows
			.filter((row) => matchesDecoded(row, 1, "read end"))
			.map(({ start, end }) => span(start, end)),
		[readNack],
	);
	assert.match(decodedCsv(rows, 1), /0x37 · Data NACK/);
});

test("UART break requires more than one 8N1 frame of continuous observed low", () => {
	const rx = [0, ...Array(52).fill(0), 3];
	rx.push(...uartByte(0, 0), 3); // Exactly ten bits: framing error, not break.
	const interrupted = Array(52).fill(0);
	interrupted[37] = 3; // Brief high between bit decisions.
	rx.push(...interrupted, 3);
	rx.push(...Array(41).fill(0), NaN, ...Array(45).fill(0), 3);
	const first = rx.length;
	rx.push(...Array(52).fill(0), 3, ...uartByte(0xa5));
	const last = rx.length;
	rx.push(...Array(45).fill(0)); // Enough observed low even without the return edge.
	const input = frame([3, rx]);
	const uartBreak = {
		kind: "protocol",
		protocol: "uart",
		rx: 3,
		baud: 250_000,
		threshold: 1,
		fault: "break",
	};
	assert.doesNotThrow(() => validateCondition(uartBreak, input.channels));
	assert.deepEqual(matches(input, uartBreak, 1), [
		{ ...span(first, first + 52), detail: "UART break · Low for 13 bit times" },
	]);
	assert.deepEqual(matches(input, uartBreak), [
		{ ...span(first, first + 52), detail: "UART break · Low for 13 bit times" },
		{
			...span(last, rx.length),
			detail: "UART break · Low for at least 11 bit times",
		},
	]);
	assert.deepEqual(matches(input, uart), [span(first + 53, last)]);
	assert.deepEqual(matches(input, { ...uartBreak, baud: 260_000 }), []);
	const rows = decodeUart(input.values[0], 0, rx.length, 1, 4);
	assert.deepEqual(
		rows
			.filter((row) => matchesDecoded(row, 1, "uart break"))
			.map(({ start, end }) => span(start, end)),
		[span(first, first + 52), span(last, rx.length)],
	);
});

const can = {
	kind: "protocol",
	protocol: "can",
	input: 3,
	bitrate: 100_000,
	threshold: 0.5,
	dominantHigh: false,
};

test("Classic CAN conditions distinguish standard IDs, extended IDs, payload positions and faults", () => {
	const input = frame([
		3,
		canFixture([
			{ id: 0x123, data: [0x00, 0xa5] },
			{ id: 0x123, extended: true, data: [0xa5, 0x00] },
			{ id: 0x123, data: [0x00, 0xa5], fault: "crc" },
			{ id: 0x321, data: [0xa5], fault: "no-ack" },
		]),
	]);
	const hits = matches(input, can);
	assert.equal(hits.length, 4);
	const [standard, extended, crc, noAck] = hits;
	assert.match(standard.detail, /Standard ID 0x123.*A5/i);
	assert.match(extended.detail, /Extended ID 0x0*123/i);
	assert.deepEqual(matches(input, { ...can, id: 0x123, extended: false }), [
		standard,
	]);
	assert.deepEqual(matches(input, { ...can, byte: 0xa5, index: 0 }), [
		extended,
	]);
	assert.deepEqual(matches(input, { ...can, byte: 0xa5 }), [
		standard,
		extended,
	]);
	assert.deepEqual(matches(input, { ...can, fault: "any" }), [crc, noAck]);
	assert.deepEqual(matches(input, { ...can, fault: "no-ack" }, 1), [noAck]);
	assert.match(crc.detail, /CRC error/i);
	assert.match(noAck.detail, /no ACK/i);
});

test("Classic CAN conditions require an enabled physical input, valid filters and enough samples per bit", () => {
	const samples = canFixture([{ id: 0x7ff, data: [0x00] }], 8);
	const input = frame([3, samples]);
	const valid = {
		...can,
		bitrate: 125_000,
		id: 0x7ff,
		extended: false,
		byte: 0,
		index: 0,
	};
	validateCondition(valid, [3]);
	assert.match(
		describeCondition(valid),
		/Classic CAN.*0x7FF.*byte.*CH3.*125000/i,
	);
	assert.equal(matches(input, valid)[0].start, 96);
	assert.equal(protocolSamplingIssue(valid, input.us), undefined);
	assert.match(
		protocolSamplingIssue(valid, 1.01),
		/at least 8 samples per bit/,
	);
	assert.deepEqual(matches({ ...input, us: 1.01 }, valid), []);
	const inverted = frame([3, samples.map((value) => 1 - value)]);
	assert.deepEqual(
		matches(inverted, { ...valid, dominantHigh: true }),
		matches(input, valid),
	);
	assert.deepEqual(matches(frame([1, samples]), valid), []);
	assert.throws(() => validateCondition(valid, [1]), /CH3/);
	assert.throws(
		() => validateCondition({ ...valid, bitrate: 0 }, [3]),
		/bit rate/i,
	);
	assert.throws(() => validateCondition({ ...valid, id: 0x800 }, [3]), /ID/);
	assert.throws(
		() => validateCondition({ ...valid, extended: true, id: 0x20000000 }, [3]),
		/ID/,
	);
	assert.throws(() => validateCondition({ ...valid, byte: 256 }, [3]), /byte/i);
	assert.throws(() => validateCondition({ ...valid, index: 8 }, [3]), /index/i);
	assert.throws(
		() => validateCondition({ ...valid, byte: undefined }, [3]),
		/value/i,
	);
});
