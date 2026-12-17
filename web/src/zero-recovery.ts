import { maxSamples, ranges } from "./settings.ts";
import {
	address,
	cells,
	groups,
	improved,
	type Observation,
	shiftedTable,
	stable,
} from "./zero-model.ts";
import { type Sample, zeroSettings } from "./zero-trial.ts";

type Visit = {
	before: Observation[];
	after: Observation[];
	restored?: Observation;
};
// Deliberately not a Result or an offset table: this evidence cannot enter a save plan.
export type RecoveryCheck = {
	cell: number;
	points: { shift: number; mean: number }[];
	visits: Visit[];
	estimate?: number;
	failure?: string;
};

// Only use in-limit 5 mV/div measurements to bracket zero. The measured local
// slope was 0.12–0.14 code/count. Stop on reversal, weak response or a jump.
async function bracket(
	row: RecoveryCheck,
	base: Observation,
	measure: (shift: number) => Promise<Observation>,
) {
	const direction = -Math.sign(base.mean);
	let previous = { shift: 0, mean: base.mean };
	row.points.push(previous);
	for (let distance = 32; distance <= 128; distance += 32) {
		const shift = direction * distance;
		const reading = await measure(shift);
		const mean = reading.mean;
		row.points.push({ shift, mean });
		if (!stable(reading)) return "Unstable 5 mV/div sweep";
		const slope = (mean - previous.mean) / (shift - previous.shift);
		if (slope < 0.075 || slope > 0.18) return "Unexpected 5 mV/div response";
		if (mean * direction >= 0) {
			row.estimate = Math.round(previous.shift - previous.mean / slope);
			return;
		}
		previous = { shift, mean };
	}
	return "No zero crossing within 128 counts";
}

function agrees(current: Observation[], previous: Observation[]) {
	return current.every((v, i) => Math.abs(v.mean - previous[i].mean) <= 1);
}

async function visit(
	row: RecoveryCheck,
	original: DataView,
	read: Sample,
	signal: AbortSignal,
	progress: (text: string) => void,
) {
	const { ch, slot, indices } = address(row.cell);
	const settings = zeroSettings(ch, slot);
	// Use a consistent integration window for the sweep, trial and restoration.
	settings.samples = maxSamples(1);
	const shifts = Array<number>(cells).fill(0);
	const shifted = (delta: number) => {
		shifts[row.cell] = delta;
		return shiftedTable(original, shifts);
	};
	const sample = (
		table: DataView,
		index: number,
		stage: string,
		active = signal,
	) => {
		active.throwIfAborted();
		settings.channels[ch].volts = ranges[index];
		progress(
			`Pass ${row.visits.length}/3 · CH${ch + 1} · ${[1000, 500, 250][slot]} MS/s · ${ranges[index] * 1000} mV/div · ${stage}`,
		);
		return read(table, settings, active);
	};
	const prior = row.visits.slice();
	const current: Visit = { before: [], after: [] };
	row.visits.push(current);
	const sensitive = await sample(original, 0, "Stored");
	current.before.push(sensitive);
	if (Math.abs(sensitive.mean) < 20) return "Below diagnostic range";
	if (sensitive.spread > 1) return "Unstable 2 mV/div baseline";
	for (const i of indices.slice(1))
		current.before.push(await sample(original, i, "Stored"));
	const base = current.before[1];
	if (!current.before.slice(1).every(stable))
		return "Unstable shared range or offset outside limits";
	if (Math.abs(sensitive.mean - 2.5 * base.mean) > 3)
		return "2 and 5 mV/div baselines disagree";
	if (!prior.every((p) => agrees(current.before, p.before)))
		return "Stored readings drifted between passes";
	try {
		if (!prior.length) {
			const failure = await bracket(row, base, (delta) =>
				sample(shifted(delta), 1, `Sweep ${delta} counts`),
			);
			if (failure) return failure;
		}
		if (!row.estimate || Math.abs(row.estimate) > 128)
			return "No bounded estimate";
		const trial = shifted(row.estimate);
		// Check the fitted range before exposing the most sensitive setting.
		for (const i of [1, 0, ...indices.slice(2)]) {
			const reading = await sample(trial, i, "Checking fixed shift");
			current.after[i] = reading;
			if (!stable(reading)) {
				const peak = Math.max(...reading.frames.map(Math.abs));
				const reason =
					reading.spread > 1
						? `spread ${reading.spread.toFixed(3)} > 1`
						: `peak frame mean ${peak.toFixed(3)} > 24`;
				return `${ranges[i] * 1000} mV/div trial · ${reason} codes`;
			}
			if (i === 1 && Math.abs(reading.mean) > 1)
				return "5 mV/div estimate missed zero";
		}
	} finally {
		current.restored = await sample(
			original,
			0,
			"Restoring stored zero",
			new AbortController().signal,
		);
	}
	signal.throwIfAborted();
	if (
		current.restored.spread > 1 ||
		Math.abs(current.restored.mean - sensitive.mean) > 1
	)
		return "Stored zero did not repeat after restoration";
	if (
		!improved(current.before, current.after) ||
		Math.abs(current.after[0].mean) > 2
	)
		return "Insufficient improvement across shared ranges";
	if (!prior.every((p) => agrees(current.after, p.after)))
		return "Trial readings drifted between passes";
}

export async function diagnoseOffsets(
	original: DataView,
	read: Sample,
	signal: AbortSignal,
	progress: (text: string) => void,
) {
	const active = AbortSignal.any([signal, AbortSignal.timeout(16 * 60_000)]);
	const rows: RecoveryCheck[] = Array.from(
		{ length: cells / groups.length },
		(_, i) => ({ cell: i * groups.length, visits: [], points: [] }),
	);
	for (let pass = 0; pass < 3; pass++)
		for (const row of rows) {
			if (row.failure) continue;
			row.failure = await visit(row, original, read, active, progress);
			active.throwIfAborted();
		}
	return rows;
}
