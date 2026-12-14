import { acquire, send } from "./acquire.ts";
import { transfer } from "./probe.ts";
import { decode, defaults, type Settings } from "./settings.ts";

const off = [0x30, 0, 1, 0];
const burstMode = [0x34, 0, 5, 0];
const points = 4096;
const idleLimit = 0.15;
const idleSettings = { ...defaults, auto: true };

type CapturedFrame = { raw: DataView; triggered: boolean };

async function parameters(device: USBDevice) {
	const { status, data } = await transfer(
		device.controlTransferIn(
			{
				requestType: "vendor",
				recipient: "device",
				request: 0xa2,
				value: 0x15e0,
				index: 0,
			},
			4,
		),
	);
	if (status !== "ok" || data?.byteLength !== 4)
		throw new Error("Missing DDS trim.");
	const trim = data.getUint16(2, true);
	if (trim < 820 || trim > 1228) throw new Error("DDS trim is out of range.");

	// V1.00 DDS ddsSetFAOC parameters from the native loopback program.
	const bytes = new Uint8Array(28);
	const view = new DataView(bytes.buffer);
	bytes[0] = 0x35;
	const increment = ((1000n << 48n) * 2048n) / 409400000000n;
	view.setBigUint64(2, increment, true); // The next field replaces the top 16 bits.
	view.setUint32(8, 1 << 22, true);
	view.setUint16(12, (500 * 2048 * trim) / (3500 * 1024), true);
	bytes[14] = 63; // 64 hardware-timed cycles, independent of host timing.
	view.setUint32(16, 1 << 21, true);
	view.setUint16(20, 1023, true);
	bytes[26] = 1;
	return bytes;
}

function delay(ms: number) {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

function loopbackAmplitude(
	raw: DataView,
	settings: Settings,
	triggered: boolean,
) {
	const [loopback] = decode(raw, settings, triggered);
	if (!loopback?.length) throw new Error("Missing CH3 loopback samples.");
	let low = Infinity;
	let high = -Infinity;
	for (const sample of loopback) {
		if (sample < low) low = sample;
		if (sample > high) high = sample;
	}
	const amplitude = high - low;
	if (!Number.isFinite(amplitude))
		throw new Error("Invalid CH3 loopback samples.");
	return amplitude;
}

export async function burst(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	signal: AbortSignal,
	report: (text: string) => void,
): Promise<DataView> {
	async function disable() {
		try {
			await send(device, off);
		} catch (cause) {
			const message =
				"DDS shutdown failed; output state unknown. Disconnect the scope's USB power.";
			report(message);
			throw new Error(message, { cause });
		}
	}

	async function capture(settings: Settings, beforeArm?: () => Promise<void>) {
		signal.throwIfAborted();
		const first = new AbortController();
		let frame: CapturedFrame | undefined;
		await acquire(
			device,
			offset,
			gain,
			AbortSignal.any([signal, first.signal]),
			(raw, _, triggered) => {
				frame = { raw, triggered };
				first.abort();
			},
			report,
			settings,
			beforeArm,
		);
		signal.throwIfAborted();
		if (!frame) throw new Error("Scope returned no frame.");
		return frame;
	}

	async function verifyIdle(
		when: "Before" | "After",
		beforeArm?: () => Promise<void>,
	) {
		const { raw, triggered } = await capture(idleSettings, beforeArm);
		const amplitude = loopbackAmplitude(raw, idleSettings, triggered);
		if (amplitude > idleLimit)
			throw new Error(
				`${when}: CH3 is not idle (${amplitude.toFixed(3)} Vpp).`,
			);
		report(`${when}: CH3 idle (${amplitude.toFixed(3)} Vpp).`);
	}

	// The probe has verified V1.00/calibration; acquire checks E005 before the hook.
	await verifyIdle("Before", disable);
	signal.throwIfAborted();
	const params = await parameters(device);
	let touched = false;
	async function write(bytes: number[] | Uint8Array<ArrayBuffer>) {
		signal.throwIfAborted();
		await send(device, bytes);
	}

	let active: CapturedFrame;
	try {
		active = await capture(defaults, async () => {
			signal.throwIfAborted();
			touched = true;
			await write(burstMode);
			await write(params);
			await write([0x33, 0, 0xff, 0x0f]);
			const packet = new Uint8Array(502);
			const waveform = new DataView(packet.buffer);
			packet[0] = 0x32;
			for (let start = 0; start < points; start += 250) {
				const count = Math.min(points - start, 250);
				packet[1] = count;
				for (let i = 0; i < count; i++) {
					const phase = (2 * Math.PI * (start + i)) / points;
					const code = Math.trunc(2048 - 2047 * Math.sin(phase)) - 2048;
					waveform.setInt16(2 + 2 * i, code, true);
				}
				await write(packet.subarray(0, 2 + 2 * count));
			}
			report("Launching 64 cycles at 1 kHz; waiting for CH4 rising edge…");
			await write([0x30, 0, 0, 0]);
			await write([0x34, 0, 0x45, 0]);
			await write(burstMode);
			await delay(5);
		});
	} finally {
		if (touched) {
			await disable();
			if (!signal.aborted) {
				await delay(80);
				await verifyIdle("After");
			}
		}
	}
	signal.throwIfAborted();
	if (!active.triggered)
		throw new Error("Burst capture did not trigger on CH4.");
	const amplitude = loopbackAmplitude(active.raw, defaults, active.triggered);
	if (amplitude < 0.2)
		throw new Error(
			`CH3 did not capture the burst (${amplitude.toFixed(3)} Vpp).`,
		);
	report(`Burst: CH3 ${amplitude.toFixed(3)} Vpp; CH4 triggered; output off.`);
	return active.raw;
}
