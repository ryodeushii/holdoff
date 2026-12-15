import {
	type ContactRow,
	contactEdges,
	suggestRails,
} from "./switch-contact.ts";
import { fastest, type Score, type Sweep, score } from "./switch-score.ts";
import type { Policy, SwitchTrace, Thresholds } from "./switch-types.ts";

export type Pair = Pick<Thresholds, "low" | "high">;
export type Label = { press: number; release: number };
export type Dataset = {
	activeLow: boolean;
	taps: { index: number; trace: SwitchTrace; label?: Label }[];
};
export type TuneJob = {
	a: Dataset;
	b?: Dataset;
	reference: Pair;
	policy: Policy;
	phases: number;
	budget: number;
};
export type Measurement = Score & { pair: Pair };

export function dataset(
	rows: ContactRow[],
	activeLow: boolean,
	labels: ReadonlyMap<string, Label>,
): Dataset {
	return {
		activeLow,
		taps: rows.flatMap(({ trace, trial }, index) =>
			trace.review === "accepted"
				? [
						{
							index,
							trace,
							label:
								labels.get(trace.id) ??
								(trial
									? { press: trial.press.start, release: trial.release.start }
									: undefined),
						},
					]
				: [],
		),
	};
}

export function parseLabels(rows: ContactRow[], data: unknown) {
	if (!Array.isArray(data)) throw Error("Expected an array of tap labels.");
	const traces = new Map(
		rows
			.filter((r) => r.trace.review === "accepted")
			.map((r) => [r.trace.id, r.trace]),
	);
	const labels = new Map<string, Label>();
	for (const row of data) {
		const trace = traces.get(row?.id);
		if (!trace || labels.has(trace.id))
			throw Error("Unknown or repeated trace ID.");
		const { press, release } = row;
		if (
			!Number.isSafeInteger(press) ||
			!Number.isSafeInteger(release) ||
			press < 1 ||
			press >= release ||
			release >= trace.values.length
		)
			throw Error(
				"Use zero-based sample indices: 0 < press < release < sample count.",
			);
		labels.set(trace.id, { press, release });
	}
	if (!labels.size || labels.size !== traces.size)
		throw Error("Provide exactly one label for every accepted tap.");
	return labels;
}

// Fingerprint voltage bytes, not filenames, run IDs, channel or review metadata.
async function assertDistinct(a: Dataset, b: Dataset) {
	const seen = new Set<string>();
	for (const [slot, run] of [a, b].entries())
		for (const { trace } of run.taps) {
			const hash = await crypto.subtle.digest(
				"SHA-256",
				new Uint8Array(
					trace.values.buffer as ArrayBuffer,
					trace.values.byteOffset,
					trace.values.byteLength,
				),
			);
			const key = String.fromCharCode(...new Uint8Array(hash));
			if (slot === 1 && seen.has(key))
				throw Error(
					"A and B share voltage samples. Use separate captures for validation.",
				);
			if (slot === 0) seen.add(key);
		}
}

export function replayTap(
	{ trace, label }: Dataset["taps"][number],
	activeLow: boolean,
	pair: Pair,
) {
	if (!label) return "Missing reference tap";
	if (trace.clipped) return "Clipping detected";
	if (!(activeLow ? trace.values[0] >= pair.high : trace.values[0] <= pair.low))
		return "No released baseline";
	const edges = contactEdges(trace.values, { ...pair, activeLow });
	if (!edges) return "Over 32,768 contact edges";
	return {
		trace,
		edges,
		press: { start: label.press },
		release: { start: label.release },
	};
}
function measure(
	run: Dataset,
	slot: number,
	pair: Pair,
	{ policy, phases }: TuneJob,
): Measurement {
	const trials: Sweep["runs"][number]["trials"] = [];
	let missing: Score["evidence"];
	for (const tap of run.taps) {
		const input = replayTap(tap, run.activeLow, pair);
		if (typeof input === "string")
			missing ??= { index: tap.index, phase: 0, reason: input };
		else trials.push({ index: tap.index, input });
	}
	const result = score({ slot, trials }, policy, phases);
	const unresolved = (run.taps.length - trials.length) * phases;
	return {
		...result,
		pair,
		total: result.total + unresolved,
		unresolved: result.unresolved + unresolved,
		evidence: missing ?? result.evidence,
	};
}

export async function tune(job: TuneJob) {
	const { a, b, reference, budget } = job;
	if (!a.taps.length) throw Error("Label at least one tap in A.");
	function checked(run: Dataset): Dataset {
		return {
			...run,
			taps: run.taps.map((tap) =>
				tap.label && !tap.trace.values.every(Number.isFinite)
					? { ...tap, label: undefined }
					: tap,
			),
		};
	}
	const training = checked(a);
	const rails = suggestRails(a.taps.map((t) => t.trace));
	if (!rails) throw Error("No reliable quiet rails in reviewed A taps.");
	const pairs = [reference];
	const at = (percent: number) =>
		rails.low + ((rails.high - rails.low) * percent) / 100;
	for (const l of [30, 20, 40, 10])
		for (const h of [70, 80, 60, 90]) {
			const low = at(l),
				high = at(h);
			if (
				Math.abs(reference.low - low) > 1e-9 ||
				Math.abs(reference.high - high) > 1e-9
			)
				pairs.push({ low, high });
		}
	const results = pairs.map((pair) => measure(training, 0, pair, job));
	const best = fastest(results, budget);
	const winner = best ? results.indexOf(best) : -1;
	let validation: Measurement | undefined, blocked: string | undefined;
	if (winner >= 0 && b) {
		try {
			if (!b.taps.length) throw Error("No reviewed taps in B.");
			if (a.activeLow !== b.activeLow)
				throw Error("Polarity differs between A and B.");
			await assertDistinct(a, b);
			validation = measure(checked(b), 1, results[winner].pair, job);
		} catch (error) {
			blocked = String(error);
		}
	}
	return { rails, results, winner, validation, blocked };
}
export type Tuning = Awaited<ReturnType<typeof tune>>;
