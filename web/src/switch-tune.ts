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
function prepare(run: Dataset, slot: number, pair: Pair, phases: number) {
	const trials: Sweep["runs"][number]["trials"] = [];
	let missing: Score["evidence"];
	for (const tap of run.taps) {
		const input = replayTap(tap, run.activeLow, pair);
		if (typeof input === "string")
			missing ??= { index: tap.index, phase: 0, reason: input };
		else trials.push({ index: tap.index, input });
	}
	const unresolved = (run.taps.length - trials.length) * phases;
	return (policy: Policy): Measurement => {
		const result = score({ slot, trials }, policy, phases);
		return {
			...result,
			pair,
			total: result.total + unresolved,
			unresolved: result.unresolved + unresolved,
			evidence: missing ?? result.evidence,
		};
	};
}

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
async function holdout(a: Dataset, b: Dataset, pair: Pair, phases: number) {
	if (!b.taps.length) throw Error("No reviewed taps in B.");
	if (a.activeLow !== b.activeLow)
		throw Error("Polarity differs between A and B.");
	await assertDistinct(a, b);
	return prepare(checked(b), 1, pair, phases);
}

export async function tune(job: TuneJob) {
	const { a, b, reference, budget } = job;
	if (!a.taps.length) throw Error("Label at least one tap in A.");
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
	const results = pairs.map((pair) =>
		prepare(training, 0, pair, job.phases)(job.policy),
	);
	const best = fastest(results, budget);
	const winner = best ? results.indexOf(best) : -1;
	let validation: Measurement | undefined, blocked: string | undefined;
	if (winner >= 0 && b) {
		try {
			const evaluate = await holdout(a, b, results[winner].pair, job.phases);
			validation = evaluate(job.policy);
		} catch (error) {
			blocked = String(error);
		}
	}
	return { rails, results, winner, validation, blocked };
}
export type Tuning = Awaited<ReturnType<typeof tune>>;

const kinds: Policy["kind"][] = [
	"lockout",
	"deferred",
	"asymmetric",
	"consecutive",
	"integrator",
];
const limit = 16;
type Search = {
	kind: Policy["kind"];
	tested: Measurement[];
	winner?: Measurement;
	validation?: Measurement;
};

export async function shortestWindows({
	a,
	b,
	reference,
	phases,
	budget,
	policy: { hz },
}: TuneJob) {
	if (!a.taps.length) throw Error("Label at least one tap in A.");
	const evaluate = prepare(checked(a), 0, reference, phases);
	const period = 1000 / hz;
	const scans = a.taps.reduce(
		(sum, { trace }) =>
			sum + Math.ceil((trace.values.length * trace.us * hz) / 1e6) * phases,
		0,
	);
	let work = 0;
	const searches: Search[] = [];
	for (const kind of kinds) {
		const counts = kind === "consecutive" || kind === "integrator";
		const max = counts ? limit : Math.min(limit, Math.floor(hz));
		const setting = (n: number) => (counts ? n + 1 : n * period);
		const search: Search = { kind, tested: [] };
		searches.push(search);
		// Exhaust every split at a given cost. A longer lockout can hide a short tap,
		// so a binary search or independent one-direction sweeps would be unsound.
		for (let sum = 0; sum <= 2 * max; sum++) {
			const tier: Measurement[] = [];
			for (let p = Math.max(0, sum - max); p <= Math.min(sum, max); p++) {
				if (kind === "asymmetric" && p !== 0) continue;
				work += scans;
				if (work > 250_000_000)
					throw Error(
						"Window search exceeds 250 million scan steps. Reduce phases or run size.",
					);
				const result = evaluate({
					kind,
					hz,
					press: setting(p),
					release: setting(sum - p),
				});
				tier.push(result);
				search.tested.push(result);
			}
			search.winner = fastest(tier, budget);
			if (search.winner) break;
		}
	}
	let blocked: string | undefined;
	if (b && searches.some((s) => s.winner)) {
		try {
			const validate = await holdout(a, b, reference, phases);
			for (const s of searches)
				if (s.winner) s.validation = validate(s.winner.policy);
		} catch (error) {
			blocked = String(error);
		}
	}
	return { searches, blocked, limit };
}
export type Windows = Awaited<ReturnType<typeof shortestWindows>>;
