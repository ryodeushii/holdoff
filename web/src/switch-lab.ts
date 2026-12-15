import "./switch-lab.css";
import type { VisitHistory } from "./audit.ts";
import { node } from "./dom.ts";
import {
	type ContactRow,
	characterize,
	contactStats,
	suggestRails,
} from "./switch-contact.ts";
import template from "./switch-lab.html?raw";
import { switchPlot } from "./switch-plot.ts";
import { cells, download, showUs, sl, switchReplay } from "./switch-replay.ts";
import { encodeRun, framesRun, readRun } from "./switch-run.ts";
import { compact } from "./switch-score.ts";
import {
	dataset,
	type Label,
	type Pair,
	parseLabels,
	replayTap,
} from "./switch-tune.ts";
import type { SwitchRun, Thresholds } from "./switch-types.ts";

type Entry = {
	run: SwitchRun;
	rows: ContactRow[];
	index: number;
	labels: Map<string, Label>;
};
function conditions(run: SwitchRun) {
	const { traces, ...meta } = run;
	return {
		...meta,
		traces: traces.map(({ values, ...fields }) => ({
			...fields,
			samples: values.length,
		})),
	};
}
function mismatch(a: SwitchRun, b: SwitchRun) {
	const issues: string[] = [];
	const ids = new Set(a.traces.map((t) => t.id));
	const overlap = b.traces.filter((t) => ids.has(t.id)).length;
	const note = overlap ? `${overlap} shared traces. ` : "";
	for (const field of ["method", "supplyV", "pullupOhms", "activeLow"] as const)
		if (a[field] !== b[field]) issues.push(field);
	if (new Set([...a.traces, ...b.traces].map((t) => t.us)).size > 1)
		issues.push("sample intervals");
	if (new Set([...a.traces, ...b.traces].map((t) => t.probe)).size > 1)
		issues.push("probes");
	if (issues.length) return `${note}Different ${issues.join(", ")}.`;
	if (!a.method || !a.supplyV || !a.pullupOhms)
		return `${note}Unknown conditions: comparability not established.`;
	return note;
}
export function switchLab(visit: VisitHistory) {
	let open: ReturnType<typeof create> | undefined;
	return (hasHistory: boolean) => {
		open ??= create(visit);
		open(hasHistory);
	};
}
function create(visit: VisitHistory) {
	const dialog = document.createElement("dialog");
	dialog.id = "switch-dialog";
	dialog.setAttribute("aria-labelledby", "sl-title");
	dialog.innerHTML = template;
	document.body.append(dialog);
	const plot = switchPlot(sl("plot"));
	const runs: (Entry | undefined)[] = [undefined, undefined];
	const tap = node<HTMLSelectElement>("#sl-tap"),
		msg = sl("message");
	const slot = () => +sl("slot").value;
	const current = () => runs[slot()];
	const band = () => sl("band").valueAsNumber;
	const thresholds = (run: SwitchRun): Thresholds => ({
		low: sl("low").valueAsNumber,
		high: sl("high").valueAsNumber,
		holdUs: sl("stable").valueAsNumber * 1000,
		activeLow: run.activeLow,
	});
	const meta = Array.from(
		dialog.querySelectorAll<HTMLInputElement>("#sl-meta input"),
	);
	let preview: Pair | undefined;
	function reviewed(slot: number) {
		const e = runs[slot];
		return e && dataset(e.rows, e.run.activeLow, e.labels);
	}
	function referenceLabels(slot: number) {
		return reviewed(slot)?.taps.map(({ trace, label }) => ({
			id: trace.id,
			press: label?.press ?? null,
			release: label?.release ?? null,
		}));
	}
	const replay = switchReplay(
		() =>
			runs.flatMap((entry, slot) => {
				if (!entry) return [];
				const trials = entry.rows.flatMap(({ trial, trace }, index) =>
					trial && trace.review === "accepted"
						? [{ index, input: compact(trial) }]
						: [],
				);
				return trials.length ? [{ slot, trials }] : [];
			}),
		(target, index, pair) => {
			preview = pair;
			sl("slot").value = String(target);
			const e = current();
			if (e) e.index = index;
			selectRun();
		},
		reviewed,
		() => {
			if (preview) {
				preview = undefined;
				draw();
			}
		},
		draw,
		() =>
			runs.map(
				(e, i) =>
					e && {
						...conditions(e.run),
						...thresholds(e.run),
						bandV: band(),
						...(["thresholds", "windows"].includes(sl("axis").value)
							? {
									referenceSource: e.labels.size ? "file" : "detector",
									labels: referenceLabels(i),
								}
							: {}),
					},
			),
	);
	function draw() {
		const entry = current();
		if (!entry) return;
		const { index, rows, run } = entry;
		const { trial, trace, reason, pressAnalog, releaseAnalog } = rows[index];
		tap.selectedIndex = index;
		sl("prev").disabled = !index;
		sl("next").disabled = index === rows.length - 1;
		sl("review").value = trace.review;
		const detail = trial
			? `Bounce P / R ${showUs((trial.press.settled - trial.press.start) * trace.us)} / ${showUs((trial.release.settled - trial.release.start) * trace.us)} µs · Rail ${showUs(pressAnalog)} / ${showUs(releaseAnalog)} µs`
			: "";
		sl("evidence").textContent = [
			`CH${run.channel} · ${trace.us} µs/sample`,
			trace.clipped ? "Clipping detected" : "",
			reason,
			detail,
		]
			.filter(Boolean)
			.join(" · ");
		if (preview) {
			const tap = reviewed(slot())?.taps.find((t) => t.index === index);
			const outcome = !tap
				? "Not labeled One tap"
				: !trace.values.every(Number.isFinite)
					? "Sample gap"
					: replayTap(tap, run.activeLow, preview);
			const input = typeof outcome === "string" ? undefined : outcome;
			sl("evidence").textContent =
				`Preview · ${+preview.low.toPrecision(5)} / ${+preview.high.toPrecision(5)} V · ${typeof outcome === "string" ? outcome : `Reference samples ${outcome.press.start} / ${outcome.release.start}`}`;
			plot.update(
				trace,
				{ ...thresholds(run), ...preview },
				input,
				replay.steps(input),
			);
		} else plot.update(trace, thresholds(run), trial, replay.steps(trial));
	}
	function summary() {
		const body = node<HTMLTableSectionElement>("#sl-stats");
		body.replaceChildren();
		const lines: string[] = [];
		for (const [i, e] of runs.entries()) {
			if (!e) continue;
			const name = i ? "B" : "A";
			const used = e.rows.filter((r) => r.trace.review !== "excluded");
			const valid = used.filter((r) => r.trial);
			const accepted = valid.filter((r) => r.trace.review === "accepted");
			lines.push(
				`${name} ${e.run.model} · ${accepted.length} ready to test · ${used.length - valid.length} unresolved · ${e.rows.length - used.length} excluded · ${used.filter((r) => r.trace.clipped).length} clipped${used.some((r) => r.trace.clipped === undefined) ? " (partial or unknown coverage)" : ""}`,
			);
			for (const key of ["press", "release"] as const) {
				const s = contactStats(e.rows, key);
				cells(
					body.insertRow(),
					`${name} · ${key}`,
					valid.length,
					s.clean,
					showUs(s.digital?.median),
					showUs(s.digital?.p95),
					showUs(s.digital?.worst),
					s.reversals,
					showUs(s.broken),
					`${showUs(s.analog?.p95)} (${s.analog?.count ?? 0})`,
				);
			}
		}
		if (runs[0] && runs[1]) lines.push(mismatch(runs[0].run, runs[1].run));
		sl("counts").textContent =
			`Preview includes pending taps. ${lines.join(" · ")}`;
	}
	function labels() {
		const entry = current();
		if (!entry) return;
		const { rows, run } = entry;
		tap.replaceChildren(
			...rows.map(
				(r, i) =>
					new Option(
						`#${i + 1} · ${r.trace.review}${r.reason ? ` · ${r.reason}` : ""}`,
						String(i),
					),
			),
		);
		sl("export").disabled = !rows.some((r) => r.trace.review === "accepted");
		sl("origin").textContent = entry.labels.size
			? `File · ${entry.labels.size} taps`
			: "Detected";
		for (const id of ["template", "load-labels"])
			node<HTMLButtonElement>(`#sl-${id}`).disabled = sl("export").disabled;
		node<HTMLButtonElement>("#sl-reset-labels").disabled = !entry.labels.size;
		sl("all").disabled = !rows.some((r) => r.trace.review === "pending");
		sl("worst").disabled = !rows.some(
			(r) => r.trial && r.trace.review !== "excluded",
		);
		const rails = suggestRails(run.traces);
		sl("suggest").disabled = !rails;
		sl("rails").textContent = rails
			? `Quiet rails ≈ ${showUs(rails.low)} / ${showUs(rails.high)} V · ${rails.count} of ${rows.length} records`
			: "No reliable quiet rails. Check thresholds and clipping.";
		summary();
		draw();
	}
	function analyze(only?: Entry) {
		replay.clear();
		msg.textContent = "";
		for (const e of only ? [only] : runs)
			if (e) {
				const t = thresholds(e.run);
				e.rows = e.run.traces.map((trace) => characterize(trace, t, band()));
			}
		selectRun();
	}
	function selectRun() {
		msg.textContent = "";
		const e = current();
		sl("empty").hidden = !!e;
		sl("work").hidden = !e;
		sl("remove").disabled = !e;
		sl("export").disabled = !e;
		sl("import").disabled = !!e;
		sl("history").disabled = !!e || !historyAvailable;
		sl("channel").disabled = !!e;
		if (!e) {
			plot.clear();
			return;
		}
		sl("channel").value = String(e.run.channel);
		sl("polarity").value = e.run.activeLow ? "low" : "high";
		for (const input of meta)
			input.value = String(e.run[input.name as keyof SwitchRun] ?? "");
		labels();
	}
	let historyAvailable = false;
	sl("slot").onchange = selectRun;
	sl("remove").onclick = () => {
		if (
			!confirm(
				"Remove this run and its unsaved labels from the tab? Original files are unchanged.",
			)
		)
			return;
		runs[slot()] = undefined;
		replay.clear();
		if (runs[1 - slot()]) sl("slot").value = String(1 - slot());
		selectRun();
	};
	async function busy(action: () => Promise<void>) {
		const fields = node<HTMLFieldSetElement>("#sl-files");
		fields.disabled = true;
		sl("work").inert = true;
		msg.textContent = "Processing locally…";
		try {
			await action();
		} catch (error) {
			msg.textContent = String(error);
		} finally {
			fields.disabled = false;
			sl("work").inert = false;
		}
	}
	function load(files?: File[]) {
		return busy(async () => {
			const channel = +sl("channel").value;
			const run = files
				? await readRun(files, channel)
				: await framesRun(visit, channel);
			preview = undefined;
			runs[slot()] = { run, rows: [], index: 0, labels: new Map() };
			analyze(current());
		});
	}
	sl("template").onclick = () =>
		download(
			new Blob([JSON.stringify(referenceLabels(slot()), null, 2)], {
				type: "application/json",
			}),
			`labels-${slot() ? "B" : "A"}.json`,
		);
	const labelFile = node<HTMLInputElement>("#sl-label-file");
	sl("load-labels").onclick = () => labelFile.click();
	labelFile.onchange = () => {
		const file = labelFile.files?.[0],
			entry = current();
		labelFile.value = "";
		if (!file || !entry) return;
		void busy(async () => {
			if (file.size > 256 * 1024) throw Error("Label file exceeds 256 KiB.");
			entry.labels = parseLabels(entry.rows, JSON.parse(await file.text()));
			replay.clear();
			msg.textContent = "";
			labels();
		});
	};
	sl("reset-labels").onclick = () => {
		current()?.labels.clear();
		replay.clear();
		labels();
	};
	sl("history").onclick = () => load();
	sl("import").onclick = () => sl("upload").click();
	sl("upload").onchange = () => {
		const files = Array.from(sl("upload").files ?? []);
		sl("upload").value = "";
		if (files.length) void load(files);
	};
	sl("export").onclick = () =>
		busy(async () => {
			const entry = current();
			if (!entry) return;
			const blob = await encodeRun(entry.run);
			download(blob, `run-${slot() ? "B" : "A"}.switchlab`);
			msg.textContent = "Prepared reviewed traces and specimen fields only.";
		});
	for (const input of meta)
		input.onchange = () => {
			const e = current();
			if (!e) return;
			if (!input.reportValidity()) {
				input.value = String(e.run[input.name as keyof SwitchRun] ?? "");
				return;
			}
			Object.assign(e.run, {
				[input.name]:
					input.type === "number"
						? input.value === ""
							? null
							: input.valueAsNumber
						: input.value.trim(),
			});
			summary();
			replay.clear();
		};
	const detect = Array.from(
		dialog.querySelectorAll<HTMLInputElement>("#sl-detect input"),
	);
	function apply() {
		const e = current();
		if (!e) return;
		sl("high").setCustomValidity(
			+sl("low").value >= +sl("high").value ? "High must exceed low." : "",
		);
		if (detect.some((input) => !input.reportValidity())) {
			for (const input of detect) {
				input.value = input.defaultValue;
				input.setCustomValidity("");
			}
			return;
		}
		for (const input of detect) input.defaultValue = input.value;
		e.run.activeLow = sl("polarity").value === "low";
		analyze();
	}
	sl("detect").onchange = apply;
	sl("suggest").onclick = () => {
		const e = current();
		if (!e) return;
		const r = suggestRails(e.run.traces);
		if (!r) return;
		sl("low").value = showUs(r.low + 0.3 * (r.high - r.low));
		sl("high").value = showUs(r.low + 0.7 * (r.high - r.low));
		apply();
	};
	function choose(index: number) {
		const e = current();
		if (e) {
			e.index = index;
			draw();
		}
	}
	tap.onchange = () => choose(tap.selectedIndex);
	sl("prev").onclick = () => choose(tap.selectedIndex - 1);
	sl("next").onclick = () => choose(tap.selectedIndex + 1);
	sl("worst").onclick = () => {
		const e = current();
		if (!e) return;
		let longest = -1,
			index = 0;
		for (const [i, { trial, trace }] of e.rows.entries())
			if (trial && trace.review !== "excluded")
				for (const ev of [trial.press, trial.release]) {
					const value = (ev.settled - ev.start) * trace.us;
					if (value > longest) {
						longest = value;
						index = i;
					}
				}
		choose(index);
	};
	sl("review").onchange = () => {
		const e = current();
		if (!e) return;
		e.labels.clear();
		e.run.traces[e.index].review = sl("review")
			.value as SwitchRun["traces"][number]["review"];
		replay.clear();
		labels();
	};
	sl("all").onclick = () => {
		const e = current();
		if (!e) return;
		const pending = e.run.traces.filter((t) => t.review === "pending");
		if (
			confirm(
				`I confirm each of these ${pending.length} pending records represents one intended tap, independent of detection. Incomplete taps remain unresolved. All confirmed records are eligible for file export.`,
			)
		) {
			e.labels.clear();
			for (const trace of pending) trace.review = "accepted";
			replay.clear();
			labels();
		}
	};
	dialog.onclose = () => replay.cancel();
	sl("close").onclick = () => dialog.close();
	return (available: boolean) => {
		historyAvailable = available;
		dialog.showModal();
		selectRun();
	};
}
