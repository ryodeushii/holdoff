import assert from "node:assert/strict";
import test from "node:test";
import { decodeChannel } from "../src/decode-channel.ts";
import { decodeCan } from "../src/protocol.ts";
import { canFixture } from "./fixture-can.mjs";

const period = 10;
const decode = (samples, threshold = 0.5) =>
	decodeCan(samples, 0, samples.length, threshold, period, false);
const channel = (samples, dominant = "low") =>
	decodeChannel(
		{
			mode: "can",
			settings: { wire: "CH 1", threshold: "1.5", rate: "100000", dominant },
		},
		{ data: [samples], labels: ["CH 1"], us: 1 },
	);

const analog = (samples, inverted = false) =>
	samples.map((bit) => (bit !== Number(inverted) ? 3.1 : 0.2));
const field = (bits, label) =>
	bits
		.filter((bit) => bit.label.startsWith(`${label} bit `))
		.reduce((value, { readings }) => value * 2 + readings[0].logic, 0);

const standard = { id: 0x123, data: [0xa5] };
const extended = { id: 0x1abcdeff, extended: true, data: [0, 0xff] };

test("Classic CAN reports structured standard and extended frames with unchanged details", () => {
	const rows = decode(canFixture([standard, extended]));
	assert.deepEqual(
		rows.map(({ can, detail }) => ({ can, detail })),
		[
			{
				can: {
					...standard,
					extended: false,
					remote: false,
					dlc: 1,
					faults: [],
					run: 0,
				},
				detail: "Standard ID 0x123 · DLC 1 · 0xA5 · CRC OK · ACK",
			},
			{
				can: { ...extended, remote: false, dlc: 2, faults: [], run: 0 },
				detail: "Extended ID 0x1ABCDEFF · DLC 2 · 0x00 0xFF · CRC OK · ACK",
			},
		],
	);
});

test("CAN channel inspection exposes on-wire fields and the actual sample voltages", () => {
	const samples = analog(canFixture([standard, extended]));
	samples[127] = 0.32;
	const view = channel(samples);
	const inspection = view.inspect(view.rows[0]);
	assert.deepEqual(inspection.roles, ["CAN"]);
	assert.equal(inspection.threshold, 1.5);
	assert.equal(inspection.samplesPerBit, period);
	const { bits } = inspection;
	assert.deepEqual(bits[0], {
		label: "SOF",
		index: 127,
		readings: [{ value: 0.32, logic: 0 }],
	});
	assert.equal(field(bits, "ID A"), 0x123);
	assert.equal(field(bits, "DLC"), 1);
	assert.equal(field(bits, "Data 0"), 0xa5);
	assert.equal(field(bits, "CRC"), 0x040c);
	assert.ok(bits.some(({ label }) => label === "Stuff bit"));
	assert.equal(
		bits.find(({ label }) => label === "ACK").readings[0].value,
		0.2,
	);
	assert.equal(bits.at(-1).label, "EOF bit 0");
	assert.deepEqual(
		bits.map(({ index }) => index),
		Array.from({ length: bits.length }, (_, i) => 127 + i * period),
	);

	const extBits = view.inspect(view.rows[1]).bits;
	assert.equal(
		extBits.find(({ label }) => label === "SRR").readings[0].logic,
		1,
	);
	assert.equal(
		extBits.find(({ label }) => label === "IDE").readings[0].logic,
		1,
	);
	assert.equal(
		field(extBits, "ID A") * 2 ** 18 + field(extBits, "ID B"),
		extended.id,
	);
	const inverted = channel(analog(canFixture([standard]), true), "high");
	assert.deepEqual(inverted.rows[0].can, view.rows[0].can);
	const invertedBits = inverted.inspect(inverted.rows[0]).bits;
	assert.deepEqual(invertedBits[0].readings, [{ value: 3.1, logic: 0 }]);
	assert.equal(field(invertedBits, "ID A"), standard.id);
});

test("CAN inspection includes the observed CRC, ACK, form and stuffing errors", () => {
	const samples = analog(
		canFixture([
			{ ...standard, fault: "crc" },
			{ ...extended, fault: "no-ack" },
		]),
	);
	const view = channel(samples);
	assert.deepEqual(
		view.rows.map((row) => row.can.faults),
		[["crc"], ["no-ack"]],
	);
	assert.equal(field(view.inspect(view.rows[0]).bits, "CRC"), 0x040d);
	assert.equal(
		view.inspect(view.rows[1]).bits.find(({ label }) => label === "ACK")
			.readings[0].logic,
		1,
	);

	const eofSample = view.inspect(view.rows[1]).bits.at(-1).index;
	samples.fill(0.2, eofSample - 7, eofSample + 3);
	const form = channel(samples);
	assert.deepEqual(form.rows[1].can.faults, ["no-ack", "form"]);
	assert.match(form.rows[1].detail, /no ACK · form error$/);
	assert.equal(form.inspect(form.rows[1]).bits.at(-1).readings[0].logic, 0);

	const badStuff = canFixture([{ id: 0, data: [] }]);
	badStuff.fill(0, 170, 180); // SOF and four dominant ID bits require recessive stuffing here.
	const broken = channel(analog(badStuff));
	assert.deepEqual(broken.rows[0].can, { data: [], faults: ["stuff"], run: 0 });
	assert.equal(broken.rows[0].detail, "stuffing error");
	assert.deepEqual(broken.inspect(broken.rows[0]).bits.at(-1), {
		label: "Stuff error",
		index: 177,
		readings: [{ value: 0.2, logic: 0 }],
	});
});

test("CAN preserves a frame's header and complete payload bytes before a stuffing fault", () => {
	const samples = analog(canFixture([{ ...standard, data: [0xa5, 0, 0xff] }]));
	const good = channel(samples);
	const { bits } = good.inspect(good.rows[0]);
	const start = bits.findIndex(({ label }) => label === "Data 1 bit 7");
	const { index, readings } = bits
		.slice(start)
		.find(({ label }) => label === "Stuff bit");
	samples.fill(readings[0].logic ? 0.2 : 3.1, index - 7, index + 3);

	const broken = channel(samples);
	assert.deepEqual(broken.rows[0].can, {
		...standard,
		extended: false,
		remote: false,
		dlc: 3,
		faults: ["stuff"],
		run: 0,
	});
	assert.equal(
		broken.rows[0].detail,
		"Standard ID 0x123 · DLC 3 · 0xA5 · stuffing error",
	);
	assert.equal(broken.inspect(broken.rows[0]).bits.at(-1).index, index);
});

test("CAN marks the FD flag unsupported instead of reporting a Classic payload", () => {
	const samples = analog(canFixture([standard]));
	const good = channel(samples);
	const { index } = good
		.inspect(good.rows[0])
		.bits.find(({ label }) => label === "r0");
	samples.fill(3.1, index - 7, index + 3);
	const unsupported = channel(samples);
	assert.deepEqual(unsupported.rows[0].can, {
		id: standard.id,
		extended: false,
		remote: false,
		data: [],
		faults: ["unsupported"],
		run: 0,
	});
	assert.equal(
		unsupported.rows[0].detail,
		"CAN FD or invalid reserved bit; only classic frames are decoded",
	);
	assert.equal(
		unsupported.inspect(unsupported.rows[0]).bits.at(-1).label,
		"r0",
	);
});

test("CAN rows and inspectors stop at missing samples and resume in the next finite run", () => {
	const first = canFixture([standard]);
	const second = canFixture([extended]);
	const samples = analog(new Float64Array([...first, ...second]));
	const intact = channel(samples);
	samples[200] = NaN;
	samples[first.length - 1] = NaN;
	assert.equal(intact.inspect(intact.rows[0]), undefined);
	const resumed = channel(samples);
	assert.equal(resumed.rows.length, 1);
	assert.equal(resumed.rows[0].can.id, extended.id);
	assert.equal(resumed.rows[0].can.run, first.length);
	assert.equal(resumed.rows[0].start, first.length + 120);
	assert.equal(
		resumed.inspect(resumed.rows[0]).bits[0].index,
		first.length + 127,
	);
});
