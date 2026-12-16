import { transaction, transfer, verifyOnce } from "./probe.ts";
import profile from "./profile.json" with { type: "json" };
import {
	type CaptureLayout,
	captureLayout,
	intervalUs,
	ranges,
	type Settings,
	sampleDepths,
	timing,
	triggerCode,
	validate,
} from "./settings.ts";
import { comparatorBand, describeMode, triggerPackets } from "./trigger.ts";

const positionDacs = [0, 1, 2, 4] as const;

export function positionCommand(ch: number, word: number) {
	const dac = positionDacs[ch];
	if (dac === undefined || !Number.isInteger(word) || word < 0 || word > 65535)
		throw Error("Invalid position DAC command.");
	return [dac, 0, word & 255, word >>> 8];
}

// Calibration slots follow ADC mode, not the number of enabled inputs.
function calibration(
	offset: DataView,
	gain: DataView,
	indices: number[],
	channels: Settings["channels"],
	enabled: number[],
	slot: number,
) {
	const positions: number[][] = [];
	const amp = new DataView(new ArrayBuffer(26));
	amp.setUint8(0, 0x1e);
	for (let ch = 0; ch < 4; ch++) {
		const range = indices[ch];
		const row = range <= 5 ? 5 : range <= 8 ? 8 : 11;
		const index = 2 * (2 * slot + 12 * (12 * ch + row));
		let lo = offset.getUint16(index, true),
			hi = offset.getUint16(index + 2, true);
		if (range !== row) {
			const center = (lo + hi + 1) >> 1;
			const scale = [0.02, 0.05, 0.1][range] ?? 0.2;
			const delta = Math.floor((hi - center) * scale + 0.5);
			lo = center - delta;
			hi = center + delta;
		}
		const position = channels[ch].position ?? 128;
		const word = Math.trunc(((hi - lo) * position) / 255 + lo);
		positions.push(positionCommand(ch, word));
	}
	// The driver shares the first enabled trim across all interleaved lanes.
	// Dual mode still uses each input's position for its own pair of lanes.
	for (let ch = 0; ch < 4; ch++) {
		const owner = slot === 2 ? ch : enabled[0];
		const range = indices[owner];
		const gainRow = range <= 5 ? 5 : range <= 8 ? 7 : 9;
		const stored = gain.getUint16(
			2 * ((owner * 12 + gainRow) * 6 + slot),
			true,
		);
		// Scope.exe 2.2.7 uses unity for out-of-tolerance stored words.
		const trim = Math.abs(stored - 1024) <= 180 ? stored : 1024;
		amp.setUint16(2 + ch * 2, trim, true);
		const input = slot === 1 && ch >= 2 ? (enabled[1] ?? owner) : owner;
		const position = channels[input].position ?? 128;
		const scaled = Math.trunc((position - 128) * 0.78125 + 128.5);
		const correction = Math.trunc(scaled * (1024 - trim) + 0.5);
		amp.setUint32(
			10 + ch * 4,
			correction < 0 ? correction + 0x2000000 : correction,
			true,
		);
	}
	return { positions, amp: new Uint8Array(amp.buffer) };
}

function edgeCommands(
	routes: readonly (readonly number[])[],
	settings: Settings,
) {
	const mid = triggerCode(settings);
	const [lo, hi] = comparatorBand(mid);
	const threshold = new Uint8Array(26);
	threshold[0] = 7;
	for (let i = 2; i < 18; i += 4) threshold.set([hi, hi, lo, lo], i);
	threshold.fill(mid, 18);
	return [
		routes[settings.source],
		threshold,
		...triggerPackets(settings.mode, settings.falling, mid),
	] as const;
}

function configure(settings: Settings, offset: DataView, gain: DataView) {
	const { channels, timeUs, samples } = settings;
	const time = timing(timeUs);
	const { converter } = time;
	const horizontal =
		time.horizontal[sampleDepths.indexOf(samples)][
			profile.positions.indexOf(settings.pretrigger ?? 50)
		];
	const indices = channels.map(({ volts }) => ranges.indexOf(volts));
	const mask = channels.reduce(
		(bits, { enabled }, ch) => (enabled ? bits | (1 << ch) : bits),
		0,
	);
	const enabled = channels.flatMap((c, ch) => (c.enabled ? [ch] : []));
	const adc = converter.adc[mask - 1].map((command) => ({
		bytes: command,
		delay: 3,
	}));
	const gainCommand = adc[adc.length - 1].bytes.slice();
	const [a, b = a] = enabled;
	const gainWord =
		converter.slot !== 2
			? profile.pairGain[indices[a]][indices[b]]
			: indices.reduce(
					(word, index, ch) => word | (profile.ranges[index].gain << (4 * ch)),
					0,
				);
	gainCommand[3] = gainWord & 255;
	gainCommand[4] = gainWord >>> 8;
	adc[adc.length - 1].bytes = gainCommand;
	const relays = channels.map(
		({ ac, bandwidth }, ch) =>
			profile.ranges[indices[ch]][ac ? "ac" : "dc"] | (bandwidth ? 128 : 0),
	);
	const { positions, amp } = calibration(
		offset,
		gain,
		indices,
		channels,
		enabled,
		converter.slot,
	);
	const routes = profile.routes[time.route][mask - 1];
	const primaryEdge = edgeCommands(routes, settings);
	const [route, threshold, ...mode] = primaryEdge;
	return {
		layout: captureLayout(settings),
		routes,
		primaryEdge,
		steps: [
			...profile.init,
			{ bytes: converter.gain, delay: 0 },
			...adc,
			{ bytes: time.clock, delay: 0 },
			{ bytes: horizontal, delay: 0 },
			{ bytes: [8, 0, ...relays, 1, 0], delay: 4 },
			{
				bytes: [8, 0, ...relays.map((relay) => relay & 0x86), 1, 0],
				delay: 50,
				releaseRelays: true,
			},
			...adc,
			{ bytes: route, delay: 0 },
			...positions.map((bytes) => ({ bytes, delay: 10 })),
			{ bytes: threshold, delay: 0 },
			...mode.map((bytes) => ({ bytes, delay: 0 })),
			{ bytes: amp, delay: 0 },
		],
	};
}

const vendor = {
	requestType: "vendor",
	recipient: "device",
	value: 0,
	index: 0,
} as const;
const preamble = new Uint8Array(profile.preamble);
type Command = readonly number[] | Uint8Array<ArrayBuffer>;

export function send(device: USBDevice, bytes: Command, signal?: AbortSignal) {
	return transaction(device, () => {
		signal?.throwIfAborted();
		return writeCommand(device, bytes);
	});
}
async function writeCommand(device: USBDevice, bytes: Command): Promise<void> {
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
	const result = await transfer(
		device.transferOut(
			2,
			bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
		),
	);
	if (result.status !== "ok" || result.bytesWritten !== bytes.length)
		throw new Error("Incomplete scope command.");
}
export async function query(
	device: USBDevice,
	bytes: Command,
	minimum: number,
): Promise<DataView> {
	return transaction(device, async () => {
		await writeCommand(device, bytes);
		const { status, data } = await transfer(device.transferIn(6, 512));
		if (status !== "ok" || !data || data.byteLength < minimum)
			throw new Error(`Invalid reply to command ${bytes[0]}.`);
		return data;
	});
}
export function checkFpga(device: USBDevice) {
	return verifyOnce(device, async () => {
		const version = await query(device, profile.reset, 2);
		if (version.getUint16(0, true) !== profile.fpga)
			throw new Error("Expected FPGA E005. Configuration stopped.");
	});
}
function delay(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

type Progress = (message: string, waiting?: Settings) => void;

async function frame(
	device: USBDevice,
	signal: AbortSignal,
	{ bytes, readback }: CaptureLayout,
	settings: Settings,
	deadline: number,
	report: Progress,
	edge?: string,
) {
	const { auto } = settings;
	// Don't mistake slow timebases for missing triggers. Notify once per
	// sustained wait, including a stalled re-arm after a stream of live frames.
	let remindAt =
		deadline === Infinity
			? performance.now() +
				1000 +
				(settings.samples * intervalUs(settings)) / 1000
			: Infinity;
	let triggered: boolean;
	for (;;) {
		if (signal.aborted) return;
		const state = (await query(device, profile.state, 2)).getUint16(0, true);
		if (signal.aborted) return;
		if (state & 2) {
			triggered = !!(state & 1);
			if (!triggered && !auto)
				throw new Error("Hardware did not mark this Normal frame triggered.");
			break;
		}
		const now = performance.now();
		if (now >= remindAt) {
			report("Armed · Waiting for a trigger…", settings);
			remindAt = Infinity;
		}
		if (now >= deadline) {
			throw new Error(
				(auto
					? "Auto capture timed out."
					: "Trigger timed out. Check the source, slope and level.") +
					(edge ? ` Alternating acquisitions · ${edge}.` : ""),
			);
		}
		await delay(20);
	}
	const end = (await query(device, profile.status, 4)).getUint16(2, true);
	if (signal.aborted) return;
	// At full RAM depth the final 8-byte word is still part of the tail.
	// Start at the following word, including when Auto wrapped without an edge.
	const start =
		bytes === 65536
			? (end + 8) & 0xfff8
			: triggered
				? (end - bytes) & 0xfff8
				: 0;
	const data = await readRam(device, signal, start, bytes, readback);
	if (data) return { data, triggered };
}

async function readRam(
	device: USBDevice,
	signal: AbortSignal,
	start: number,
	bytes: number,
	readback: readonly number[],
) {
	return transaction(device, async () => {
		await writeCommand(device, [14, 0, start & 255, start >>> 8]);
		if (signal.aborted) return;
		await writeCommand(device, readback);
		// A posted RAM readback must be drained before disarming, even on Stop.
		const { status, data } = await transfer(device.transferIn(6, bytes));
		if (status !== "ok" || data?.byteLength !== bytes)
			throw new Error(
				`Incomplete frame: ${data?.byteLength ?? 0}/${bytes} bytes.`,
			);
		return data;
	});
}

type OnFrame = (
	samples: DataView,
	elapsedMs: number,
	triggered: boolean,
	applied?: Settings,
) => void | Promise<void>;

async function roll(
	device: USBDevice,
	signal: AbortSignal,
	{ bytes, stride, readback }: CaptureLayout,
	onFrame: OnFrame,
) {
	const pointer = async () =>
		(await query(device, profile.status, 4)).getUint16(2, true) & 0xfff8;
	await send(device, [3, 0, 3, 0]);
	let sampled = performance.now();
	let start = await pointer();
	let skip = 16 * stride;
	let unread = 0;
	let last = sampled;
	// Reserve 5% of RAM for clock uncertainty. The pointer alone cannot distinguish
	// an empty buffer from an entire missed lap. Include USB and storage latency.
	const checkWindow = () => {
		if (unread + (performance.now() - sampled) * 25 * stride >= 65536 * 0.95)
			throw new Error(
				"Roll stopped: possible RAM overrun. Keep the tab active and retry.",
			);
	};
	while (!signal.aborted) {
		if (unread < skip + bytes) await delay(25);
		if (signal.aborted) return;
		const before = performance.now();
		const end = await pointer();
		checkWindow();
		sampled = before;
		unread = (end - start) & 0xffff;
		checkWindow();
		if (unread < skip + bytes) {
			if (sampled - last > 500)
				throw new Error("Roll stopped: no complete block in 500 ms.");
			continue;
		}
		start = (start + skip) & 0xffff;
		unread -= skip;
		skip = 0;
		const data = await readRam(device, signal, start, bytes, readback);
		if (!data || signal.aborted) return;
		checkWindow();
		start = (start + bytes) & 0xffff;
		unread -= bytes;
		const now = performance.now();
		await onFrame(data, now - last, false);
		last = now;
	}
}

/**
 * Stream frames until aborted, awaiting each callback before rearming.
 * `beforeArm` runs once after configuration and before the first arm.
 * Alternating frames include the settings applied for that record, not the next edge.
 */
export async function acquire(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	signal: AbortSignal,
	onFrame: OnFrame,
	report: Progress,
	settings: Settings,
	beforeArm?: () => Promise<void>,
): Promise<void> {
	if (signal.aborted) return;
	if (settings.legacyScale)
		throw Error("Legacy voltage conversion is replay-only.");
	validate(settings);
	const { auto } = settings;
	const timeoutMs =
		2000 + Math.ceil((settings.samples * intervalUs(settings)) / 1000);
	report("Checking FPGA revision…");
	await checkFpga(device);
	if (signal.aborted) return;
	report("Configuring ADC, clock and input ranges…");
	const { layout, routes, primaryEdge, steps } = configure(
		settings,
		offset,
		gain,
	);
	let primary: Settings | undefined;
	let secondary: Settings | undefined;
	if (settings.alternate) {
		const { alternate, ...rest } = settings;
		primary = rest;
		secondary = { ...rest, ...alternate };
	}
	const secondaryEdge = secondary && edgeCommands(routes, secondary);
	let applied = primary;
	for (const step of steps) {
		// Once the relays are pulsed, always clear their drive bits.
		if (signal.aborted && !("releaseRelays" in step)) return;
		await send(device, step.bytes);
		if (step.delay) await delay(step.delay);
	}
	if (signal.aborted) return;
	if (beforeArm) await beforeArm();
	if (signal.aborted) return;
	let first = true;
	let armed = false;
	try {
		if (settings.roll) {
			report("Armed · Roll · Waiting for first block…");
			armed = true;
			await roll(device, signal, layout, onFrame);
		} else
			while (!signal.aborted) {
				const start = performance.now();
				await transaction(device, async () => {
					if (!first && secondaryEdge) {
						// End the old capture before changing its edge. No clock,
						// relay or reset commands are needed for the next arm.
						await writeCommand(device, profile.stop);
						armed = false;
						applied = applied === secondary ? primary : secondary;
						const edge = applied === secondary ? secondaryEdge : primaryEdge;
						for (const bytes of edge) {
							if (signal.aborted) return;
							await writeCommand(device, bytes);
						}
					}
					if (signal.aborted) return;
					armed = true; // An incomplete arm write may still have reached the scope.
					await writeCommand(device, auto ? profile.auto : profile.normal);
				});
				if (signal.aborted) break;
				const deadline =
					auto || beforeArm ? performance.now() + timeoutMs : Infinity;
				let edge: string | undefined;
				if (first || applied) {
					const { source, falling, level } = applied ?? settings;
					edge = `CH${source + 1} ${describeMode(settings.mode, falling)}${settings.mode ? "" : " edge"} at ${level} V`;
					report(
						`Armed · ${auto ? "Auto" : "Normal"} sweep · ${applied ? "Alternating acquisitions · " : ""}${edge}…`,
					);
				}
				first = false;
				const capture = await frame(
					device,
					signal,
					layout,
					applied ?? settings,
					deadline,
					report,
					applied ? edge : undefined,
				);
				if (capture && !signal.aborted)
					await onFrame(
						capture.data,
						performance.now() - start,
						capture.triggered,
						applied,
					);
			}
	} catch (error) {
		// If USB also fails during cleanup, retain the original capture failure.
		if (armed) await send(device, profile.stop).catch(() => {});
		throw error;
	}
	if (armed) await send(device, profile.stop);
}
