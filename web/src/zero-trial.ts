import { acquire } from "./acquire.ts";
import { captureWindow, defaults, ranges, type Settings } from "./settings.ts";
import {
	address,
	blockFrames,
	candidate,
	cells,
	improved,
	type Observation,
	observe,
	observeBlocks,
	type Result,
	shiftedTable,
	stable,
} from "./zero-model.ts";

export type Sample = (
	table: DataView,
	settings: Settings,
	signal: AbortSignal,
) => Promise<Observation>;

// Only the two most sensitive ranges showed >1 code of frame variation.
export function sampler(device: USBDevice, gain: DataView): Sample {
	return async (table, s, signal) => {
		const local = new AbortController();
		const abort = () => local.abort();
		signal.throwIfAborted();
		signal.addEventListener("abort", abort, { once: true });
		const means: number[] = [];
		const averaged = s.channels[s.source].volts <= 0.005;
		const count = averaged ? 4 * blockFrames : 4;
		try {
			await acquire(
				device,
				table,
				gain,
				local.signal,
				async (raw, _elapsed, triggered) => {
					const { firstSample, endSample } = captureWindow(
						s.samples,
						1,
						triggered,
					);
					let sum = 0,
						squares = 0;
					for (let i = firstSample; i < endSample; i++) {
						const code = raw.getUint8(i) - 128;
						if (Math.abs(code) > 64)
							throw Error(
								"Large signal detected. Remove all cables from the inputs.",
							);
						sum += code;
						squares += code * code;
					}
					const mean = sum / (endSample - firstSample);
					if (squares / (endSample - firstSample) - mean * mean > 64)
						throw Error("Input is too noisy to establish zero.");
					means.push(mean);
					if (means.length === count) local.abort();
				},
				() => {},
				s,
			);
			signal.throwIfAborted();
			return averaged ? observeBlocks(means) : observe(means);
		} finally {
			signal.removeEventListener("abort", abort);
		}
	};
}

export async function zeroTrial(
	original: DataView,
	read: Sample,
	signal: AbortSignal,
	progress: (done: number, message: string) => void,
) {
	return scanGroups(original, read, signal, progress);
}

export async function centerPreview(
	original: DataView,
	read: Sample,
	signal: AbortSignal,
	message: (text: string) => void,
) {
	const active = AbortSignal.any([signal, AbortSignal.timeout(16 * 60_000)]);
	const passes: Result[][] = [];
	for (let n = 1; n <= 3; n++) {
		const progress = (done: number, text: string) =>
			message(`Pass ${n}/3 · ${done}/${cells} · ${text}`);
		passes.push(await scanGroups(original, read, active, progress, passes));
	}
	return passes;
}

export function selectedCenterOffsets(
	original: DataView,
	final: Result[],
	selected: ReadonlySet<number>,
) {
	const shifts = Array<number>(cells).fill(0);
	for (const cell of selected) {
		const row = final[cell];
		if (!row?.accepted || row.cell !== cell || !row.delta)
			throw Error("Unverified center correction.");
		shifts[cell] = row.delta;
	}
	return shiftedTable(original, shifts);
}

export function zeroSettings(ch: number, slot: number): Settings {
	return {
		...defaults,
		auto: true,
		samples: 4096,
		level: 0,
		source: ch,
		timeUs: [0.25, 0.5, 1][slot],
		channels: defaults.channels.map((c, i) => ({ ...c, enabled: ch === i })),
	};
}

async function scanGroups(
	original: DataView,
	read: Sample,
	signal: AbortSignal,
	progress: (done: number, message: string) => void,
	passes: Result[][] = [],
) {
	const changes = Array<number>(cells).fill(0);
	shiftedTable(original, changes);
	const results: Result[] = [];
	for (let cell = 0; cell < cells; cell++) {
		const { ch, slot, indices } = address(cell);
		const s = zeroSettings(ch, slot);
		const label = `CH${ch + 1} · ${[1000, 500, 250][slot]} MS/s`;
		const scan = async (table: DataView, stage: string) => {
			const readings: Observation[] = [];
			for (const index of indices) {
				signal.throwIfAborted();
				s.channels[ch].volts = ranges[index];
				const setting = `${label} · ${ranges[index]} V/div · ${stage}`;
				progress(cell, setting);
				try {
					readings.push(await read(table, s, signal));
				} catch (error) {
					if (signal.aborted || !(error instanceof Error)) throw error;
					throw Error(`${setting}: ${error.message}`, { cause: error });
				}
			}
			return readings;
		};
		const before = await scan(original, "Stored");
		const estimate = candidate(before, cell, original);
		const prior = passes.map((pass) => pass[cell]);
		const previous = prior[0];
		// Retest the exact correction, never a freshly fitted replacement.
		let delta = estimate;
		if (previous) {
			delta =
				Math.sign(estimate) === Math.sign(previous.delta) &&
				prior.every(
					(p) =>
						p.accepted &&
						before.every((b, i) => Math.abs(b.mean - p.before[i].mean) <= 1),
				)
					? previous.delta
					: 0;
		}
		let after: Observation[] = [];
		let accepted = false;
		if (delta) {
			changes[cell] = delta;
			const trial = shiftedTable(original, changes);
			changes[cell] = 0;
			// A final acquisition at the original DAC setting removes the temporary
			// shift even on Stop. Never continue a trial after a lost USB lease.
			let restored: Observation;
			try {
				after = await scan(trial, "Temporary shift");
			} finally {
				s.channels[ch].volts = ranges[indices[0]];
				progress(cell, `${label} · Restoring stored zero`);
				restored = await read(original, s, new AbortController().signal);
			}
			signal.throwIfAborted();
			accepted =
				improved(before, after) &&
				prior.every((p) =>
					after.every((a, i) => Math.abs(a.mean - p.after[i].mean) <= 1),
				) &&
				Math.abs(restored.mean - before[0].mean) <= 1 &&
				stable(restored) &&
				Math.abs(restored.mean) > Math.abs(after[0].mean) + 0.5;
		}
		results.push({ cell, delta, before, after, accepted });
	}
	signal.throwIfAborted();
	progress(cells, "Stored settings restored.");
	return results;
}
