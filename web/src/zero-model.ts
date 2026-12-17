// One signed DAC shift per physical input, converter mode and stored row.
// A common shift of both endpoints preserves span. No EEPROM writer lives here.
export const groups = [
	[0, 1, 2, 3, 4, 5],
	[6, 7, 8],
	[9, 10, 11],
] as const;
export const cells = 4 * 3 * groups.length;
export type Observation = {
	mean: number;
	spread: number;
	frames: readonly number[];
	blocks?: readonly number[];
};
export type Result = {
	cell: number;
	delta: number;
	before: Observation[];
	after: Observation[];
	accepted: boolean;
};
export function address(cell: number) {
	if (!Number.isInteger(cell) || cell < 0 || cell >= cells)
		throw Error("Invalid calibration cell.");
	const ch = Math.floor(cell / 9),
		slot = Math.floor(cell / 3) % 3,
		indices = groups[cell % 3];
	const row = indices[indices.length - 1];
	return { ch, slot, indices, at: 24 * (ch * 12 + row) + slot * 4 };
}
export function shiftedTable(original: DataView, deltas: readonly number[]) {
	if (
		original.byteLength !== 1154 ||
		original.getUint16(1152, true) !== 0xfbcf ||
		deltas.length !== cells
	)
		throw Error("Invalid offset table.");
	const copy = new DataView(
		original.buffer.slice(
			original.byteOffset,
			original.byteOffset + original.byteLength,
		),
	);
	for (let cell = 0; cell < cells; cell++) {
		const { at } = address(cell),
			delta = deltas[cell];
		const lo = original.getUint16(at, true),
			hi = original.getUint16(at + 2, true);
		if (
			!Number.isInteger(delta) ||
			Math.abs(delta) > 256 ||
			lo < 512 ||
			hi > 65023 ||
			hi - lo < 10000
		)
			throw Error("Offset words outside trial limits.");
		copy.setUint16(at, lo + delta, true);
		copy.setUint16(at + 2, hi + delta, true);
	}
	return copy;
}
// Only the offline model starts at 60000. Live searches bound each step
// to the bracket around the previously stored endpoint.
export function endpointStep(mean: number, high: boolean) {
	if (!Number.isFinite(mean) || mean < 0 || mean > 255)
		throw Error("Invalid normalized ADC mean.");
	const distance = high ? 255 - mean : mean;
	if (high ? mean > 254.6 : mean < 0.5) return 0;
	const step = Math.trunc(72 * distance);
	return (
		(high ? 1 : -1) * Math.max(1, distance <= 7 ? Math.round(step * 0.2) : step)
	);
}
export function simulateEndpoints(table: DataView, cell: number) {
	const { at } = address(cell),
		lo = table.getUint16(at, true),
		hi = table.getUint16(at + 2, true);
	let word = 60000;
	const endpoints = [];
	for (const high of [false, true]) {
		let steps = 0;
		for (;;) {
			if (++steps > 128 || word < 0 || word > 65535)
				throw Error("Endpoint model did not converge.");
			const mean = Math.min(255, Math.max(0, (255 * (word - lo)) / (hi - lo)));
			const delta = endpointStep(mean, high);
			if (!delta) break;
			word += delta;
		}
		endpoints.push({ word, steps });
	}
	return endpoints;
}
export function observe(samples: readonly number[]): Observation {
	if (
		samples.length !== 4 ||
		samples.some((v) => !Number.isFinite(v) || Math.abs(v) > 64)
	)
		throw Error("Input is not near zero. Disconnect all inputs and retry.");
	const mean = (samples[0] + samples[1] + samples[2] + samples[3]) / 4;
	return {
		mean,
		spread: Math.max(...samples) - Math.min(...samples),
		frames: samples,
	};
}
export const blockFrames = 16;
export function observeBlocks(frames: readonly number[]): Observation {
	if (frames.length !== 4 * blockFrames)
		throw Error("Incomplete zero measurement.");
	const blocks = [];
	for (let start = 0; start < frames.length; start += blockFrames) {
		let sum = 0;
		for (let i = start; i < start + blockFrames; i++) {
			const value = frames[i];
			if (!Number.isFinite(value) || Math.abs(value) > 64)
				throw Error("Input is not near zero. Disconnect all inputs and retry.");
			sum += value;
		}
		blocks.push(sum / blockFrames);
	}
	// Spread measures drift between blocks. Keep every individual mean for
	// the absolute limit in stable(), even when excursions cancel out.
	return { ...observe(blocks), frames, blocks };
}
export function stable(reading: Observation) {
	return reading.spread <= 1 && reading.frames.every((v) => Math.abs(v) <= 24);
}
export function candidate(
	before: Observation[],
	cell: number,
	table: DataView,
) {
	const { at, indices } = address(cell);
	const first = before[0];
	if (!before.every(stable) || Math.abs(first.mean) < 0.6) return 0;
	// A base row spans about 200 raw codes. The most sensitive ranges
	// amplify the same DAC change by 50 (2 mV) or 5 (0.2 and 2 V).
	const span = table.getUint16(at + 2, true) - table.getUint16(at, true);
	const change = Math.round(
		(-first.mean * span * (indices[0] === 0 ? 0.02 : 0.2)) / 200,
	);
	return Math.abs(change) <= 256 ? change : 0;
}
export function improved(before: Observation[], after: Observation[]) {
	if (before.length !== after.length || !before.length) return false;
	const residual = (a: Observation) => Math.abs(a.mean);
	return (
		after.every(
			(a, i) => stable(a) && residual(a) <= residual(before[i]) + 0.5,
		) &&
		residual(before[0]) - residual(after[0]) >
			Math.max(0.5, before[0].spread, after[0].spread)
	);
}
export async function fingerprint(...parts: DataView[]) {
	const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
	let at = 0;
	for (const part of parts) {
		bytes.set(
			new Uint8Array(part.buffer, part.byteOffset, part.byteLength),
			at,
		);
		at += part.byteLength;
	}
	const hash = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(hash), (v) =>
		v.toString(16).padStart(2, "0"),
	).join("");
}
