import { type SimInput, simulate } from "./debounce.ts";
import { distribution } from "./switch-contact.ts";
import type { Policy, Trial } from "./switch-types.ts";

export type Sweep = {
	runs: { slot: number; trials: { index: number; input: SimInput }[] }[];
	phases: number;
	policies: Policy[];
};
export function compact({
	edges,
	press,
	release,
	trace: { us, values },
}: Trial): SimInput {
	return {
		edges,
		press,
		release,
		trace: { us, values: { length: values.length } },
	};
}
export function candidates(policy: Policy, axis: string) {
	const result = [policy];
	const counts = policy.kind === "consecutive" || policy.kind === "integrator";
	const steps =
		axis === "hz"
			? [125, 250, 500, 1000, 2000, 4000, 8000]
			: counts
				? [1, 2, 3, 4, 5, 6, 8, 10, 12, 16]
				: [0, 0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8, 10];
	if (axis === "single") return result;
	for (const value of steps) {
		const p =
			axis === "both"
				? { ...policy, press: value, release: value }
				: { ...policy, [axis]: value };
		if (
			p.press !== policy.press ||
			p.release !== policy.release ||
			p.hz !== policy.hz
		)
			result.push(p);
	}
	return result;
}
export function score(
	run: Sweep["runs"][number],
	policy: Policy,
	phases: number,
) {
	const press: number[] = [],
		release: number[] = [];
	let unresolved = 0,
		errors = 0,
		missedPress = 0,
		missedRelease = 0,
		extraPress = 0,
		extraRelease = 0,
		wrongFinal = 0;
	let evidence: { index: number; phase: number; reason: string } | undefined;
	for (const { index, input } of run.trials) {
		for (let phase = 0; phase < phases; phase++) {
			const o = simulate(input, policy, phase / phases);
			wrongFinal += Number(o.wrongFinal);
			if (o.unresolved) {
				unresolved++;
				evidence ??= { index, phase, reason: o.unresolved };
				continue;
			}
			missedPress += Number(o.missedPress);
			missedRelease += Number(o.missedRelease);
			extraPress += o.extraPress;
			extraRelease += o.extraRelease;
			if (
				o.missedPress ||
				o.missedRelease ||
				o.extraPress ||
				o.extraRelease ||
				o.wrongFinal
			) {
				errors++;
				evidence ??= { index, phase, reason: "Incorrect output" };
			}
			if (o.pressUs !== undefined) press.push(o.pressUs);
			if (o.releaseUs !== undefined) release.push(o.releaseUs);
		}
	}
	return {
		slot: run.slot,
		policy,
		total: run.trials.length * phases,
		unresolved,
		errors,
		missedPress,
		missedRelease,
		extraPress,
		extraRelease,
		wrongFinal,
		press: distribution(press),
		release: distribution(release),
		evidence,
	};
}
export type Score = ReturnType<typeof score>;
// Optimize the slower direction, never substitute zero for a missing measurement.
export function fastest<T extends Score>(scores: T[], budget: number) {
	let best: T | undefined,
		delay = Infinity;
	for (const s of scores) {
		if (s.unresolved || s.errors > budget || !s.press || !s.release) continue;
		const latency = Math.max(s.press.p95, s.release.p95);
		if (
			latency < delay ||
			(latency === delay &&
				best &&
				(s.errors < best.errors ||
					(s.errors === best.errors &&
						s.policy.press + s.policy.release <
							best.policy.press + best.policy.release)))
		) {
			delay = latency;
			best = s;
		}
	}
	return best;
}
