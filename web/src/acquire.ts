import { transfer } from "./probe.ts";
import profile from "./profile.json" with { type: "json" };

// hantek6xx4-lib 0.2.0, protocol::Calibration / cmd_amp_calibration.
// This fixed timebase uses ADC mode 4 even with only two inputs enabled.
export function calibration(offset: DataView, gain: DataView) {
	const positions: number[][] = [];
	const amp = new DataView(new ArrayBuffer(26));
	amp.setUint8(0, 0x1e);
	for (let ch = 0; ch < 4; ch++) {
		const index = 2 * (4 + 12 * (12 * ch + 8));
		let lo = offset.getUint16(index, true),
			hi = offset.getUint16(index + 2, true);
		if (ch >= 2) {
			const center = (lo + hi + 1) >> 1;
			const delta = Math.floor((hi - center) * 0.2 + 0.5);
			lo = center - delta;
			hi = center + delta;
		}
		const word = Math.trunc(((hi - lo) * 128) / 255 + lo);
		positions.push([[0, 1, 2, 4][ch], 0, word & 255, word >>> 8]);
		const trim = gain.getUint16(2 * ((ch * 12 + 7) * 6 + 2), true);
		amp.setUint16(2 + ch * 2, trim, true);
		const correction = Math.trunc(128 * (1024 - trim) + 0.5);
		amp.setUint32(
			10 + ch * 4,
			correction < 0 ? correction + 0x2000000 : correction,
			true,
		);
	}
	return { positions, amp: Array.from(new Uint8Array(amp.buffer)) };
}

const vendor = {
	requestType: "vendor",
	recipient: "device",
	value: 0,
	index: 0,
} as const;
const preamble = new Uint8Array(profile.preamble);
async function send(device: USBDevice, bytes: number[]) {
	const pre = await transfer(
		device.controlTransferOut({ ...vendor, request: 0xb3 }, preamble),
	);
	if (pre.status !== "ok" || pre.bytesWritten !== 10)
		throw new Error("USB preamble failed.");
	const ready = await transfer(
		device.controlTransferIn({ ...vendor, request: 0xb2 }, 10),
	);
	if (
		ready.status !== "ok" ||
		!ready.data?.byteLength ||
		!ready.data.getUint8(0)
	)
		throw new Error("High-speed transfer unavailable.");
	const result = await transfer(device.transferOut(2, new Uint8Array(bytes)));
	if (result.status !== "ok" || result.bytesWritten !== bytes.length)
		throw new Error("Incomplete scope command.");
}
async function query(device: USBDevice, bytes: number[], minimum: number) {
	await send(device, bytes);
	const { status, data } = await transfer(device.transferIn(6, 512));
	if (status !== "ok" || !data || data.byteLength < minimum)
		throw new Error(`Invalid reply to command ${bytes[0]}.`);
	return data;
}
async function delay(ms: number) {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	await promise;
}

async function frame(device: USBDevice, signal: AbortSignal) {
	await send(device, profile.start);
	const deadline = performance.now() + 2000;
	for (;;) {
		if (signal.aborted) return;
		const state = (await query(device, profile.state, 2)).getUint16(0, true);
		if (state & 2) {
			if (!(state & 1))
				throw new Error("Hardware did not mark this frame triggered.");
			break;
		}
		if (performance.now() >= deadline) {
			await send(device, profile.stop);
			throw new Error("No rising edge within 2 s. Check CH4 and the ×1 probe.");
		}
		await delay(20);
	}
	const end = (await query(device, profile.status, 4)).getUint16(2, true);
	const start = (end - profile.bytes) & 0xfff8;
	await send(device, [14, 0, start & 255, start >>> 8]);
	await send(device, profile.readback);
	const { status, data } = await transfer(device.transferIn(6, profile.bytes));
	if (status !== "ok" || data?.byteLength !== profile.bytes)
		throw new Error(
			`Incomplete frame: ${data?.byteLength ?? 0}/${profile.bytes} bytes.`,
		);
	return data;
}

export async function acquire(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	signal: AbortSignal,
	onFrame: (samples: DataView, elapsed: number) => void,
	report: (message: string) => void,
) {
	if (signal.aborted) return;
	report("Checking FPGA revision…");
	const version = await query(device, profile.reset, 2);
	if (version.getUint16(0, true) !== 0xe005)
		throw new Error("Expected FPGA E005. Configuration stopped.");
	report("Configuring ADC, clock and input ranges…");
	const { positions, amp } = calibration(offset, gain);
	for (const { bytes, delay: ms } of profile.steps) {
		if (signal.aborted) return;
		await send(device, bytes);
		if (ms) await delay(ms);
	}
	for (const pos of positions) {
		if (signal.aborted) return;
		await send(device, pos);
		await delay(10);
	}
	for (const cmd of [profile.level, profile.edge, amp]) {
		if (signal.aborted) return;
		await send(device, cmd);
	}
	report("Armed · Waiting for CH4 rising edge…");
	while (!signal.aborted) {
		const start = performance.now();
		const samples = await frame(device, signal);
		if (samples) onFrame(samples, performance.now() - start);
	}
	await send(device, profile.stop);
}
