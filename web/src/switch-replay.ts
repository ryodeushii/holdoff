import { simulate } from "./debounce.ts";
import { node } from "./dom.ts";
import { candidates, fastest, type Score, type Sweep } from "./switch-score.ts";
import type { Policy, Step, Trial } from "./switch-types.ts";

type InputName =
	| "press"
	| "release"
	| "upload"
	| "stable"
	| "high"
	| "low"
	| "band"
	| "hz"
	| "budget";
type Choice =
	"kind" | "phases" | "axis" | "slot" | "channel" | "polarity" | "review";
type Action =
	| "history"
	| "import"
	| "export"
	| "remove"
	| "all"
	| "worst"
	| "suggest"
	| "prev"
	| "next"
	| "score"
	| "save-results";
export function sl<N extends string>(name: N) {
	return node<
		N extends InputName
			? HTMLInputElement
			: N extends Choice
				? HTMLSelectElement
				: N extends Action
					? HTMLButtonElement
					: HTMLElement
	>(`#sl-${name}`);
}
export const showUs = (v?: number) =>
	v === undefined ? "—" : String(+v.toFixed(2));
export function cells(
	row: HTMLTableRowElement,
	...values: (string | number)[]
) {
	for (const value of values) row.insertCell().textContent = String(value);
}
export function download(blob: Blob, name: string) {
	const a = document.createElement("a");
	a.download = name;
	a.href = URL.createObjectURL(blob);
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export function switchReplay(
	inputs: () => Sweep["runs"],
	inspect: (slot: number, index: number) => void,
	draw: () => void,
	report: () => unknown,
) {
	const table = node<HTMLTableSectionElement>("#sl-scores"),
		phase = node<HTMLSelectElement>("#sl-phase");
	const verdict = sl("verdict"),
		preview = sl("preview");
	const phases = () => +sl("phases").value;
	function policy(): Policy {
		const kind = sl("kind").value as Policy["kind"];
		return {
			kind,
			hz: +sl("hz").value,
			press: kind === "asymmetric" ? 0 : sl("press").valueAsNumber,
			release: sl("release").valueAsNumber,
		};
	}
	function units(policyChanged: boolean) {
		const { kind } = policy();
		const counts = kind === "consecutive" || kind === "integrator";
		for (const field of ["press", "release"] as const) {
			const control = sl(field);
			control.step = counts ? "1" : "any";
			control.min = counts ? "1" : "0";
			control.disabled = field === "press" && kind === "asymmetric";
			if (control.disabled) control.value = "0";
			else if (policyChanged && counts && !control.validity.valid)
				control.value = "1";
			sl(`${field}-unit`).textContent = control.disabled
				? "Immediate press"
				: `${field === "press" ? "Press" : "Release"} (${counts ? "scans" : "ms"})`;
		}
		const options = node<HTMLSelectElement>("#sl-axis").options;
		for (const o of options)
			o.disabled =
				kind === "asymmetric" && (o.value === "press" || o.value === "both");
		if (options[options.selectedIndex].disabled) sl("axis").value = "single";
	}
	function updatePhases() {
		phase.replaceChildren(
			...Array.from(
				{ length: phases() },
				(_, i) => new Option(`${i} / ${phases()}`, String(i)),
			),
		);
	}
	updatePhases();
	phase.onchange = draw;
	let worker: Worker | undefined;
	const scores: Score[] = [];
	function stop() {
		worker?.terminate();
		worker = undefined;
		sl("cancel").hidden = true;
		sl("score").disabled = false;
	}
	function clear() {
		stop();
		scores.length = 0;
		table.replaceChildren();
		sl("results").hidden = true;
		verdict.textContent = "";
		sl("save-results").disabled = true;
		sl("save-results").onclick = null;
	}
	sl("cancel").onclick = clear;
	sl("parameters").onchange = (event) => {
		clear();
		units(event.target === sl("kind"));
		if (event.target === sl("phases")) updatePhases();
		draw();
	};
	sl("sweep").onchange = clear;
	function steps(trial?: Trial) {
		const steps: Step[] = [];
		if (!trial) {
			preview.textContent =
				"A confirmed press and release are required for replay.";
			return steps;
		}
		try {
			const o = simulate(trial, policy(), +phase.value / phases(), steps);
			preview.textContent =
				o.unresolved ??
				`Latency P / R: ${showUs(o.pressUs)} / ${showUs(o.releaseUs)} µs · Missed ${+o.missedPress} / ${+o.missedRelease} · Extra ${o.extraPress} / ${o.extraRelease} · End ${o.wrongFinal ? "pressed" : "released"}`;
		} catch (error) {
			preview.textContent = String(error);
		}
		return steps;
	}
	function render(result: Score) {
		const { slot, policy: p, evidence } = result;
		const row = table.insertRow();
		const open = document.createElement("button");
		open.textContent = `${slot ? "B" : "A"} · ${evidence ? `#${evidence.index + 1} φ${evidence.phase}` : "View"}`;
		open.title = evidence?.reason ?? "Inspect this configuration";
		open.onclick = () => {
			sl("hz").value = String(p.hz);
			sl("press").value = String(p.press);
			sl("release").value = String(p.release);
			phase.value = String(evidence?.phase ?? 0);
			inspect(
				slot,
				evidence?.index ??
					inputs().find((r) => r.slot === slot)?.trials[0].index ??
					0,
			);
			sl("plot").scrollIntoView({ block: "center" });
		};
		row.insertCell().append(open);
		cells(
			row,
			p.hz,
			`${p.press} / ${p.release}`,
			`${result.errors} / ${result.total - result.unresolved}`,
			result.unresolved,
			`${result.missedPress} / ${result.missedRelease}`,
			`${result.extraPress} / ${result.extraRelease}`,
			result.wrongFinal,
			`${showUs(result.press?.p95)} / ${showUs(result.release?.p95)}`,
		);
	}
	sl("score").onclick = () => {
		clear();
		for (const control of document.querySelectorAll<HTMLInputElement>(
			"#sl-parameters input, #sl-budget",
		))
			if (!control.reportValidity()) return;
		const runs = inputs();
		if (!runs.length) {
			verdict.textContent =
				"Label at least one valid tap as One tap before testing.";
			return;
		}
		const policies = candidates(policy(), sl("axis").value);
		const job: Sweep = { runs, policies, phases: phases() };
		const budget = sl("budget").valueAsNumber;
		const skipped: string[] = [];
		const w = new Worker(new URL("./switch-worker.ts", import.meta.url), {
			type: "module",
		});
		worker = w;
		sl("cancel").hidden = false;
		sl("score").disabled = true;
		verdict.textContent = "Testing reviewed taps…";
		w.onerror = () => {
			if (worker === w) {
				clear();
				verdict.textContent =
					"Could not run simulation. Reopen the app or try a smaller run.";
			}
		};
		w.onmessage = ({ data }) => {
			if (worker !== w) return;
			if (data.result) scores.push(data.result);
			if (data.error)
				skipped.push(
					`${data.slot ? "B" : "A"} · ${data.policy.hz} Hz: ${data.error}`,
				);
			if (!data.done) return;
			stop();
			sl("results").hidden = !scores.length;
			sl("save-results").disabled = !scores.length;
			const lines: string[] = [];
			for (const run of runs) {
				const results = scores.filter((s) => s.slot === run.slot);
				const best = fastest(results, budget);
				lines.push(
					`${run.slot ? "B" : "A"} · ${run.trials.length} ${run.trials.length === 1 ? "tap" : "taps"} × ${job.phases} ${job.phases === 1 ? "phase" : "phases"} · ${best ? `Lowest P95 across both directions within budget: ${best.policy.hz} Hz, ${best.policy.press} / ${best.policy.release} ${["integrator", "consecutive"].includes(best.policy.kind) ? "scans" : "ms"}` : "No fully resolved setting within budget"}.`,
				);
				for (const s of results) {
					render(s);
					if (best === s) table.rows[table.rows.length - 1].className = "best";
				}
			}
			verdict.textContent = [...lines, ...new Set(skipped)].join(" ");
			sl("save-results").onclick = () =>
				download(
					new Blob(
						[
							JSON.stringify({
								version: 1,
								phases: job.phases,
								budget,
								scores,
								skipped,
								conditions: report(),
							}),
						],
						{ type: "application/json" },
					),
					"switchlab-results.json",
				);
		};
		w.postMessage(job);
	};
	return {
		steps,
		clear,
		cancel: () => {
			if (worker) clear();
		},
	};
}
