import assert from "node:assert/strict";
import test from "node:test";
import { decodedCsv, matchesDecoded, overlapsRegion } from "../src/decode.ts";
import {
	decodeCan,
	decodeLin,
	decodeManchester,
	decodeOneWire,
	decodePwm,
} from "../src/protocol.ts";
import { spectrum } from "../src/spectrum.ts";
import { waterfall } from "../src/waterfall.ts";

function raw(...segments) {
	return Float64Array.from(
		segments.flatMap(([value, n]) => Array(n).fill(value)),
	);
}

const msb = (value, bits) =>
	Array.from({ length: bits }, (_, i) => (value >> (bits - 1 - i)) & 1);
const uart = (byte) =>
	[0, ...msb(byte, 8).reverse(), 1].map((bit) => [bit, 10]);

test("PWM uses complete cycles only and does not bridge an absent sample", () => {
	const data = raw(
		[1, 3],
		[0, 3],
		[1, 3],
		[0, 7],
		[1, 4],
		[NaN, 1],
		[0, 9],
		[1, 9],
		[0, 3],
	);
	const rows = decodePwm(data, 0, data.length, 0.5, 2, true);
	assert.deepEqual(
		rows.map(({ start, end }) => [start, end]),
		[[6, 16]],
	);
	assert.match(rows[0].detail, /30%.*6 µs.*20 µs.*50000 Hz/);
});

test("Manchester acquires timing from full-bit edge separation and discards ambiguous phase", () => {
	const pairs = (bits) =>
		bits.flatMap((bit) =>
			bit
				? [
						[0, 8],
						[1, 8],
					]
				: [
						[1, 8],
						[0, 8],
					],
		);
	const data = raw(...pairs([1, 0, 1, 1, 0]), [NaN, 2], ...pairs([1, 1, 1, 1]));
	const rows = decodeManchester(data, 0, data.length, 0.5, 16, true, false);
	assert.deepEqual(rows, [
		{ start: 0, end: 80, kind: "Manchester bits", detail: "10110" },
	]);
});

test("1-Wire reports reset, presence and LSB-first byte, but not a byte beyond a gap", () => {
	const slot = (bit) =>
		bit
			? [
					[0, 6],
					[1, 64],
				]
			: [
					[0, 62],
					[1, 8],
				];
	const data = raw(
		[1, 20],
		[0, 480],
		[1, 30],
		[0, 120],
		[1, 50],
		...msb(0x33, 8).reverse().flatMap(slot),
		[NaN, 1],
		...msb(0x55, 8).reverse().flatMap(slot),
	);
	assert.deepEqual(
		decodeOneWire(data, 0, data.length, 0.5, 1).map(({ kind, detail }) => [
			kind,
			detail,
		]),
		[
			["Reset", "480 µs"],
			["Presence", "120 µs"],
			["Byte", "0x33"],
		],
	);
});

test("LIN checks sync, protected ID parity and the configured checksum model", () => {
	const frame = (sync, pid, checksum) => [
		[1, 20],
		[0, 140],
		[1, 10],
		...uart(sync),
		...uart(pid),
		...uart(0x10),
		...uart(checksum),
		[1, 20],
	];
	const data = raw(
		...frame(0x55, 0x92, 0x5d),
		...frame(0x55, 0x92, 0x5c),
		...frame(0x55, 0x52, 0x9d),
		...frame(0x54, 0x92, 0x5d),
	);
	const rows = decodeLin(data, 0, data.length, 0.5, 10, 1, "enhanced");
	assert.equal(rows.length, 4);
	assert.match(rows[0].detail, /ID 0x12.*0x10.*checksum OK/);
	assert.match(rows[1].detail, /checksum error/);
	assert.match(rows[2].detail, /PID parity error/);
	assert.match(rows[3].detail, /sync error/);
});

// Standard ID 0x123 and payload 0xA5. The CRC-15 value 0x040C is for
// the unstuffed SOF, arbitration, control and data fields of this fixture.
function canFrame(crc, ack, eof = 1) {
	const fields = [
		0,
		...msb(0x123, 11),
		0,
		0,
		0,
		...msb(1, 4),
		...msb(0xa5, 8),
		...msb(crc, 15),
	];
	const stuffed = [];
	let run = 0;
	let prev = -1;
	for (const bit of fields) {
		stuffed.push(bit);
		run = bit === prev ? run + 1 : 1;
		prev = bit;
		if (run === 5) {
			prev = bit ^ 1;
			stuffed.push(prev);
			run = 1;
		}
	}
	return [1, ...stuffed, 1, ack, 1, eof, 1, 1, 1, 1, 1, 1, 1, 1, 1].map(
		(bit, i) => [bit, i ? 10 : 120],
	);
}

test("Classic CAN validates stuffing, CRC, ACK and EOF without crossing NaN", () => {
	const data = raw(
		...canFrame(0x040c, 0),
		...canFrame(0x040d, 1),
		...canFrame(0x040c, 0, 0),
	);
	const rows = decodeCan(data, 0, data.length, 0.5, 10, false);
	assert.equal(rows.length, 3);
	assert.match(rows[0].detail, /0x123.*0xA5.*CRC OK.*ACK/);
	assert.match(rows[1].detail, /CRC error.*no ACK/);
	assert.match(rows[2].detail, /form error/);
	data[180] = NaN;
	assert.ok(
		!decodeCan(data, 0, data.length, 0.5, 10, false).some(
			({ start, end }) => start < 180 && end > 180,
		),
	);
});

test("decoder export and search retain event detail while waveform overlap is half-open", () => {
	const row = { start: 10, end: 20, kind: "Data", detail: '0x3A, "ACK"' };
	assert.ok(matchesDecoded(row, 2, " data  0X3a "));
	assert.ok(!matchesDecoded(row, 2, "0x3b"));
	assert.ok(overlapsRegion(row, { start: 19, end: 21 }));
	assert.ok(!overlapsRegion(row, { start: 20, end: 21 }));
	assert.ok(!overlapsRegion(row, { start: 15, end: 15 }));
	assert.equal(
		decodedCsv([row], 2),
		'start_us,end_us,event,detail,partial_start,partial_end\r\n20,40,"Data","0x3A, ""ACK""",false,false\r\n',
	);
});

test("each FFT window corrects peak voltage for coherent gain", () => {
	const data = Float64Array.from(
		{ length: 256 },
		(_, i) => 4 + 2 * Math.cos((2 * Math.PI * 17 * i) / 256),
	);
	for (const taper of ["rectangular", "hann", "hamming", "blackman"]) {
		const fft = spectrum(data, 0, data.length, 1, taper);
		assert.ok(Math.abs(fft.peak.volts - 2) < 1e-10, taper);
		assert.ok(Math.abs(fft.peak.hz - 17 * fft.binHz) < 1e-8, taper);
	}
});

test("waterfall keeps real window times, distinct tones, and leaves crossing windows empty", () => {
	const data = Float64Array.from({ length: 256 }, (_, i) =>
		i >= 80 && i < 128
			? NaN
			: Math.sin((2 * Math.PI * (i < 128 ? 4 : 12) * i) / 64),
	);
	const map = waterfall(data, 0, data.length, 2, 64, "hann");
	assert.deepEqual(
		map.slices.map(({ start, volts }) => [start, Boolean(volts)]),
		[
			[0, true],
			[32, false],
			[64, false],
			[96, false],
			[128, true],
			[160, true],
			[192, true],
		],
	);
	const peakBin = (volts) => volts.indexOf(Math.max(...volts));
	assert.equal(peakBin(map.slices[0].volts), 4);
	assert.equal(peakBin(map.slices[4].volts), 12);
	assert.equal(map.binHz, 1e6 / 2 / 64);
});
