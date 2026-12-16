import { acquire, positionCommand, send } from "./acquire.ts";
import {
	boundaryFrames,
	nearBoundary,
	railEstimate,
	screeningFrames,
} from "./rail-estimate.ts";
import { defaults, ranges, type Settings } from "./settings.ts";
import {
	address,
	cells,
	endpointStep,
	improved,
	type Observation,
	observe,
	stable,
} from "./zero-model.ts";

type Pair = { lo: number; hi: number };
export type EndpointResult = {
	cell: number;
	original: Pair;
	proposed: Pair;
	before: Observation[];
	after: Observation[];
};

export const endpointLimits = {
	maxShift: 256,
	minWord: 256,
	maxWord: 65279,
	minSpan: 10000,
} as const;
const { maxShift, minWord, maxWord, minSpan } = endpointLimits;
const timeUs = [0.25, 0.5, 1];
const trialMs = 8 * 60_000;

function sourcePairValid({ lo, hi }: Pair) {
	return (
		Number.isInteger(lo) &&
		Number.isInteger(hi) &&
		lo >= minWord + maxShift &&
		hi <= maxWord - maxShift &&
		hi - lo >= minSpan
	);
}

export function endpointPairValid(original: Pair, { lo, hi }: Pair) {
	return (
		sourcePairValid(original) &&
		Number.isInteger(lo) &&
		Number.isInteger(hi) &&
		Math.abs(lo - original.lo) <= maxShift &&
		Math.abs(hi - original.hi) <= maxShift &&
		hi - lo >= minSpan
	);
}

function pairAt(table: DataView, at: number): Pair {
	return { lo: table.getUint16(at, true), hi: table.getUint16(at + 2, true) };
}

function frameMean(raw: DataView, rail: boolean) {
	// Installed MeasDll!CalAverage discards 16 words at each end for N > 500.
	// These single-input records always contain 4096 one-byte samples.
	const firstSample = 16,
		endSample = raw.byteLength - 16;
	let sum = 0,
		squares = 0,
		normalized = 0;
	for (let i = firstSample; i < endSample; i++) {
		const sample = raw.getUint8(i);
		const code = sample - 128;
		if (!rail && Math.abs(code) > 64)
			throw Error("Large signal detected. Remove all cables from the inputs.");
		sum += code;
		squares += code * code;
		if (rail)
			normalized += Math.min(
				255,
				Math.max(0, Math.trunc((sample - 28) * 1.28 + 0.5)),
			);
	}
	const count = endSample - firstSample;
	const mean = sum / count;
	if (squares / count - mean * mean > 64)
		throw Error("Input is too noisy to calibrate.");
	return rail ? normalized / count : mean;
}

type RailPoint = { word: number; frames: number[]; high: boolean };
export type EndpointCheck = {
	cell: number;
	baseline: Observation;
	reason: string;
	points: RailPoint[];
};
type BracketPoint = Pick<RailPoint, "word" | "frames">;
type Bracket = { outside: BracketPoint; inside: BracketPoint };

function* bracket(
	center: number,
	high: boolean,
): Generator<number, Bracket | undefined, number[]> {
	const direction = high ? 1 : -1;
	const outsideWord = center + direction * maxShift;
	const insideWord = center - direction * maxShift;
	let outside = { word: outsideWord, frames: yield outsideWord };
	if (railEstimate(outside.frames, high).clipped !== true) return;
	let inside = { word: insideWord, frames: yield insideWord };
	if (railEstimate(inside.frames, high).clipped !== false) return;
	// Use the measured feedback step, safeguarded by the bracket. Even a poor
	// slope estimate must shrink the interval by at least one third per reading.
	for (let attempt = 0; Math.abs(outside.word - inside.word) > 8; attempt++) {
		if (attempt === 12) return;
		const width = Math.abs(outside.word - inside.word);
		const margin = Math.ceil(width / 3);
		const step = Math.abs(
			endpointStep(railEstimate(inside.frames, high).median, high),
		);
		const word =
			inside.word +
			direction * Math.min(width - margin, Math.max(margin, step));
		const frames = yield word;
		const { clipped, spread } = railEstimate(frames, high);
		if (clipped === undefined) {
			// A stable half-code plateau can straddle the vendor threshold.
			// Never classify it by averaging: require two unambiguous neighbors
			// within the same eight-count tolerance and recheck both in search().
			if (spread > 1) return;
			const outer = word + direction * 4,
				inner = word - direction * 4;
			if (
				Math.abs(outer - center) > maxShift ||
				Math.abs(inner - center) > maxShift
			)
				return;
			const outerFrames = yield outer;
			if (railEstimate(outerFrames, high).clipped !== true) return;
			const innerFrames = yield inner;
			if (railEstimate(innerFrames, high).clipped !== false) return;
			return {
				outside: { word: outer, frames: outerFrames },
				inside: { word: inner, frames: innerFrames },
			};
		}
		if (clipped) outside = { word, frames };
		else inside = { word, frames };
	}
	return { outside, inside };
}

function* search({
	lo,
	hi,
}: Pair): Generator<number, Pair | undefined, number[]> {
	const low = yield* bracket(lo, false);
	if (!low) return;
	const high = yield* bracket(hi, true);
	if (!high) return;
	// Visit all four final points again after testing both rails. A single
	// saturated frame or a changing input cannot establish an endpoint.
	for (const [bounds, upper] of [
		[low, false],
		[high, true],
	] as const) {
		for (const [point, clipped] of [
			[bounds.inside, false],
			[bounds.outside, true],
		] as const) {
			const frames = yield point.word;
			// Classify each visit independently. Pooling can hide a reversal.
			if (
				railEstimate(frames, upper).clipped !== clipped ||
				Math.max(...point.frames, ...frames) -
					Math.min(...point.frames, ...frames) >
					1
			)
				return;
		}
	}
	return { lo: low.outside.word, hi: high.outside.word };
}

async function capture<T>(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	settings: Settings,
	signal: AbortSignal,
	read: Generator<number | undefined, T, number[]>,
	bounds?: Pair,
	points?: RailPoint[],
) {
	const stop = new AbortController();
	const active = AbortSignal.any([signal, stop.signal]);
	const apply = async (word: number | undefined) => {
		if (word === undefined) return;
		if (
			!bounds ||
			word < minWord ||
			word > maxWord ||
			(Math.abs(word - bounds.lo) > maxShift &&
				Math.abs(word - bounds.hi) > maxShift)
		)
			throw Error("DAC word outside endpoint search limits.");
		await send(device, positionCommand(settings.source, word), active);
		// The manufacturer endpoint routine settles the DAC for 20 ms.
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 20);
		await promise;
	};
	let point = read.next();
	let means: number[] = [];
	let needed = screeningFrames;
	await acquire(
		device,
		offset,
		gain,
		active,
		async (raw) => {
			means.push(frameMean(raw, bounds !== undefined));
			if (means.length !== needed) return;
			if (bounds && needed === screeningFrames && nearBoundary(means)) {
				needed = boundaryFrames;
				return;
			}
			if (bounds && !point.done && point.value !== undefined)
				points?.push({
					word: point.value,
					frames: means,
					high: point.value > (bounds.lo + bounds.hi) / 2,
				});
			point = read.next(means);
			if (point.done) stop.abort();
			else {
				means = [];
				needed = screeningFrames;
				await apply(point.value);
			}
		},
		() => {},
		settings,
		bounds &&
			(async () => {
				if (!point.done) await apply(point.value);
			}),
	);
	signal.throwIfAborted();
	if (!point.done) throw Error("Calibration capture ended early.");
	return point.value;
}

function* centerReading(): Generator<undefined, Observation, number[]> {
	return observe(yield undefined);
}

export async function endpointTrial(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	signal: AbortSignal,
	progress: (text: string) => void,
): Promise<{
	offset: DataView;
	results: EndpointResult[];
	checks: EndpointCheck[];
}> {
	signal.throwIfAborted();
	if (
		offset.byteLength !== 1154 ||
		offset.getUint16(1152, true) !== 0xfbcf ||
		gain.byteLength !== 578 ||
		gain.getUint16(576, true) !== 0xfacf
	)
		throw Error("Invalid calibration tables.");
	const original = new DataView(
		new Uint8Array(offset.buffer, offset.byteOffset, offset.byteLength).slice()
			.buffer,
	);
	for (let cell = 0; cell < cells; cell++) {
		if (!sourcePairValid(pairAt(original, address(cell).at)))
			throw Error("Stored offset words outside trial limits.");
	}
	const working = new DataView(original.buffer.slice(0));
	const verified = new DataView(original.buffer.slice(0));
	const unity = new DataView(new ArrayBuffer(gain.byteLength));
	for (let at = 0; at < 576; at += 2) unity.setUint16(at, 1024, true);
	const deadline = AbortSignal.timeout(trialMs);
	const active = AbortSignal.any([signal, deadline]);
	const results: EndpointResult[] = [];
	const checks: EndpointCheck[] = [];
	let applied: Settings | undefined;
	let failure: { error: unknown } | undefined;
	try {
		for (let cell = 0; cell < cells; cell++) {
			const { ch, slot, indices, at } = address(cell);
			const saved = pairAt(original, at);
			const label = `${cell + 1}/${cells} · CH${ch + 1} · ${timeUs[slot]} µs/div`;
			const settings: Settings = {
				...defaults,
				timeUs: timeUs[slot],
				source: ch,
				level: 0,
				auto: true,
				samples: 4096,
				channels: defaults.channels.map((_, i) => ({
					enabled: i === ch,
					volts: 0.1,
					ac: false,
					position: 128,
					probe: 1,
				})),
			};
			const readCenter = (table: DataView, index: number, stage: string) => {
				active.throwIfAborted();
				progress(`${label} · ${ranges[index]} V/div · ${stage}`);
				active.throwIfAborted();
				settings.channels[ch].volts = ranges[index];
				applied = settings;
				return capture(device, table, gain, settings, active, centerReading());
			};
			const first = await readCenter(original, indices[0], "Stored offset");
			const check: EndpointCheck = {
				cell,
				baseline: first,
				reason: "Unstable or outside zero limits",
				points: [],
			};
			checks.push(check);
			if (!stable(first)) continue;
			if (Math.abs(first.mean) <= 0.5) {
				check.reason = "Within half a code";
				continue;
			}
			const before = [first];
			for (const index of indices.slice(1))
				before.push(await readCenter(original, index, "Stored offset"));
			if (!before.every(stable)) continue;
			progress(`${label} · Searching for both endpoints`);
			active.throwIfAborted();
			settings.channels[ch].volts = ranges[indices[indices.length - 1]];
			const proposed = await capture(
				device,
				original,
				unity,
				settings,
				active,
				search(saved),
				saved,
				check.points,
			);
			if (!proposed) {
				const last = check.points[check.points.length - 1];
				const high = last.high;
				const state = railEstimate(last.frames, high).clipped;
				const edge = high ? "High" : "Low";
				check.reason =
					state === undefined
						? `${edge} rail unstable or ambiguous`
						: Math.abs(last.word - (high ? saved.hi : saved.lo)) === maxShift
							? `${edge} transition not bracketed`
							: `${edge} transition not resolved within 8 counts`;
				continue;
			}
			if (!endpointPairValid(saved, proposed)) {
				check.reason = "Outside permitted span";
				continue;
			}
			if (proposed.lo === saved.lo && proposed.hi === saved.hi) {
				check.reason = "Stored endpoints reproduced";
				continue;
			}
			const after: Observation[] = [];
			working.setUint16(at, proposed.lo, true);
			working.setUint16(at + 2, proposed.hi, true);
			for (const index of indices)
				after.push(await readCenter(working, index, "Proposed offset"));
			working.setUint16(at, saved.lo, true);
			working.setUint16(at + 2, saved.hi, true);
			if (!improved(before, after)) {
				check.reason = "No stable improvement across ranges";
				continue;
			}
			const restored: Observation[] = [];
			for (const index of indices)
				restored.push(
					await readCenter(original, index, "Rechecking stored offset"),
				);
			if (
				!improved(restored, after) ||
				!restored.every(
					(v, i) => stable(v) && Math.abs(v.mean - before[i].mean) <= 1,
				)
			) {
				check.reason = "Stored baseline did not repeat";
				continue;
			}
			check.reason = "Verified improvement";
			verified.setUint16(at, proposed.lo, true);
			verified.setUint16(at + 2, proposed.hi, true);
			results.push({ cell, original: saved, proposed, before, after });
		}
	} catch (error) {
		failure = { error };
	}
	if (applied) {
		try {
			const timeout = AbortSignal.timeout(12_000);
			const configured = new AbortController();
			await acquire(
				device,
				original,
				gain,
				AbortSignal.any([timeout, configured.signal]),
				() => {},
				() => {},
				applied,
				async () => configured.abort(),
			);
			timeout.throwIfAborted();
		} catch (error) {
			throw Error(
				"Could not restore stored DAC and gain settings. Reconnect the scope.",
				{
					cause: failure ? new AggregateError([failure.error, error]) : error,
				},
			);
		}
	}
	if (failure) throw failure.error;
	active.throwIfAborted();
	return { offset: verified, results, checks };
}
