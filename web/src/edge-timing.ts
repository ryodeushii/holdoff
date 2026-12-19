import type { Frame } from "./record.ts";
import { quantity } from "./units.ts";

// Search outwards from the center. Only the first crossing on either side
// can win. Never interpolate across a missing sample.
export function nearestCrossing(
	row: Float64Array,
	center: number,
	level: number,
	falling: boolean,
) {
	function crossing(i: number) {
		const a = row[i],
			b = row[i + 1];
		if (!(falling ? a > level && b <= level : a < level && b >= level)) return;
		if (!Number.isFinite(a) || !Number.isFinite(b)) return;
		return i + (level - a) / (b - a);
	}
	const pivot = Math.floor(center);
	let best: number | undefined;
	let distance = Infinity;
	for (let i = pivot; i < row.length - 1; i++) {
		const x = crossing(i);
		if (x === undefined) continue;
		best = x;
		distance = Math.abs(x - center);
		break;
	}
	for (let i = pivot - 1; i >= 0 && center - (i + 1) <= distance; i--) {
		const x = crossing(i);
		if (x !== undefined) return center - x <= distance ? x : best;
	}
	return best;
}

export function edgeTiming(frame: Frame) {
	const t = frame.trigger;
	if (!frame.triggered || !t || frame.acquisition?.settings.mode) return;
	const row = frame.values[frame.channels.indexOf(t.channel)];
	if (!row) return;
	const sample = nearestCrossing(row, t.sample, t.level, t.falling);
	if (sample === undefined) return;
	return { sample, offsetUs: (sample - t.sample) * frame.us };
}

export function displayTiming(us: number, resolution?: number) {
	return quantity(us, "µs", { resolution });
}

// Keep exported plot metadata in its original format.
export function timingLabel(us: number) {
	const [scale, unit] =
		Math.abs(us) < 1
			? [1000, "ns"]
			: Math.abs(us) < 1000
				? [1, "µs"]
				: [0.001, "ms"];
	return `${Number((us * scale).toPrecision(5))} ${unit}`;
}
