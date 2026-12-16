import assert from "node:assert/strict";
import test from "node:test";
import { decodeChannel } from "../src/decode-channel.ts";
import { overlappingBusesFixture } from "./fixture-overlapping-buses.mjs";

function fixture() {
	const { frame, decoders } = overlappingBusesFixture();
	return {
		frame: {
			data: frame.values,
			labels: frame.channels.map((channel) => `CH${channel}`),
			us: frame.us,
		},
		decoders,
	};
}

const withSettings = (view, settings) => ({
	...view,
	settings: { ...view.settings, ...settings },
});

test("UART and I²C decode overlapping traffic at record-relative sample indices", () => {
	const {
		frame,
		decoders: [uartView, i2cView],
	} = fixture();
	const uart = decodeChannel(uartView, frame);
	const i2c = decodeChannel(i2cView, frame);
	assert.equal(uart.error, undefined);
	assert.equal(i2c.error, undefined);
	assert.deepEqual(uart.rows, [
		{ start: 40, end: 240, kind: "UART", detail: "0xA5" },
		{ start: 350, end: 550, kind: "UART", detail: "0x3C" },
	]);
	assert.deepEqual(i2c.rows, [
		{ start: 60, end: 61, kind: "START", detail: "" },
		{
			start: 72,
			end: 169,
			kind: "Address",
			detail: "0x50 W · ACK",
			i2c: { address: 0x50, direction: "write", response: "ack" },
		},
		{
			start: 180,
			end: 277,
			kind: "Data",
			detail: "0x37 · Data NACK",
			fault: "data-nack",
			i2c: { address: 0x50, direction: "write", response: "data-nack" },
		},
		{ start: 288, end: 289, kind: "Repeated START", detail: "" },
		{
			start: 300,
			end: 397,
			kind: "Address",
			detail: "0x50 R · ACK",
			i2c: { address: 0x50, direction: "read", response: "ack" },
		},
		{
			start: 408,
			end: 505,
			kind: "Data",
			detail: "0x5C · NACK (read end)",
			i2c: { address: 0x50, direction: "read", response: "read-end" },
		},
		{ start: 519, end: 520, kind: "STOP", detail: "" },
	]);
	assert.deepEqual(uart.inspect(uart.rows[0]).bits[1], {
		label: "Bit 0",
		index: 70,
		readings: [{ value: 5, logic: 1 }],
	});
	assert.deepEqual(i2c.inspect(i2c.rows[2]).bits[8], {
		label: "NACK",
		index: 276,
		readings: [
			{ value: 1.8, logic: 1 },
			{ value: 1.8, logic: 1 },
		],
	});
	assert.equal(i2c.inspect(i2c.rows[3]), undefined);
});

test("each slot retains its own captured inputs, bit timing and threshold", () => {
	const {
		frame,
		decoders: [uartView, i2cView],
	} = fixture();
	const uart = decodeChannel(uartView, frame);
	const i2c = decodeChannel(i2cView, frame);
	assert.deepEqual(
		decodeChannel(withSettings(uartView, { uartThreshold: "6" }), frame).rows,
		[],
	);
	assert.deepEqual(
		decodeChannel(withSettings(i2cView, { i2cThreshold: "2.5" }), frame).rows,
		[],
	);
	assert.equal(uart.inspect(uart.rows[0]).threshold, 2.5);
	assert.equal(uart.inspect(uart.rows[0]).samplesPerBit, 20);
	assert.equal(i2c.inspect(i2c.rows[2]).threshold, 0.9);
	assert.equal(i2c.inspect(i2c.rows[2]).samplesPerBit, 12);
});

test("I²C does not complete a byte across missing samples or damage UART on another trace", () => {
	const {
		frame,
		decoders: [uartView, i2cView],
	} = fixture();
	frame.data[2][210] = NaN;
	const i2c = decodeChannel(i2cView, frame);
	assert.deepEqual(
		i2c.rows.filter((row) => row.kind === "Data").map(({ detail }) => detail),
		["0x5C · NACK (read end)"],
	);
	assert.deepEqual(
		decodeChannel(uartView, frame).rows.map(({ detail }) => detail),
		["0xA5", "0x3C"],
	);
});

test("SPI uses the slot's bit order for both decoding and clock-edge inspection", () => {
	const bits = [1, 0, 0, 1, 0, 1, 1, 0];
	const frame = {
		labels: ["CH2", "CH3"],
		data: [
			Float64Array.from([0, ...bits.flatMap(() => [0, 1]), 0]),
			Float64Array.from([0, ...bits.flatMap((bit) => [bit, bit]), 0]),
		],
		us: 1,
	};
	const view = {
		mode: "spi",
		settings: { sclk: "CH2", mosi: "CH3", spiMode: "0", spiThreshold: "0.5" },
	};
	const msb = decodeChannel(view, frame);
	const lsb = decodeChannel(withSettings(view, { spiOrder: "lsb" }), frame);
	assert.deepEqual(msb.rows, [
		{ start: 2, end: 17, kind: "SPI", detail: "MOSI 0x96" },
	]);
	assert.equal(lsb.rows[0].detail, "MOSI 0x69");
	assert.equal(msb.inspect(msb.rows[0]).bits[0].label, "Bit 7");
	assert.equal(lsb.inspect(lsb.rows[0]).bits[0].label, "Bit 0");
});

function assertUnavailable(view, frame, error) {
	const result = decodeChannel(view, frame);
	assert.equal(result.error, error, JSON.stringify(view));
	assert.deepEqual(result.rows, []);
	assert.equal(result.inspect, undefined);
}

test("missing and reused traces and invalid thresholds cannot produce rows", () => {
	const {
		frame,
		decoders: [uartView, i2cView],
	} = fixture();
	const uartInput =
		"Choose a captured RX signal and enter a positive baud rate and a threshold.";
	const i2cInput =
		"Choose different captured traces for SCL and SDA and enter a threshold.";
	assertUnavailable(withSettings(uartView, { uart: "CH4" }), frame, uartInput);
	assertUnavailable(
		withSettings(uartView, { uartThreshold: "" }),
		frame,
		uartInput,
	);
	for (const settings of [
		{ sda: "CH2" },
		{ scl: "CH4" },
		{ i2cThreshold: " " },
		{ i2cThreshold: "Infinity" },
	])
		assertUnavailable(withSettings(i2cView, settings), frame, i2cInput);

	assertUnavailable(
		{ mode: "spi", settings: { sclk: "CH2", mosi: "CH4", spiThreshold: "1" } },
		frame,
		"Choose captured signals or turn off unneeded SPI lines.",
	);
	assertUnavailable(
		{ mode: "spi", settings: { sclk: "CH2", mosi: "CH2", spiThreshold: "1" } },
		frame,
		"Choose captured traces for SCLK and at least one data line, then enter a threshold.",
	);
});

test("missing, invalid and undersampled rates report their respective errors", () => {
	const {
		frame,
		decoders: [uartView, i2cView],
	} = fixture();
	for (const baud of [undefined, "", "0", "-1", "1.5", "1e999", "not a rate"])
		assertUnavailable(
			withSettings(uartView, { baud }),
			frame,
			"Choose a captured RX signal and enter a positive baud rate and a threshold.",
		);
	assertUnavailable(
		withSettings(uartView, { baud: "500001" }),
		frame,
		"UART needs at least four samples per bit. Capture at a higher sample rate or choose a lower baud rate.",
	);
	for (const mode of ["can", "lin", "manchester"]) {
		for (const rate of [undefined, "0", "-1", "Infinity", "250001"])
			assertUnavailable(
				{ mode, settings: { wire: "CH1", threshold: "1", rate } },
				frame,
				"Enter a positive bit rate with at least eight samples per bit.",
			);
	}
	assertUnavailable(
		i2cView,
		{ ...frame, us: 0 },
		"The capture has no valid sample interval.",
	);
	assertUnavailable(
		{ mode: "onewire", settings: { wire: "CH1", threshold: "1" } },
		{ ...frame, us: 2 },
		"Standard speed requires at least 1 MS/s.",
	);
});
