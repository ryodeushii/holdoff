import assert from "node:assert/strict";
import test from "node:test";
import { matches, validateCondition } from "../src/events.ts";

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
