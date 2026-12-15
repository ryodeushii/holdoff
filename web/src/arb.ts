export const points = 4096;
export type WaveTable = { name: string; samples: number[] };

export function validTable(value: WaveTable | undefined): value is WaveTable {
	if (
		!value ||
		typeof value.name !== "string" ||
		value.name.length > 64 ||
		!value.name.trim() ||
		!Array.isArray(value.samples) ||
		value.samples.length !== points
	)
		return false;
	let min = 1,
		max = -1;
	for (const v of value.samples) {
		if (!Number.isFinite(v) || Math.abs(v) > 1) return false;
		min = Math.min(min, v);
		max = Math.max(max, v);
	}
	return min === -1 && max === 1;
}

// A source is one half-open period: interpolate the last interval back to sample 0.
export function resample(input: ArrayLike<number>) {
	const n = input.length;
	if (!Number.isInteger(n) || n < 2 || n > 65536)
		throw new Error("Use 2–65,536 samples for one period.");
	for (let i = 0; i < n; i++)
		if (!Number.isFinite(input[i]))
			throw new Error(`Missing or invalid sample ${i + 1}.`);
	const samples = new Array<number>(points);
	let low = Infinity,
		high = -Infinity;
	for (let i = 0; i < points; i++) {
		const x = (i * n) / points,
			j = Math.floor(x);
		const v = input[j] + (input[(j + 1) % n] - input[j]) * (x - j);
		low = Math.min(low, v);
		high = Math.max(high, v);
		samples[i] = v;
	}
	return { samples, low, high };
}

export function prepareWave(name: string, input: ArrayLike<number>): WaveTable {
	const { samples, low, high } = resample(input);
	const swing = high - low;
	if (!(swing > 0 && Number.isFinite(swing)))
		throw new Error(
			"No usable voltage swing after resampling. Choose a different period.",
		);
	for (let i = 0; i < points; i++)
		samples[i] = 2 * ((samples[i] - low) / swing) - 1;
	return { name: name.trim().slice(0, 64) || "Custom", samples };
}
