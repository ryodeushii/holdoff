import assert from "node:assert/strict";
import test from "node:test";
import { canGroups, estimateCanRate } from "../src/can-traffic.ts";
import { decodeCan } from "../src/protocol.ts";
import { canFixture } from "./fixture-can.mjs";

const frame = { id: 0x123, data: [0x12, 0x34] };
const decode = (samples) =>
	decodeCan(samples, 0, samples.length, 0.5, 10, false);

function separated(first, second) {
	const samples = new Float64Array(first.length + 1 + second.length);
	samples.set(first);
	samples[first.length] = NaN;
	samples.set(second, first.length + 1);
	return samples;
}

test("CAN rate counts complete CRC-good frames, including a frame without ACK", () => {
	const samples = canFixture(
		[frame, { ...frame, fault: "no-ack" }, { ...frame, fault: "crc" }],
		8,
	);
	assert.deepEqual(estimateCanRate(samples, 0.25, 0.5, false), {
		rate: 500_000,
		count: 2,
	});
	const dominantHigh = canFixture([frame], 32).map((bit) => 1 - bit);
	assert.deepEqual(estimateCanRate(dominantHigh, 0.25, 0.5, true), {
		rate: 125_000,
		count: 1,
	});
});

test("CAN rate rejects idle, damaged, truncated, and undersampled traffic", () => {
	const estimate = (samples, us = 0.2) =>
		estimateCanRate(samples, us, 0.5, false);
	assert.equal(estimate(new Float64Array(2000).fill(1)), undefined);
	assert.equal(estimate(canFixture([{ ...frame, fault: "crc" }])), undefined);
	const full = canFixture([frame]);
	assert.equal(estimate(full.subarray(0, full.length - 100)), undefined);
	assert.equal(estimate(canFixture([frame], 7), 2 / 7), undefined);
});

test("CAN rate rejects mixed validated rates even when one has more frames", () => {
	const samples = separated(
		canFixture([frame, frame]),
		canFixture([frame], 20),
	);
	assert.equal(estimateCanRate(samples, 0.2, 0.5, false), undefined);
});

test("CAN groups distinguish ID widths, report latest byte changes and use a strict late limit", () => {
	const rows = decode(
		canFixture([
			frame,
			{ ...frame, extended: true },
			{ ...frame, data: [0xaa, 0x34] },
			{ ...frame, data: [0xaa, 0x55, 0x11], idle: 200 },
		]),
	);
	const expectedUs = (rows[2].start - rows[0].start) * 0.2;
	assert.deepEqual(canGroups(rows, 0.2, expectedUs), [
		{
			id: frame.id,
			extended: false,
			count: 3,
			last: [0xaa, 0x55, 0x11],
			changed: [1, 2],
			minUs: expectedUs,
			maxUs: (rows[3].start - rows[2].start) * 0.2,
			late: [rows[3].start],
			start: rows[0].start,
		},
		{
			id: frame.id,
			extended: true,
			count: 1,
			last: frame.data,
			changed: [],
			late: [],
			start: rows[1].start,
		},
	]);
});

test("CAN groups do not compare payload or timing across corrupt frames or finite runs", () => {
	const rows = decode(
		separated(
			canFixture([
				frame,
				{ id: 0x456, data: [0xff], fault: "crc" },
				{ ...frame, data: [0x88] },
			]),
			canFixture([{ ...frame, data: [0x99] }]),
		),
	);
	assert.deepEqual(canGroups(rows, 0.2, 1), [
		{
			id: frame.id,
			extended: false,
			count: 3,
			last: [0x99],
			changed: [],
			late: [],
			start: rows[0].start,
		},
	]);
});

test("CAN remote requests do not enter or reset payload groups", () => {
	const [first, request, next] = decode(
		canFixture([frame, frame, { ...frame, data: [0xff, 0x34] }]),
	);
	const rows = [
		first,
		{ ...request, can: { ...request.can, remote: true, data: [] } },
		next,
	];
	const [{ count, changed, minUs }] = canGroups(rows, 0.2);
	assert.deepEqual(
		{ count, changed, minUs },
		{
			count: 2,
			changed: [0],
			minUs: (next.start - first.start) * 0.2,
		},
	);
});
