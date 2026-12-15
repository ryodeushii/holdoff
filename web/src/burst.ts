import { acquire, checkFpga, send } from "./acquire.ts";
import { points, validTable, type WaveTable } from "./arb.ts";
import { transaction, transfer } from "./probe.ts";
import { decode, defaults, ranges, type Settings, times } from "./settings.ts";

const off = [0x30, 0, 1, 0];
const burstMode = [0x34, 0, 5, 0];
// SDK DDS sample: ddsSetCmd(0) for infinite output; E005 adds mode bit 0.
const continuousMode = [0x34, 0, 1, 0];
export const minHz = 1,
	maxHz = 25_000_000,
	minVpp = 0.1,
	maxPeak = 3.5,
	maxCycles = 65535;
const clockHz = 409400000000 / 2048;

export function cycleLimits(hz: number, loopback: boolean) {
	return {
		min: loopback ? Math.max(8, Math.ceil((hz * 48) / 1000)) : 1,
		max: Math.min(maxCycles, Math.floor(hz / 4)),
	};
}

type CapturedFrame = { raw: DataView; triggered: boolean };

export const shapes = [
	"Sine",
	"Square",
	"Triangle",
	"Ramp",
	"Falling ramp",
	"Staircase",
	"Arbitrary",
] as const;
export type Generator = {
	loopback: number | null;
	shape: (typeof shapes)[number];
	hz: number;
	vpp: number;
	offset: number;
	cycles: number;
	duty?: number;
	symmetry?: number;
	phase?: number;
	steps?: number;
	table?: WaveTable;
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
	const { symmetry = 50, phase = 0, steps = 8 } = g;
	if (!Number.isInteger(phase) || phase < 0 || phase > 359)
		throw new Error("Phase must be 0–359 whole degrees.");
	if (
		g.shape === "Triangle" &&
		(!Number.isInteger(symmetry) || symmetry < 1 || symmetry > 99)
	)
		throw new Error("Triangle rise must be 1–99 whole percent.");
	if (
		g.shape === "Staircase" &&
		(!Number.isInteger(steps) || steps < 2 || steps > 64)
	)
		throw new Error("Use 2–64 whole steps.");
	if (!Number.isInteger(g.hz) || g.hz < minHz || g.hz > maxHz)
		throw new Error("Frequency must be 1 Hz–25 MHz in whole Hz.");
	if (g.shape === "Arbitrary") {
		if (!validTable(g.table))
			throw new Error("Prepare a waveform table before starting output.");
		if (g.hz * points > clockHz)
			throw new Error(
				`Use at most ${Math.floor(clockHz / points).toLocaleString("en-US")} Hz for all 4,096 samples.`,
			);
	}
	const fraction =
		g.shape === "Square"
			? Math.min(duty, 100 - duty) / 100
			: g.shape === "Triangle"
				? Math.min(symmetry, 100 - symmetry) / 100
				: g.shape === "Staircase"
					? 1 / steps
					: 1;
	if (fraction * clockHz < g.hz)
		throw new Error(
			"This segment is shorter than one DAC sample. Lower the frequency or widen the segment.",
		);
	if (!Number.isFinite(g.vpp) || g.vpp < minVpp || g.vpp > 2 * maxPeak)
		throw new Error("Amplitude must be 0.1–7 Vpp.");
	if (!Number.isFinite(g.offset) || Math.abs(g.offset) + g.vpp / 2 > maxPeak)
		throw new Error(
			"Keep both peaks within ±3.5 V. Reduce amplitude or offset.",
		);
	if (continuous) return 0;
	const { min, max } = cycleLimits(g.hz, g.loopback !== null);
	if (min > max)
		throw new Error(
			"No valid burst cycle count. Use Continuous or change frequency.",
		);
	if (!Number.isInteger(g.cycles) || g.cycles < min || g.cycles > max)
		throw new Error(`Use ${min}–${max} whole cycles at ${g.hz} Hz.`);
	return (1000 * g.cycles) / g.hz;
}

export function voltage(g: Generator, phase: number) {
	phase += (g.phase ?? 0) / 360;
	phase -= Math.floor(phase);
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
		case "Triangle": {
			const rise = (g.symmetry ?? 50) / 100;
			y = 2 * (phase < rise ? phase / rise : (1 - phase) / (1 - rise)) - 1;
			break;
		}
		case "Falling ramp":
			y = 1 - 2 * phase;
			break;
		case "Staircase": {
			const levels = g.steps ?? 8;
			y = (2 * Math.floor(phase * levels)) / (levels - 1) - 1;
			break;
		}
		case "Arbitrary": {
			if (!g.table) throw new Error("Missing waveform table.");
			y = g.table.samples[Math.floor(phase * points) % points];
			break;
		}
		case "Ramp":
			y = 2 * phase - 1;
			break;
	}
	return g.offset + (g.vpp * y) / 2;
}

async function parameters(
	device: USBDevice,
	g: Generator,
	fullScaleMv: number,
	continuous: boolean,
) {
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
	view.setUint16(12, (fullScaleMv * 2048 * trim) / (3500 * 1024), true);
	view.setUint16(14, continuous ? 0 : g.cycles - 1, true);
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
	const peak = Math.abs(g.offset) + g.vpp / 2;
	// Keep the bench-tested 500 mV gain for small signals. Larger tables
	// use the smallest whole-mV gain that fits both peaks without clipping.
	const fullScaleMv = Math.max(500, Math.ceil(peak * 1000));
	const idleLimit = Math.min(0.15, g.vpp * 0.4);
	const settings: Settings | undefined =
		input === null
			? undefined
			: {
					...defaults,
					channels: defaults.channels.map((channel, i) => ({
						...channel,
						enabled: i === input - 1,
						volts: ranges.find((r) => 3 * r >= peak) ?? 2,
					})),
					timeUs: times.reduce((best, t) =>
						Math.abs(t - 200000 / g.hz) < Math.abs(best - 200000 / g.hz)
							? t
							: best,
					),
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
	const params = await transaction(device, () =>
		parameters(device, g, fullScaleMv, continuous),
	);
	const codesPerVolt = 2047000 / fullScaleMv;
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
				const code =
					Math.trunc(2048 - codesPerVolt * voltage(g, (start + i) / points)) -
					2048;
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
