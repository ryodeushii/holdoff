import { type SimInput, simulate } from "./debounce.ts";
import { node } from "./dom.ts";
import { candidates, fastest, type Score, type Sweep } from "./switch-score.ts";
import type { Dataset, Pair, Tuning, Windows } from "./switch-tune.ts";
import type { Policy, Step } from "./switch-types.ts";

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
	inspect: (slot: number, index: number, pair?: Pair) => void,
	reviewed: (slot: number) => Dataset | undefined,
	resetPreview: () => void,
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
	const showTests = sl("show-tests");
	function clear() {
		stop();
		resetPreview();
		showTests.hidden = true;
		showTests.onclick = null;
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
	sl("sweep").onchange = () => {
		clear();
		sl("guide").hidden = sl("axis").value !== "thresholds";
		sl("window-guide").hidden = sl("axis").value !== "windows";
	};
	function steps(trial?: SimInput) {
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
	const policyNames = new Map(
		Array.from(sl("kind").options, (o) => [o.value, o.text]),
	);
	function render(result: Score, pair?: Pair, windows = false) {
		const { slot, policy: p, evidence } = result;
		const row = table.insertRow();
		const open = document.createElement("button");
		open.textContent = `${slot ? "B" : "A"} · ${evidence ? `#${evidence.index + 1} φ${evidence.phase}` : "View"}`;
		open.title = evidence?.reason ?? "Inspect this configuration";
		if (windows) open.textContent += ` · ${policyNames.get(p.kind)}`;
		else if (pair) open.textContent += ` · ${volts(pair)}`;
		open.onclick = () => {
			sl("kind").value = p.kind;
			units(false);
			sl("hz").value = String(p.hz);
			sl("press").value = String(p.press);
			sl("release").value = String(p.release);
			phase.value = String(evidence?.phase ?? 0);
			inspect(
				slot,
				evidence?.index ??
					(pair
						? reviewed(slot)?.taps[0]?.index
						: inputs().find((r) => r.slot === slot)?.trials[0].index) ??
					0,
				pair,
			);
			sl("plot").scrollIntoView({ block: "center" });
		};
		row.insertCell().append(open);
		cells(
			row,
			p.hz,
			windows
				? `${+p.press.toPrecision(6)} / ${+p.release.toPrecision(6)} ${p.kind === "consecutive" || p.kind === "integrator" ? "scans" : "ms"}`
				: `${p.press} / ${p.release}`,
			`${result.errors} / ${result.total - result.unresolved}`,
			result.unresolved,
			`${result.missedPress} / ${result.missedRelease}`,
			`${result.extraPress} / ${result.extraRelease}`,
			result.wrongFinal,
			`${showUs(result.press?.p95)} / ${showUs(result.release?.p95)}`,
		);
	}
	function volts(pair: Pair) {
		return `${+pair.low.toPrecision(5)} / ${+pair.high.toPrecision(5)} V`;
	}
	function saveStudy(
		name: string,
		budget: number,
		study: { windows: Windows } | { tuning: Tuning },
	) {
		const output = {
			version: 1,
			phases: phases(),
			budget,
			conditions: report(),
			...study,
		};
		sl("save-results").disabled = false;
		sl("save-results").onclick = () =>
			download(
				new Blob([JSON.stringify(output)], { type: "application/json" }),
				`switchlab-${name}.json`,
			);
	}
	function showWindows(windows: Windows, budget: number) {
		stop();
		const { searches, blocked } = windows;
		const winners = searches.filter((s) => s.winner);
		const passed = winners.filter(
			({ validation: v }) => v && !v.unresolved && v.errors <= budget,
		);
		const missing = searches
			.filter((s) => !s.winner)
			.map((s) => policyNames.get(s.kind));
		const validation =
			blocked ??
			(!winners.length
				? "B not evaluated."
				: winners.some((s) => s.validation)
					? `B · ${passed.length} of ${winners.length} settings within budget and fully resolved.`
					: "No B run. Tuning only.");
		verdict.textContent = `A · ${winners.length} of ${searches.length} policies within budget.${missing.length ? ` No qualifying window: ${missing.join(", ")}.` : ""} ${validation} Select a row to inspect the tap and phase.`;
		let all = !winners.length;
		function display() {
			table.replaceChildren();
			for (const { tested, winner, validation } of searches) {
				for (const s of tested) {
					if (!all && s !== winner) continue;
					render(s, s.pair, true);
					if (s === winner)
						table.rows[table.rows.length - 1].className = "best";
				}
				if (validation) render(validation, validation.pair, true);
			}
			showTests.textContent = all
				? "Show winners only"
				: `Show all tested windows (${searches.reduce((n, s) => n + s.tested.length, 0)})`;
		}
		sl("results").hidden = false;
		showTests.hidden =
			!winners.length ||
			searches.every((s) => s.tested.length === 1 && s.winner);
		showTests.onclick = () => {
			all = !all;
			display();
		};
		display();
		saveStudy("windows", budget, { windows });
	}
	function showTuning(t: Tuning, budget: number) {
		stop();
		sl("results").hidden = false;
		sl("save-results").disabled = false;
		const best = t.results[t.winner],
			b = t.validation;
		const line = best
			? `A · Lowest worst-direction P95: ${volts(best.pair)}.`
			: "A · No fully resolved pair within budget.";
		const validation = b
			? `B · ${b.unresolved ? "Inconclusive" : b.errors > budget ? "Over budget" : "Within budget"} · ${b.errors} failed, ${b.unresolved} unresolved of ${b.total} cases. Separate captures do not establish specimen independence.`
			: (t.blocked ?? (best ? "No B run. Tuning only." : "B not evaluated."));
		verdict.textContent = `${line} ${validation} Fixed reference edges. Select a row to preview its thresholds.`;
		for (const s of b ? [b, ...t.results] : t.results) {
			render(s, s.pair);
			if (s === best) table.rows[table.rows.length - 1].className = "best";
		}
		saveStudy("thresholds", budget, { tuning: t });
	}
	sl("score").onclick = () => {
		clear();
		for (const control of document.querySelectorAll<HTMLInputElement>(
			"#sl-parameters input, #sl-budget",
		))
			if (!control.reportValidity()) return;
		const windows = sl("axis").value === "windows";
		const tuning = windows || sl("axis").value === "thresholds";
		const a = tuning ? reviewed(0) : undefined;
		if (tuning && !a?.taps.length) {
			verdict.textContent = "Label at least one tap in A before tuning.";
			return;
		}
		const runs = tuning ? [] : inputs();
		if (!tuning && !runs.length) {
			verdict.textContent =
				"Label at least one valid tap as One tap before testing.";
			return;
		}
		const policies = tuning ? [] : candidates(policy(), sl("axis").value);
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
			if (data.failure) {
				clear();
				verdict.textContent = data.failure;
				return;
			}
			if (data.windows) {
				showWindows(data.windows, budget);
				return;
			}
			if (data.tuning) {
				showTuning(data.tuning, budget);
				return;
			}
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
		w.postMessage(
			a
				? {
						a,
						b: reviewed(1),
						windows,
						policy: policy(),
						phases: phases(),
						budget,
						reference: {
							low: sl("low").valueAsNumber,
							high: sl("high").valueAsNumber,
						},
					}
				: job,
		);
	};
	return {
		steps,
		clear,
		cancel: () => {
			if (worker) clear();
		},
	};
}
