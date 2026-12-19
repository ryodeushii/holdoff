import { checkFpga } from "./acquire.ts";
import {
	digest,
	imageSize,
	offsetStart,
	prepareRestore,
	prepareSave,
	type Receipt,
	sameBytes,
} from "./offset-plan.ts";
import { type StoredTables, transaction, transfer } from "./probe.ts";
import { scopeWrites } from "./scope-writes.ts";
import { address, fingerprint } from "./zero-model.ts";

const vendor = {
	requestType: "vendor",
	recipient: "device",
	request: 0xa2,
	index: 0,
} as const;
// C2 records only, excluding the repaired 8-byte header and trailing padding.
const program =
	"9beb2bfa9cff724f9718347ef045af2e22b71c3b35ab5a1ec0dba5873d248e6f";
const header = new Uint8Array([0xc2, 0xb5, 4, 0xde, 0x6c, 0, 0, 0]);
async function read(device: USBDevice, value: number, size: number) {
	const { status, data } = await transfer(
		device.controlTransferIn({ ...vendor, value }, size),
	);
	if (status !== "ok" || data?.byteLength !== size)
		throw Error(`EEPROM read failed at 0x${value.toString(16)}.`);
	return new Uint8Array(data.buffer, data.byteOffset, size);
}
async function snapshot(device: USBDevice, signal: AbortSignal) {
	const image = new Uint8Array(imageSize);
	for (let at = 0; at < image.length; at += 64) {
		signal.throwIfAborted();
		image.set(await read(device, at, 64), at);
	}
	return image;
}
export async function inspectImage(device: USBDevice, signal: AbortSignal) {
	const image = await snapshot(device, signal);
	if (
		!sameBytes(header, image.subarray(0, 8)) ||
		(await digest(image.subarray(8, 4950))) !== program
	)
		throw Error("Unsupported boot header or FX2 program. No write allowed.");
	if (!sameBytes(image, await snapshot(device, signal)))
		throw Error("EEPROM reads disagree.");
	return image;
}
export type Operation =
	{ kind: "save"; offset: DataView; key: string } | { kind: "restore" };
export type Review = {
	kind: Operation["kind"];
	cells: number[];
	from: string;
	to: string;
	backup: string;
	phrase: string;
};
// Page context owns the claimed USB lease. A user must first review this
// exact transaction, then confirm it during a separate, freshly checked lease.
export async function offsetTransaction(
	device: USBDevice,
	tables: StoredTables,
	signal: AbortSignal,
	operation: Operation,
	backup: Uint8Array,
	storage: Pick<Storage, "getItem" | "setItem">,
	approval?: {
		review: Review;
		phrase: string;
		progress: (text: string) => void;
	},
): Promise<Review> {
	// Second line of defence: hosted pages never mount the review controls.
	if (!scopeWrites)
		throw Error(
			"Saving to the scope is not available on the hosted page. Use a local build.",
		);
	const { info, gain, offset } = tables;
	const key = await fingerprint(info, offset, gain);
	if (operation.kind === "save" && operation.key !== key)
		throw Error("The preview belongs to different calibration data.");
	const journal = `hantek.offset.v1.${await fingerprint(info, gain)}`;
	await checkFpga(device);
	return transaction(device, async () => {
		const image = await inspectImage(device, signal);
		for (const [at, table] of [
			[0x1580, info],
			[offsetStart, offset],
			[0x1b00, gain],
		] as const) {
			if (
				!sameBytes(
					image.subarray(at, at + table.byteLength),
					new Uint8Array(table.buffer, table.byteOffset, table.byteLength),
				)
			)
				throw Error("USB session changed. Read the device again.");
		}
		const saved = storage.getItem(journal);
		const previous: Receipt | undefined = saved ? JSON.parse(saved) : undefined;
		const from = await digest(image);
		let plan: Awaited<ReturnType<typeof prepareSave>>;
		if (operation.kind === "restore") {
			if (!previous) throw Error("No matching save receipt in this browser.");
			plan = await prepareRestore(image, backup, previous);
		} else {
			if (previous && from !== previous.before && from !== previous.after)
				throw Error(
					"Unresolved prior write. Inspect and restore before another save.",
				);
			plan = await prepareSave(image, operation.offset, backup);
		}
		const { changes, target, receipt } = plan;
		const to = await digest(target);
		const review = {
			kind: operation.kind,
			cells: changes,
			from,
			to,
			backup: receipt.backup,
			phrase: `${operation.kind.toUpperCase()} ${to.slice(0, 12)}`,
		};
		signal.throwIfAborted();
		if (!approval) return review;
		if (
			approval.phrase !== review.phrase ||
			approval.review.from !== from ||
			approval.review.to !== to ||
			approval.review.kind !== operation.kind
		)
			throw Error("Review or confirmation does not match the live change.");
		if (operation.kind === "save") {
			const encoded = JSON.stringify(receipt);
			storage.setItem(journal, encoded);
			if (storage.getItem(journal) !== encoded)
				throw Error("Cannot verify recovery receipt.");
		}
		try {
			for (const [index, cell] of changes.entries()) {
				signal.throwIfAborted();
				const at = offsetStart + address(cell).at;
				const bytes = target.subarray(at, at + 4);
				approval.progress(
					`Writing pair ${index + 1}/${changes.length} · Keep USB power connected.`,
				);
				const reply = await transfer(
					device.controlTransferOut({ ...vendor, value: at }, bytes),
				);
				if (
					reply.status !== "ok" ||
					reply.bytesWritten !== 4 ||
					!sameBytes(bytes, await read(device, at, 4))
				)
					throw Error(`Unverified pair at 0x${at.toString(16)}.`);
			}
			approval.progress("Verifying all 8,192 bytes twice…");
			if (!sameBytes(target, await inspectImage(device, signal)))
				throw Error("EEPROM differs from the intended image.");
		} catch (cause) {
			throw Error(
				`EEPROM may be partially updated. Keep power connected. Do not retry. Inspect the previous backup under Restore. ${cause instanceof Error ? cause.message : String(cause)}`,
				{ cause },
			);
		}
		return review;
	});
}
