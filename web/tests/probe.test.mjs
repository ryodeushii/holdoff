import assert from "node:assert/strict";
import test from "node:test";
import { query, send } from "../src/acquire.ts";
import { factoryProbe, probe, setZeroOverride } from "../src/probe.ts";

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
test("Stop output waits for a pending scope reply, then runs even if the reply fails", async () => {
	const entered = Promise.withResolvers(),
		reply = Promise.withResolvers();
	const commands = [];
	const usb = {
		controlTransferOut() {
			return { status: "ok", bytesWritten: 10 };
		},
		controlTransferIn() {
			return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
		},
		transferOut(_, bytes) {
			commands.push([...bytes]);
			return { status: "ok", bytesWritten: bytes.length };
		},
		transferIn() {
			entered.resolve();
			return reply.promise;
		},
	};
	const queryResult = query(usb, [6, 0], 2);
	await entered.promise;
	const stop = send(usb, [48, 0, 1, 0]);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(commands, [[6, 0]]);
	reply.resolve({ status: "stall" });
	await assert.rejects(queryResult, /Invalid reply/);
	await stop;
	assert.deepEqual(commands, [
		[6, 0],
		[48, 0, 1, 0],
	]);
});
test("missing gain marker is not a calibrated result", async () => {
	const usb = scope();
	const result = await probe(usb, progress);
	assert.equal(result.offset, true);
	assert.equal(result.gain, false);
	assert.equal(usb.opened, false);
	assert.deepEqual(usb.reads, [...Array(21).fill(0x1580), 0x1600, 0x1b00]);
});
test("temporary shifts cannot replace factory reads and disappear on release", async () => {
	const usb = scope(),
		read = usb.controlTransferIn;
	usb.controlTransferIn = function (setup, size) {
		const packet = read.call(this, setup, size);
		if (setup.value === 0x1b00) packet.data.setUint16(576, 0xfacf, true);
		return packet;
	};
	setZeroOverride(usb, async ({ offset }) => {
		const temporary = new DataView(offset.buffer.slice(0));
		temporary.setUint16(120, 25000, true);
		return temporary;
	});
	const trial = async (offset) =>
		assert.equal(offset.getUint16(120, true), 25000);
	await probe(usb, progress, trial);
	await factoryProbe(usb, progress, async ({ offset }) =>
		assert.equal(offset.getUint16(120, true), 0),
	);
	setZeroOverride(usb);
	await probe(usb, progress, async (offset) =>
		assert.equal(offset.getUint16(120, true), 0),
	);
	assert.equal(usb.opened, false);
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
