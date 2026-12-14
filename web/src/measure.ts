export function arithmetic(a: Float64Array, b: Float64Array, operator: string) {
	const result = new Float64Array(a.length);
	for (let i = 0; i < a.length; i++) {
		switch (operator) {
			case "+":
				result[i] = a[i] + b[i];
				break;
			case "-":
				result[i] = a[i] - b[i];
				break;
			case "*":
				result[i] = a[i] * b[i];
				break;
			case "/":
				result[i] = b[i] === 0 ? Number.NaN : a[i] / b[i];
				break;
			default:
				throw new Error("Unknown operator");
		}
	}
	return result;
}

// A and B are sample boundaries; B may be one past the last sample.
export function measure(
	values: Float64Array,
	start: number,
	end: number,
	stepUs: number,
) {
	const count = end - start;
	const a = values[start],
		b = values[end] ?? Number.NaN;
	const delta = b - a;
	const endpoints = { a, b, delta, slope: delta / (count * stepUs) };
	let min = Infinity,
		max = -Infinity,
		sum = 0,
		squares = 0;
	for (let i = start; i < end; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) return endpoints;
		min = Math.min(min, v);
		max = Math.max(max, v);
		sum += v;
		squares += v * v;
	}
	const mean = sum / count;
	const stats = {
		...endpoints,
		min,
		max,
		peak: max - min,
		mean,
		rms: Math.sqrt(squares / count),
		deviation: Math.sqrt(Math.max(0, squares / count - mean * mean)),
	};
	// Require excursions past 40/60% before counting midpoint crossings.
	let first = -1,
		last = -1,
		fall = -1,
		highTime = 0,
		cycles = 0;
	const mid = (min + max) / 2,
		margin = (max - min) * 0.1;
	let state: "unknown" | "low" | "high" = "unknown",
		candidate = -1;
	for (let i = start; i < end; i++) {
		const v = values[i];
		if (state === "unknown") {
			if (v < mid - margin) state = "low";
			else if (v > mid + margin) state = "high";
			continue;
		}
		const rising: boolean = state === "low";
		if (rising ? v < mid : v >= mid) {
			candidate = -1;
			continue;
		}
		if (candidate < 0) candidate = i;
		if (rising ? v < mid + margin : v > mid - margin) continue;
		if (rising) {
			if (last >= 0) {
				highTime += fall - last;
				cycles++;
			} else first = candidate;
			last = candidate;
		} else fall = candidate;
		state = rising ? "high" : "low";
		candidate = -1;
	}
	if (!cycles || last - first < cycles * 4) return stats;
	return {
		...stats,
		frequency: (1e6 * cycles) / ((last - first) * stepUs),
		duty: (100 * highTime) / (last - first),
	};
}
