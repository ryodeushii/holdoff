// A gap is a hard boundary: never treat a missing sample as a transition.
export function snapSample(
	values: Float64Array,
	kind: string,
	index: number,
	start: number,
	end: number,
) {
	if (!kind || !values) return index;
	let level = 0;
	if (kind === "rise" || kind === "fall") {
		let min = Infinity,
			max = -Infinity;
		for (let i = start; i < end; i++)
			if (Number.isFinite(values[i])) {
				min = Math.min(min, values[i]);
				max = Math.max(max, values[i]);
			}
		level = (min + max) / 2;
	}
	function eligible(i: number) {
		if (i <= start || i >= end) return false;
		const a = values[i - 1],
			b = values[i];
		if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
		if (kind === "peak") return i + 1 < end && a < b && b >= values[i + 1];
		return (
			(kind !== "fall" && a < level && b >= level) ||
			(kind !== "rise" && a > level && b <= level)
		);
	}
	for (let d = 0; d < end - start; d++) {
		if (eligible(index - d)) return index - d;
		if (d && eligible(index + d)) return index + d;
	}
	return index;
}

// Keep first/last and both extrema in sample order for each pixel column.
export function tracePath(
	ctx: CanvasRenderingContext2D,
	samples: Float64Array,
	first: number,
	span: number,
	left: number,
	width: number,
	y: (v: number) => number,
) {
	if (width <= 0 || span <= 0) return;
	const end = first + span,
		step = width / span;
	let gap = true;
	function vertex(i: number) {
		const x = left + (i - first) * step,
			py = y(samples[i]);
		if (gap) ctx.moveTo(x, py);
		else ctx.lineTo(x, py);
		gap = false;
	}
	ctx.beginPath();
	for (let i = first; i < end; ) {
		if (!Number.isFinite(samples[i])) {
			gap = true;
			i++;
			continue;
		}
		vertex(i);
		if (step >= 0.25) {
			i++;
			continue;
		}
		const begin = i,
			stop = Math.min(
				end,
				first + Math.ceil((Math.floor((i - first) * step) + 1) / step),
			);
		let min = i,
			max = i;
		for (i++; i < stop && Number.isFinite(samples[i]); i++) {
			if (samples[i] < samples[min]) min = i;
			if (samples[i] > samples[max]) max = i;
		}
		const a = Math.min(min, max),
			b = Math.max(min, max);
		if (a !== begin) vertex(a);
		if (b !== begin && b !== a) vertex(b);
		if (i - 1 !== begin && i - 1 !== b) vertex(i - 1);
	}
	ctx.stroke();
}
