import { acquire, checkFpga, send } from "./acquire.ts";
import { transaction, transfer } from "./probe.ts";
import { decode, defaults, type Settings } from "./settings.ts";

const off = [0x30, 0, 1, 0];
const burstMode = [0x34, 0, 5, 0];
// SDK DDS sample: ddsSetCmd(0) for infinite output; E005 adds mode bit 0.
const continuousMode = [0x34, 0, 1, 0];
const points = 4096;
const idleLimit = 0.15;

type CapturedFrame = { raw: DataView; triggered: boolean };

export const shapes = ["Sine", "Square", "Triangle", "Ramp"] as const;
export type Generator = {
	loopback: number | null;
	shape: (typeof shapes)[number];
	hz: number;
	vpp: number;
	offset: number;
	cycles: number;
	duty?: number;
};

const defaultDuty = 50;

export const preset: Generator = {
	loopback: null,
	shape: "Sine",
	hz: 1000,
	vpp: 1,
	offset: 0,
	cycles: 64,
	duty: defaultDuty,
};

export function durationMs(g: Generator, continuous = false) {
	if (g.loopback !== null) {
		if (continuous) throw new Error("Loopback is only available for bursts.");
		if (!Number.isInteger(g.loopback) || g.loopback < 1 || g.loopback > 4)
			throw new Error(
				"Choose output only or a loopback input from CH1 to CH4.",
			);
	}
	if (!shapes.includes(g.shape))
		throw new Error("Choose a supported waveform.");
	const { duty = defaultDuty } = g;
	if (
		g.shape === "Square" &&
		(!Number.isInteger(duty) || duty < 1 || duty > 99)
	)
		throw new Error("Duty must be 1–99 whole percent.");
	if (!Number.isInteger(g.hz) || g.hz < 500 || g.hz > 4000)
		throw new Error("Frequency must be 500–4,000 whole Hz.");
	if (!Number.isFinite(g.vpp) || g.vpp < 0.3 || g.vpp > 1)
		throw new Error("Amplitude must be 0.3–1 Vpp.");
	if (!Number.isFinite(g.offset) || Math.abs(g.offset) + g.vpp / 2 > 0.5)
		throw new Error(
			"Keep both peaks within ±0.5 V. Reduce amplitude or offset.",
		);
	if (continuous) return 0;
	const min = Math.ceil((g.hz * 48) / 1000),
		max = Math.min(250, Math.floor(g.hz / 4));
	if (!Number.isInteger(g.cycles) || g.cycles < min || g.cycles > max)
		throw new Error(`Use ${min}–${max} whole cycles at ${g.hz} Hz.`);
	return (1000 * g.cycles) / g.hz;
}

export function voltage(g: Generator, phase: number) {
	let y: number;
	switch (g.shape) {
		case "Sine":
			y = Math.sin(2 * Math.PI * phase);
			break;
		case "Square": {
			const highPoints = Math.round(((g.duty ?? defaultDuty) * points) / 100);
			y = phase * points < highPoints ? 1 : -1;
			break;
		}
		case "Triangle":
			y = 1 - 4 * Math.abs(phase - 0.5);
			break;
		case "Ramp":
			y = 2 * phase - 1;
			break;
	}
	return g.offset + (g.vpp * y) / 2;
}

async function parameters(device: USBDevice, g: Generator) {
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
	const increment = ((BigInt(g.hz) << 48n) * 2048n) / 409400000000n;
	view.setBigUint64(2, increment, true); // The next field replaces the top 16 bits.
	view.setUint32(8, 1 << 22, true);
	view.setUint16(12, (500 * 2048 * trim) / (3500 * 1024), true);
	bytes[14] = g.cycles - 1;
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
	if (!loopback?.length) throw new Error("Missing loopback samples.");
	let low = Infinity;
	let high = -Infinity;
	for (const sample of loopback) {
		if (sample < low) low = sample;
		if (sample > high) high = sample;
	}
	const amplitude = high - low;
	if (!Number.isFinite(amplitude)) throw new Error("Invalid loopback samples.");
	return amplitude;
}

export async function burst(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	signal: AbortSignal,
	report: (text: string) => void,
	g: Generator,
	outputState: (state: "Active" | "Off" | "Unknown") => void,
	continuous = false,
): Promise<{ raw: DataView; settings: Settings } | undefined> {
	const duration = durationMs(g, continuous);
	const input = g.loopback;
	const settings: Settings | undefined =
		input === null
			? undefined
			: {
					...defaults,
					channels: defaults.channels.map((channel, i) => ({
						...channel,
						enabled: i === input - 1,
						volts: 0.2,
					})),
					source: input - 1,
					level: g.offset,
				};
	signal.throwIfAborted();
	async function disable() {
		try {
			await send(device, off);
			outputState("Off");
		} catch (cause) {
			outputState("Unknown");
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
		config: Settings,
		when: "Before" | "After",
		beforeArm?: () => Promise<void>,
	) {
		const idleSettings = { ...config, auto: true };
		const { raw, triggered } = await capture(idleSettings, beforeArm);
		const amplitude = loopbackAmplitude(raw, idleSettings, triggered);
		if (amplitude > idleLimit)
			throw new Error(
				`${when}: CH${input} is not idle (${amplitude.toFixed(3)} Vpp).`,
			);
		report(`${when}: CH${input} idle (${amplitude.toFixed(3)} Vpp).`);
	}

	// Standalone output checks the same FPGA without configuring any inputs.
	if (settings) await verifyIdle(settings, "Before", disable);
	else {
		await checkFpga(device);
		await disable();
	}
	signal.throwIfAborted();
	const params = await transaction(device, () => parameters(device, g));
	if (continuous) params[14] = 0;
	let touched = false;
	async function write(bytes: number[] | Uint8Array<ArrayBuffer>) {
		signal.throwIfAborted();
		await send(device, bytes, signal);
	}

	let active: CapturedFrame | undefined;
	let launched = 0;
	async function fire() {
		signal.throwIfAborted();
		touched = true;
		await write(continuous ? continuousMode : burstMode);
		await write(params);
		await write([0x33, 0, 0xff, 0x0f]);
		const packet = new Uint8Array(502);
		const waveform = new DataView(packet.buffer);
		packet[0] = 0x32;
		for (let start = 0; start < points; start += 250) {
			const count = Math.min(points - start, 250);
			packet[1] = count;
			for (let i = 0; i < count; i++) {
				// Keep the verified 1 Vpp gain and midpoint. Encode both level and
				// offset in the signed table; full scale is ±0.5 V nominal.
				const code =
					Math.trunc(2048 - 4094 * voltage(g, (start + i) / points)) - 2048;
				waveform.setInt16(2 + 2 * i, code, true);
			}
			await write(packet.subarray(0, 2 + 2 * count));
		}
		await write([0x30, 0, 0, 0]);
		if (!continuous) {
			await write([0x34, 0, 0x45, 0]);
			launched = performance.now();
			await write(burstMode);
		}
		outputState("Active");
		report(
			`Output · ${g.shape} · ${g.hz} Hz · ${continuous ? "Continuous" : `${g.cycles} cycles`}`,
		);
		if (g.loopback) await delay(5);
	}
	try {
		if (settings) active = await capture(settings, fire);
		else await fire();
		signal.throwIfAborted();
		if (continuous) {
			await new Promise<void>((resolve) =>
				signal.addEventListener("abort", () => resolve(), { once: true }),
			);
			return;
		}
		// Readback can finish before the hardware cycle counter. Don't truncate it.
		const remaining = duration - (performance.now() - launched);
		if (remaining > 0) {
			const wait = Promise.withResolvers<void>();
			const timer = setTimeout(wait.resolve, remaining);
			const cancel = () => wait.resolve();
			signal.addEventListener("abort", cancel, { once: true });
			await wait.promise;
			signal.removeEventListener("abort", cancel);
			clearTimeout(timer);
		}
	} finally {
		if (touched) {
			await disable();
			if (settings && !signal.aborted) {
				await delay(80);
				await verifyIdle(settings, "After");
			}
		}
	}
	signal.throwIfAborted();
	if (!active || !settings) return;
	if (!active.triggered)
		throw new Error(`Burst capture did not trigger on CH${input}.`);
	const amplitude = loopbackAmplitude(active.raw, settings, active.triggered);
	if (amplitude < Math.max(idleLimit, g.vpp * 0.5))
		throw new Error(
			`CH${input} did not capture the burst (${amplitude.toFixed(3)} Vpp).`,
		);
	report(`Burst: CH${input} ${amplitude.toFixed(3)} Vpp; output off.`);
	return { raw: active.raw, settings };
}
