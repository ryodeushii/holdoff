import assert from "node:assert/strict";
import test from "node:test";
import { acquire, calibration } from "../src/acquire.ts";

const offset = new DataView(new ArrayBuffer(1154));
const gain = new DataView(new ArrayBuffer(578));
for (let i = 0; i < 4; i++) {
	const index = 2 * (100 + 144 * i);
	offset.setUint16(index, 1000, true);
	offset.setUint16(index + 2, 5000, true);
	gain.setUint16(2 * (44 + i * 72), 1023 + i, true);
}
test("unit-specific trim and centered positions account for disabled channels", () => {
	const { positions, amp } = calibration(offset, gain);
	assert.deepEqual(positions, [
		[0, 0, 191, 11],
		[1, 0, 191, 11],
		[2, 0, 185, 11],
		[4, 0, 185, 11],
	]);
	assert.deepEqual(amp.slice(2, 10), [255, 3, 0, 4, 1, 4, 2, 4]);
	assert.deepEqual(amp.slice(18, 22), [129, 255, 255, 1]);
});
function fixture(version = 0xe005, length = 8192) {
	const commands = [];
	const device = {
		controlTransferOut(setup) {
			assert.equal(setup.request, 0xb3);
			return { status: "ok", bytesWritten: 10 };
		},
		controlTransferIn(setup) {
			assert.equal(setup.request, 0xb2);
			return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
		},
		transferOut(ep, bytes) {
			assert.equal(ep, 2);
			commands.push([...bytes]);
			return { status: "ok", bytesWritten: bytes.length };
		},
		transferIn(ep, size) {
			assert.equal(ep, 6);
			const cmd = commands.at(-1)[0];
			const data = new DataView(new ArrayBuffer(cmd === 5 ? length : size));
			if (cmd === 12) data.setUint16(0, version, true);
			else if (cmd === 6) data.setUint16(0, 3, true);
			else if (cmd === 13) data.setUint16(2, 0x1007, true);
			else if (cmd === 5) data.setUint16(0, 0xc080, true);
			else assert.fail("unexpected read");
			return { status: "ok", data };
		},
	};
	const controller = new AbortController();
	const frames = [];
	return {
		commands,
		frames,
		run: () =>
			acquire(
				device,
				offset,
				gain,
				controller.signal,
				(frame) => {
					frames.push(frame);
					controller.abort();
				},
				() => {},
			),
	};
}
test("reject another FPGA before sending any configuration", async () => {
	const f = fixture(0xd001);
	await assert.rejects(f.run(), /E005/);
	assert.deepEqual(f.commands, [[12, 0]]);
});
test("wrapped RAM window maintains CH3, CH4 order and disarms on stop", async () => {
	const f = fixture();
	await f.run();
	assert.deepEqual(f.commands.slice(-6), [
		[3, 0, 0, 0],
		[6, 0],
		[13, 0],
		[14, 0, 0, 240],
		[5, 0, 0, 16],
		[3, 0, 4, 0],
	]);
	assert.equal(f.frames.length, 1);
	assert.equal(f.frames[0].getUint16(0, true), 0xc080);
});
test("truncated RAM is never displayed", async () => {
	const f = fixture(0xe005, 512);
	await assert.rejects(f.run(), /Incomplete frame/);
	assert.equal(f.frames.length, 0);
});
