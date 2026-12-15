import assert from "node:assert/strict";
import test from "node:test";
import { decodeI2c } from "../src/decode.ts";
import * as protocol from "../src/protocol.ts";

test("I²C inspection uses the captured address, direction, data and ACK samples", () => {
	const clock = [3.3, 3.3, 3.3];
	const line = [3.3, 3.3, 0.1];
	const sample = (scl, sda) => {
		clock.push(scl);
		line.push(sda);
	};
	const byte = (value, ack, count = 9) => {
		const rises = [];
		for (let i = 0; i < count; ++i) {
			const sda = i === 8 ? ack : value & (128 >> i) ? 2.8 : 0.1;
			sample(0, sda);
			if (i % 2 === 0) sample(0, sda);
			rises.push(clock.length);
			sample(3.3, sda);
		}
		return rises;
	};
	const write = byte(0xa0, 0.1);
	sample(0, 3.3);
	sample(3.3, 3.3);
	sample(3.3, 0.1);
	const read = byte(0xa1, 0.1);
	const data = byte(0x37, 1.65);
	byte(0xff, 0.1, 3);
	const scl = Float64Array.from(clock);
	const sda = Float64Array.from(line);
	const decode = (threshold) => decodeI2c(scl, sda, 0, scl.length, threshold);
	const rows = decode(1.65);
	assert.deepEqual(
		rows.map(({ kind }) => kind),
		["START", "Address", "Repeated START", "Address", "Data"],
	);
	const inspect = (row, threshold = 1.65) =>
		protocol.inspectI2c(scl, sda, row, threshold);
	assert.equal(inspect(rows[2]), undefined);
	const address = inspect(rows[1]);
	assert.deepEqual(address.roles, ["SCL", "SDA"]);
	assert.equal(address.edge, "rising");
	assert.deepEqual(
		address.bits.map(({ index }) => index),
		write,
	);
	assert.deepEqual(
		address.bits
			.slice(-2)
			.map(({ label, readings }) => [label, readings[1].logic]),
		[
			["R/W", 0],
			["ACK", 0],
		],
	);
	assert.equal(address.bits[0].label, "Address bit 6");
	assert.deepEqual(
		inspect(rows[3]).bits.map(({ index }) => index),
		read,
	);
	assert.equal(inspect(rows[3]).bits[7].readings[1].logic, 1);
	const details = inspect(rows[4]);
	assert.deepEqual(
		details.bits.map(({ index }) => index),
		data,
	);
	assert.equal(details.bits[0].label, "Data bit 7");
	assert.deepEqual(details.bits[8], {
		label: "NACK",
		index: data[8],
		readings: [
			{ value: 3.3, logic: 1 },
			{ value: 1.65, logic: 1 },
		],
	});
	const stricter = decode(1.66);
	assert.equal(inspect(stricter[4], 1.66).bits[8].label, "ACK");
	assert.equal(stricter.length, 5); // The next byte is cut short, even with ACK.
	assert.equal(inspect({ ...rows[4], end: data[7] + 1 }), undefined);
	sda[data[2] - 1] = NaN;
	assert.equal(inspect(rows[4]), undefined);
	sda[data[2] - 1] = 0.1;
	assert.equal(inspect(rows[4]), undefined); // SDA and SCL now change together.
});

test("I²C inspection separates the 10-bit header prefix, address bits and low byte", () => {
	const scl = new Float64Array(39).fill(1);
	const sda = new Float64Array(39).fill(1);
	sda[2] = 0;
	let at = 3;
	for (const [value, nack] of [
		[0xf4, 0],
		[0xb3, 1],
	]) {
		for (let bit = 7; bit >= -1; --bit) {
			scl[at] = 0;
			sda[at] = sda[at + 1] = bit < 0 ? nack : (value >> bit) & 1;
			at += 2;
		}
	}
	const [, header, low] = decodeI2c(scl, sda, 0, scl.length, 0.5);
	assert.equal(header.kind, "10-bit header");
	assert.equal(low.fault, "address-nack");
	const inspect = (row) =>
		protocol.inspectI2c(scl, sda, row, 0.5).bits.map(({ label }) => label);
	assert.deepEqual(inspect(header).slice(4), [
		"Prefix bit 3",
		"Address bit 9",
		"Address bit 8",
		"R/W",
		"ACK",
	]);
	assert.deepEqual(inspect(low), [
		"Address bit 7",
		"Address bit 6",
		"Address bit 5",
		"Address bit 4",
		"Address bit 3",
		"Address bit 2",
		"Address bit 1",
		"Address bit 0",
		"NACK",
	]);
});

const spiMode0 = { csActiveHigh: false, mode: 0 };

function pulses(length, rises, highSamples = 2) {
	const clock = new Float64Array(length);
	for (const i of rises) clock.fill(3.3, i, i + highSamples);
	return clock;
}

test("SPI suggests a recurring clock rate without averaging across burst gaps", () => {
	const clock = pulses(80, [2, 8, 14, 21, 28, 50, 56, 62, 69]);
	const evidence = protocol.spiClockEvidence(
		clock,
		0,
		clock.length,
		1.65,
		0.5,
		spiMode0,
	);
	assert.deepEqual(evidence, {
		edge: "rising",
		hz: 2e6 / (45 / 7),
		samplesPerBit: 45 / 7,
		minSamples: 6,
		maxSamples: 7,
		intervals: 7,
		omittedIntervals: 1,
		sparse: false,
	});
	assert.equal(
		protocol.spiClockEvidence(clock, 0, 14, 1.65, 0.5, spiMode0),
		undefined,
	);
	assert.equal(
		protocol.spiClockEvidence(clock, 0, 80, 3.4, 0.5, spiMode0),
		undefined,
	);
	assert.equal(
		protocol.spiClockEvidence(
			pulses(40, [2, 6, 10, 20, 30]),
			0,
			40,
			1.65,
			1,
			spiMode0,
		),
		undefined,
	);
});

test("SPI evidence respects CS polarity, selected edge and missing samples", () => {
	const clock = pulses(55, [2, 8, 14, 20, 26, 32, 38, 44, 50]);
	const cs = new Float64Array(55);
	cs.fill(3.3, 4, 29);
	cs.fill(3.3, 36, 55);
	cs[16] = NaN;
	clock[47] = NaN;
	const evidence = protocol.spiClockEvidence(clock, 4, 55, 1.65, 1, {
		cs,
		csActiveHigh: true,
		mode: 1,
	});
	assert.equal(evidence.edge, "falling");
	assert.equal(evidence.intervals, 2);
	assert.equal(evidence.omittedIntervals, 0);
	assert.equal(evidence.hz, 1e6 / 6);
	assert.equal(evidence.sparse, false);
});

test("SPI evidence warns when clock duty leaves only one captured sample in a phase", () => {
	const clock = pulses(24, [2, 7, 12, 17], 1);
	const evidence = protocol.spiClockEvidence(clock, 0, 24, 1.65, 1, spiMode0);
	assert.equal(evidence.samplesPerBit, 5);
	assert.equal(evidence.sparse, true);
});
