import assert from "node:assert/strict";
import test from "node:test";
import {
	offsetStart,
	offsets,
	prepareRestore,
	prepareSave,
} from "../src/offset-plan.ts";
import { address } from "../src/zero-model.ts";

function fixture() {
	const image = new Uint8Array(8192);
	const table = offsets(image);
	table.setUint16(1152, 0xfbcf, true);
	new DataView(image.buffer).setUint16(0x1b00 + 576, 0xfacf, true);
	for (let cell = 0; cell < 36; cell++) {
		const { at } = address(cell);
		table.setUint16(at, 12287, true);
		table.setUint16(at + 2, 45056, true);
	}
	const backup = new Uint8Array(1732);
	backup.set(image.subarray(offsetStart, offsetStart + 1154));
	backup.set(image.subarray(0x1b00, 0x1b00 + 578), 1154);
	const next = offsets(image.slice());
	for (const cell of [0, 35]) {
		const { at } = address(cell);
		next.setUint16(at, 12291, true);
		next.setUint16(at + 2, 45055, true);
	}
	return { image, backup, next };
}

test("only measured endpoint pairs change; complete and interrupted saves restore byte-for-byte", async () => {
	const { image, backup, next } = fixture();
	const { target, receipt, changes } = await prepareSave(image, next, backup);
	assert.deepEqual(changes, [0, 35]);
	for (let n = 1; n <= 8; n++) {
		const partial = image.slice();
		for (let i = 0; i < n; i++) {
			const at = offsetStart + address(i < 4 ? 0 : 35).at + (i % 4);
			partial[at] = target[at];
		}
		const recovery = await prepareRestore(partial, backup, receipt);
		assert.deepEqual(recovery.target, image);
		assert.deepEqual(recovery.changes, n <= 4 ? [0] : [0, 35]);
	}
	await assert.rejects(
		prepareRestore(image, backup, receipt),
		/already stored/,
	);
});
test("reject changes to marker, inactive rows, excessive endpoint shifts and a stale backup", async () => {
	for (const at of [0, 1152, address(4).at + 1]) {
		const { image, next, backup } = fixture();
		next.setUint8(at, next.getUint8(at) ^ 4);
		await assert.rejects(prepareSave(image, next, backup), /outside/);
	}
	const { image, next, backup } = fixture();
	backup[1600] ^= 1;
	await assert.rejects(prepareSave(image, next, backup), /exact backup/);
});
test("rollback rejects other devices, unrelated damage, third states, changed receipt and wrong backups", async () => {
	const { image, backup, next } = fixture();
	const { target, receipt } = await prepareSave(image, next, backup);
	for (const at of [0, 0x1580, 0x1b00, 8191, offsetStart + address(0).at]) {
		const changed = target.slice();
		changed[at] ^= 32;
		await assert.rejects(
			prepareRestore(changed, backup, receipt),
			/changed|Unknown/,
		);
	}
	await assert.rejects(
		prepareRestore(target, backup, { ...receipt, proposed: [0, 1] }),
		/verification/,
	);
	backup[0] ^= 1;
	await assert.rejects(
		prepareRestore(target, backup, receipt),
		/does not match/,
	);
});
