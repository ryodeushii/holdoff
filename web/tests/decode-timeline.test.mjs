import assert from "node:assert/strict";
import test from "node:test";
import { decodeI2c, decodeUart } from "../src/decode.ts";
import {
	defaultFilter,
	timeline,
	timelineCsv,
	validFilter,
} from "../src/decode-timeline.ts";

test("CAN filters isolate ID format, indexed byte and faults without changing other slots", () => {
	const sample = (extended, data, faults = []) => ({
		start: 0,
		end: 10,
		kind: "CAN classic",
		detail: "",
		can: { id: 0x123, extended, data, faults, run: 0 },
	});
	const frames = [
		sample(false, [0x45, 0]),
		sample(true, [0, 0x45]),
		sample(false, [0, 0x45], ["crc"]),
	];
	const select = (can) =>
		timeline(frames, [{ start: 0, end: 1, kind: "UART", detail: "" }], 1, "", {
			...defaultFilter,
			can,
		});
	assert.deepEqual(
		select({ id: 0x123, extended: true, byte: 0x45, index: 1 }).map(
			(r) => r.can,
		),
		[frames[1].can],
	);
	assert.deepEqual(
		select({ fault: "crc" }).map((r) => r.can),
		[frames[2].can],
	);
	assert.equal(select({ maxUs: 1 }).length, 4);
	for (const can of [
		{ id: 0x800, extended: false },
		{ id: 0x20000000 },
		{ byte: 256 },
		{ index: 0 },
		{ index: 8, byte: 1 },
		{ maxUs: 0 },
		{ fault: "bogus" },
		null,
	])
		assert.equal(validFilter({ ...defaultFilter, can }), false);
});

function bus() {
	const scl = [1];
	const sda = [1];
	function set(clock, data) {
		scl.push(clock);
		sda.push(data);
	}
	return {
		start() {
			set(0, 1);
			set(1, 1);
			set(1, 0);
		},
		stop() {
			set(0, 0);
			set(1, 0);
			set(1, 1);
		},
		gap() {
			set(1, NaN);
		},
		byte(value, nack = false) {
			const start = scl.length + 1;
			for (let bit = 7; bit >= -1; --bit) {
				const data = bit < 0 ? Number(nack) : (value >> bit) & 1;
				set(0, data);
				set(1, data);
			}
			return start;
		},
		decode() {
			return decodeI2c(
				Float64Array.from(scl),
				Float64Array.from(sda),
				0,
				scl.length,
				0.5,
			);
		},
	};
}

function overlappingRows() {
	const wire = bus();
	wire.start();
	wire.byte(0xa0);
	wire.byte(0x37, true);
	wire.stop();
	const rx = new Float64Array(45).fill(1);
	const bits = [0, 1, 1, 1, 0, 1, 1, 0, 0, 1];
	for (const [index, bit] of bits.entries()) {
		rx.fill(bit, 5 + 4 * index, 9 + 4 * index);
	}
	return [decodeUart(rx, 0, rx.length, 0.5, 4), wire.decode()];
}

const filter = (fields) => ({ ...defaultFilter, ...fields });
const starts = (rows) => rows.map(({ start }) => start);

test("timeline keeps both overlapping slots, sorts sample ties A first and uses the existing query syntax", () => {
	const [uart, i2c] = overlappingRows();
	const events = timeline(uart, [...i2c].reverse(), 0.5, "", defaultFilter);
	assert.deepEqual(
		events.map(({ slot, start, kind }) => [slot, start, kind]),
		[
			["B", 3, "START"],
			["A", 5, "UART"],
			["B", 5, "Address"],
			["B", 23, "Data"],
			["B", 42, "STOP"],
		],
	);
	assert.deepEqual(
		starts(timeline(uart, i2c, 0.5, "  DaTa\t0X37 11.5 ", defaultFilter)),
		[23],
	);
	assert.deepEqual(
		starts(timeline(uart, i2c, 0.5, "0x37", filter({ source: "A" }))),
		[5],
	);
	assert.deepEqual(
		starts(timeline(uart, i2c, 0.5, "0x37", filter({ source: "B" }))),
		[23],
	);
});

test("typed filters combine exact numeric addresses, directions and ACK responses without reading display text", () => {
	const wire = bus();
	wire.start();
	const writeAddress = wire.byte(0xa0);
	const writeNack = wire.byte(0x37, true);
	wire.start();
	const readAddress = wire.byte(0xa1);
	const readEnd = wire.byte(0x37, true);
	wire.start();
	const addressNack = wire.byte(0xa2, true);
	const rows = wire.decode();
	rows.find(({ start }) => start === writeNack).detail = "Renamed for display";
	const bait = [
		{ start: 5, end: 6, kind: "UART", detail: "0x50 W · Data NACK" },
	];
	const select = (fields) =>
		starts(timeline(bait, rows, 1, "", filter(fields)));
	assert.deepEqual(select({ address: "80" }), [
		writeAddress,
		writeNack,
		readAddress,
		readEnd,
	]);
	assert.deepEqual(
		select({ address: " 0X50 ", direction: "write", response: "data-nack" }),
		[writeNack],
	);
	assert.deepEqual(select({ address: "0x50", response: "read-end" }), [
		readEnd,
	]);
	assert.deepEqual(select({ direction: "read", response: "ack" }), [
		readAddress,
	]);
	assert.deepEqual(select({ response: "address-nack" }), [addressNack]);
	assert.deepEqual(select({ address: "0x5" }), []);
	assert.deepEqual(select({ address: "80.0" }), []);
	for (const address of ["", "  ", "0", "0080", "1023", "0x3FF"]) {
		assert.equal(validFilter(filter({ address })), true, address);
	}
	for (const address of [
		"-1",
		"+80",
		"80.0",
		"8e1",
		"0x",
		"0b1",
		"1024",
		"0x400",
		"0000000",
	]) {
		assert.equal(validFilter(filter({ address })), false, address);
	}
	assert.equal(validFilter(null), false);
	assert.equal(validFilter(filter({ extra: true })), false);
	assert.equal(validFilter(filter({ address: 80 })), false);
});

test("10-bit data uses a fully observed address and only a matching uninterrupted repeated read can reuse it", () => {
	const wire = bus();
	wire.start();
	const prefix = wire.byte(0xf4);
	const low = wire.byte(0x2a);
	const write = wire.byte(0x37);
	wire.start();
	const header = wire.byte(0xf5);
	const read = wire.byte(0x37, true);
	wire.start();
	const wrongHighBits = wire.byte(0xf3);
	const unknownRead = wire.byte(0x37, true);
	wire.start();
	wire.byte(0xf4);
	const nackedLow = wire.byte(0x2a, true);
	wire.start();
	const afterNackedLow = wire.byte(0xf5);
	wire.start();
	wire.byte(0xf4);
	wire.byte(0x2a);
	wire.start();
	wire.byte(0xf4); // A new 10-bit write has not observed its low byte.
	wire.start();
	const afterPartial = wire.byte(0xf5);
	wire.start();
	wire.byte(0xf4);
	wire.byte(0x2a);
	wire.gap();
	const skippedData = wire.byte(0x37);
	wire.start();
	const afterGap = wire.byte(0xf5);
	wire.start();
	wire.byte(0xf4);
	wire.byte(0x2a);
	wire.stop();
	wire.start();
	const afterStop = wire.byte(0xf5);
	const rows = wire.decode();
	const metadata = (sample) => rows.find(({ start }) => start === sample)?.i2c;
	assert.deepEqual(metadata(prefix), {
		address: undefined,
		direction: "write",
		response: "ack",
	});
	assert.deepEqual(metadata(nackedLow), {
		address: 0x22a,
		direction: "write",
		response: "address-nack",
	});
	for (const sample of [low, write, header, read]) {
		assert.equal(metadata(sample).address, 0x22a, `at sample ${sample}`);
	}
	for (const sample of [
		wrongHighBits,
		unknownRead,
		afterNackedLow,
		afterPartial,
		afterGap,
		afterStop,
	]) {
		assert.deepEqual(
			[metadata(sample).address, metadata(sample).direction],
			[undefined, "read"],
			`at sample ${sample}`,
		);
	}
	assert.equal(
		rows.some(({ start }) => start === skippedData),
		false,
	);
	assert.deepEqual(
		starts(
			timeline([], rows, 1, "", filter({ address: "554", direction: "read" })),
		),
		[header, read],
	);
});

test("timeline CSV keeps both cut bytes, source labels and full record-relative intervals", () => {
	const [uart, i2c] = overlappingRows();
	const rows = timeline(uart, i2c, 0.5, "", defaultFilter);
	const names = { A: 'UART "RX"', B: "I²C" };
	assert.equal(
		timelineCsv(rows, 0.5, names, { start: 6, end: 21 }),
		[
			"slot,protocol,start_us,end_us,event,detail,partial_start,partial_end",
			'A,"UART ""RX""",2.5,22.5,"UART","0x37",true,true',
			'B,"I²C",2.5,11,"Address","0x50 W · ACK",true,true',
			"",
		].join("\r\n"),
	);
	assert.equal(timelineCsv(rows, 0.5, names, { start: 5, end: 5 }), undefined);
	assert.equal(
		timelineCsv(rows, 0.5, names, { start: 45, end: 46 }),
		undefined,
	);
	assert.equal(timelineCsv([], 0.5, names), undefined);
});
