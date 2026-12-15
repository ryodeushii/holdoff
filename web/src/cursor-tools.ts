export function timeGate(
	a: string,
	b: string,
	intervalUs: number,
	size: number,
) {
	function sample(text: string) {
		const match =
			/^((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(ns|µs|μs|us|ms|s)?$/.exec(
				text.trim(),
			);
		if (!match)
			throw Error("Use a nonnegative time, for example 200 µs or 1.5 ms.");
		const factor =
			match[2] === "ns"
				? 0.001
				: match[2] === "ms"
					? 1000
					: match[2] === "s"
						? 1e6
						: 1;
		const index = (Number(match[1]) * factor) / intervalUs;
		if (!Number.isFinite(index) || index > size * (1 + 1e-12))
			throw Error(
				`Record ends at ${Number((size * intervalUs).toPrecision(10))} µs.`,
			);
		return Math.round(index + Number.EPSILON * index);
	}
	const start = sample(a),
		end = b.trim() ? sample(b) : undefined;
	if (start >= size)
		throw Error("A must land on a recorded sample, not the end boundary.");
	if (end !== undefined && end <= start)
		throw Error("B must be at least one sample after A.");
	return { start, end };
}

// Clip the common translation once so spacing is preserved at either limit.
export function shiftGroup(
	shifts: number[],
	base: number[],
	channel: number,
	delta: number,
	count: number,
) {
	const first = Math.max(channel, 0),
		end = channel < 0 ? count : channel + 1;
	for (let i = first; i < end; i++)
		delta = Math.max(-1 - base[i], Math.min(1 - base[i], delta));
	for (let i = first; i < end; i++) shifts[i] = base[i] + delta;
}
