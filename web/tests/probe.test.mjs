import assert from "node:assert/strict";
import test from "node:test";
import { probe } from "../src/probe.ts";

function scope() {
	const endpoints = [
		{ direction: "in", endpointNumber: 6 },
		{ direction: "out", endpointNumber: 2 },
	].map((e) => ({ ...e, type: "bulk", packetSize: 512 }));
	const configuration = {
		configurationValue: 1,
		interfaces: [
			{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, endpoints }] },
		],
	};
	return {
		vendorId: 0x04b5,
		productId: 0x6cde,
		configurations: [configuration],
		configuration,
		opened: false,
		reads: [],
		open() {
			this.opened = true;
		},
		claimInterface(n) {
			assert.equal(n, 0);
		},
		close() {
			this.opened = false;
		},
		controlTransferIn(setup, size) {
			assert.equal(setup.request, 0xa2);
			this.reads.push(setup.value);
			const data = new DataView(new ArrayBuffer(size));
			if (setup.value === 0x1580) {
				const bytes = new Uint8Array(data.buffer);
				bytes.set(Buffer.from("6000"), 6);
				bytes.set(Buffer.from("V1.00"), 14);
			}
			if (setup.value === 0x1600) data.setUint16(1152, 0xfbcf, true);
			return { status: "ok", data };
		},
	};
}
const progress = () => {};
test("missing gain marker is not a calibrated result", async () => {
	const usb = scope();
	const result = await probe(usb, progress);
	assert.equal(result.offset, true);
	assert.equal(result.gain, false);
	assert.equal(usb.opened, false);
	assert.deepEqual(usb.reads, [...Array(21).fill(0x1580), 0x1600, 0x1b00]);
});
test("generic FX2 and mismatched descriptors receive no requests", async () => {
	for (const overrides of [
		{ vendorId: 0x04b4, productId: 0x8613 },
		{ configurations: [] },
	]) {
		const usb = Object.assign(scope(), overrides);
		await assert.rejects(probe(usb, progress), /identity|endpoints/);
		assert.deepEqual(usb.reads, []);
	}
});
for (const [name, reply, reason] of [
	[
		"short",
		{ status: "ok", data: new DataView(new ArrayBuffer(70)) },
		/70 of 71/,
	],
	["stall", { status: "stall" }, /stall/],
	[
		"unknown board",
		{ status: "ok", data: new DataView(new ArrayBuffer(71)) },
		/Expected a 6000/,
	],
	["disconnect", null, /disconnected/],
]) {
	test(`${name} stops immediately and closes the handle`, async () => {
		const usb = scope();
		let calls = 0;
		usb.controlTransferIn = () => {
			calls++;
			if (!reply) throw new Error("disconnected");
			return reply;
		};
		await assert.rejects(probe(usb, progress), reason);
		assert.equal(calls, 1);
		assert.equal(usb.opened, false);
	});
}
