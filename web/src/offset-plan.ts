import { endpointPairValid } from "./endpoint-trial.ts";
import { address, cells, fingerprint } from "./zero-model.ts";

export const offsetStart = 0x1600;
export const imageSize = 8192;
const offsetSize = 1154;
const gainStart = 0x1b00;
const gainSize = 578;
const wordPair = (t: DataView, at: number) => ({
	lo: t.getUint16(at, true),
	hi: t.getUint16(at + 2, true),
});
export function offsets(image: Uint8Array) {
	return new DataView(image.buffer, image.byteOffset + offsetStart, offsetSize);
}
export function digest(data: Uint8Array) {
	return fingerprint(
		new DataView(data.buffer, data.byteOffset, data.byteLength),
	);
}
export function sameBytes(a: Uint8Array, b: Uint8Array) {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

// A plan is confined to the 36 measured pairs. In particular it cannot edit
// unused rows, calibration markers, gain, identity, boot header or code.
export function changedCells(original: DataView, next: DataView) {
	if (
		original.byteLength !== offsetSize ||
		next.byteLength !== offsetSize ||
		original.getUint16(1152, true) !== 0xfbcf
	)
		throw Error("Invalid stored offsets.");
	const allowed = new Uint8Array(offsetSize);
	const changes: number[] = [];
	for (let cell = 0; cell < cells; cell++) {
		const { at } = address(cell);
		if (original.getUint32(at, true) === next.getUint32(at, true)) continue;
		if (!endpointPairValid(wordPair(original, at), wordPair(next, at)))
			throw Error("Endpoint change outside validated limits.");
		allowed.fill(1, at, at + 4);
		changes.push(cell);
	}
	for (let i = 0; i < offsetSize; i++)
		if (!allowed[i] && original.getUint8(i) !== next.getUint8(i))
			throw Error("Unexpected change outside measured pairs.");
	if (!changes.length) throw Error("No offset changes to save.");
	return changes;
}
export async function tableDigest(image: Uint8Array) {
	return fingerprint(
		offsets(image),
		new DataView(image.buffer, image.byteOffset + gainStart, gainSize),
	);
}
export type Receipt = {
	before: string;
	after: string;
	backup: string;
	proposed: number[];
};
export async function prepareSave(
	image: Uint8Array,
	next: DataView,
	backup: Uint8Array,
) {
	if (
		image.length !== imageSize ||
		backup.length !== offsetSize + gainSize ||
		(await tableDigest(image)) !== (await digest(backup))
	)
		throw Error(
			"Choose the exact backup downloaded from this scope before the trial.",
		);
	const changes = changedCells(offsets(image), next);
	const target = image.slice();
	target.set(
		new Uint8Array(next.buffer, next.byteOffset, next.byteLength),
		offsetStart,
	);
	const receipt: Receipt = {
		before: await digest(image),
		after: await digest(target),
		backup: await digest(backup),
		proposed: changes.flatMap((cell) => [
			cell,
			next.getUint32(address(cell).at, true),
		]),
	};
	return { changes, target, receipt };
}
// A receipt is only evidence. Reconstruct both complete images independently,
// including untouched bytes, and reject a third state at any byte.
export async function prepareRestore(
	image: Uint8Array,
	backup: Uint8Array,
	receipt: Receipt,
) {
	if (
		image.length !== imageSize ||
		backup.length !== offsetSize + gainSize ||
		(await digest(backup)) !== receipt.backup
	)
		throw Error(
			"Previous calibration backup does not match the saved receipt.",
		);
	const target = image.slice();
	target.set(backup.subarray(0, offsetSize), offsetStart);
	if (
		(await digest(target)) !== receipt.before ||
		(await tableDigest(target)) !== receipt.backup
	)
		throw Error("Device, firmware, gain or unrelated EEPROM data changed.");
	const next = target.slice(),
		proposed = offsets(next),
		words = receipt.proposed;
	if (!Array.isArray(words) || words.length > 2 * cells || words.length % 2)
		throw Error("Invalid rollback receipt.");
	for (let i = 0; i < words.length; i += 2) {
		const value = words[i + 1];
		if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
			throw Error("Invalid endpoint in receipt.");
		proposed.setUint32(address(words[i]).at, value, true);
	}
	if ((await digest(next)) !== receipt.after)
		throw Error("Rollback receipt failed verification.");
	const allowed = changedCells(offsets(target), proposed);
	if (image.some((v, i) => v !== target[i] && v !== next[i]))
		throw Error(
			"Unknown EEPROM state. Stop and inspect before attempting recovery.",
		);
	const current = offsets(image),
		previous = offsets(target);
	const changes = allowed.filter((cell) => {
		const { at } = address(cell);
		return current.getUint32(at, true) !== previous.getUint32(at, true);
	});
	if (!changes.length)
		throw Error("The previous calibration is already stored.");
	return { changes, target, receipt };
}
