import { auditLimit } from "./audit.ts";
import { describe, describeInputs } from "./controls.ts";
import { archiveLimitMiB, readInspection } from "./disk.ts";
import { MiB } from "./history.ts";
import {
	type Inspection,
	inspectionLog,
	type MeasurementLimit,
	maxExtraLimits,
	maxInspectionBytes,
	parseInspection,
	serializeInspection,
	type Verdict,
} from "./inspection.ts";
import {
	compareLiveVerdicts,
	type FrameVerdict,
	type LiveVerdicts,
	liveVerdicts,
	maxLiveVerdictsBytes,
	parseLiveVerdicts,
} from "./inspection-verdicts.ts";
import type { playback } from "./playback.ts";
import type { Frame, SavedComparison } from "./record.ts";
import { captureLayout, type Settings } from "./settings.ts";
import { quantity } from "./units.ts";

export type LiveInspection = {
	text: string;
	committed: (frame: Frame) => Verdict;
	recordingId?: string;
};

function describeTest({ spec, comparison, settings }: Inspection) {
	const { channel, startUs, endUs, lower, upper, mask } = spec;
	const parts = [
		`Gate: ${quantity(startUs, "µs")} to ${quantity(endUs, "µs")} (end excluded)`,
	];
	if (lower !== undefined || upper !== undefined)
		parts.push(`Primary limit: ${describeLimit(spec)}`);
	if (mask)
		parts.push(
			`Forbidden on CH${channel}: ${quantity(mask.startUs, "µs")} to ${quantity(mask.endUs, "µs")}, ${quantity(mask.minV, "V")} to ${quantity(mask.maxV, "V")}`,
		);
	if (comparison)
		parts.push(
			`CH${comparison.input} vs saved CH${comparison.reference} ${comparison.envelope ? `(${comparison.envelope.length}-point envelope)` : `±${quantity(comparison.tolerance, "V")}`} · ${comparison.alignment} · shift ${quantity(comparison.shiftUs, "µs")}`,
		);
	if (settings)
		parts.push(
			`Source setup: ${describeInputs(settings).join(" · ")} · ${describe(settings)}`,
		);
	return parts.join(" · ");
}

function describeLimit({
	channel,
	reference,
	metric: [key, title, unit],
	lower,
	upper,
}: MeasurementLimit) {
	const paired = key === "phase" || key === "delay";
	return `CH${channel} ${title}${paired ? ` vs CH${reference}` : ""}: ${lower === undefined ? "−∞" : quantity(lower, unit)} to ${upper === undefined ? "∞" : quantity(upper, unit)}`;
}

export function inspectionPanel(
	root: HTMLElement,
	deck: ReturnType<typeof playback>,
	draft: (options?: { limitsOnly?: boolean }) => Inspection,
	baseline: () => SavedComparison | undefined,
	run: (
		inspection: LiveInspection,
		bytes: number,
		seconds: number,
	) => Promise<void>,
) {
	const panel = document.createElement("div");
	panel.className = "inspection";
	panel.innerHTML = `<strong>Reusable test</strong>
 <p class="lab-note">Freeze test replaces the saved test with the current gate and primary checks. Loading a test leaves hardware settings unchanged.</p>
 <div class="lab-toolbar"><label><input type="checkbox" data-lab="test-compare"> Include Compare check</label>
 <button data-lab="test-freeze">Freeze test</button><button data-lab="test-load">Load test</button><input type="file" accept=".json,application/json" hidden>
 <button data-lab="test-save">Save test</button><button data-lab="test-restore">Use recorded test</button></div>
 <p class="lab-note" data-lab="test-rule"></p>
 <div class="lab-toolbar"><button type="button" data-lab="test-add-limit" aria-describedby="test-limit-hint">Add current limits</button></div>
 <p class="lab-note" id="test-limit-hint">After freezing or loading a test, change the input, metric and limits above, then add them. The primary checks and up to ${maxExtraLimits} extra limits all use the frozen gate.</p>
 <ul data-lab="test-extra-limits" aria-label="Extra measurement limits" hidden></ul>
 <div class="lab-toolbar"><button data-lab="test-replay">Test history</button>
 <label>Max frames <input type="number" min="1" value="100" required data-lab="test-count"></label>
 <label>Max seconds <input type="number" min="1" max="86400" value="60" required data-lab="test-duration"></label>
 <button data-lab="test-run">Run live test</button></div>
 <p class="lab-note" data-lab="test-budget"></p>
 <div class="lab-toolbar"><button data-lab="test-first">First failure</button><button data-lab="test-results">Save test CSV</button><output data-lab="test-summary"></output></div>
 <p class="lab-note" data-lab="test-status" role="status"></p>
 <div class="lab-toolbar">
 <button data-lab="test-save-live">Save live verdicts</button>
 <button data-lab="test-load-live">Load live verdicts</button>
 <input type="file" data-lab="test-live-file" accept=".json,application/json" hidden>
 <button data-lab="test-verify">Compare live vs replay</button></div>
 <p class="lab-note" data-lab="test-live-source">For offline comparison, open the test recording, choose Use recorded test and load its live verdicts.</p>
 <output class="lab-note" data-lab="test-verdict-comparison"></output>`;
	root.append(panel);
	const node = <T extends HTMLElement = HTMLElement>(key: string) =>
		panel.querySelector(`[data-lab="test-${key}"]`) as T;
	const button = (key: string) => node<HTMLButtonElement>(key);
	const freeze = button("freeze"),
		save = button("save"),
		load = button("load"),
		restore = button("restore"),
		replay = button("replay"),
		live = button("run"),
		first = button("first"),
		results = button("results"),
		addLimit = button("add-limit"),
		verify = button("verify"),
		saveLive = button("save-live"),
		loadLive = button("load-live");
	const count = node<HTMLInputElement>("count"),
		duration = node<HTMLInputElement>("duration"),
		include = node<HTMLInputElement>("compare"),
		file = panel.querySelector("input[type=file]") as HTMLInputElement,
		liveFile = node<HTMLInputElement>("live-file");
	const status = node("status"),
		summary = node("summary"),
		budget = node("budget"),
		rule = node("rule"),
		extraLimits = node("extra-limits"),
		liveSource = node("live-source"),
		verdictComparison = node("verdict-comparison");
	let test: Inspection | undefined,
		text = "",
		log: ReturnType<typeof inspectionLog> | undefined;
	let revision: number | undefined,
		busy = false,
		available = false,
		bytes = 0,
		working = false,
		scanning = false,
		cancel = false;
	let evidence: { log: LiveVerdicts; fromFile: boolean } | undefined;
	let comparisonRevision: number | undefined;
	const ready = () => !busy && !working;
	function clearComparison() {
		comparisonRevision = undefined;
		verdictComparison.textContent = "";
		delete verdictComparison.dataset.state;
	}
	function setEvidence(next: typeof evidence) {
		evidence = next;
		clearComparison();
		liveSource.textContent = next
			? `${next.fromFile ? "Loaded live verdicts" : "Live verdicts from this tab"} · ${new Date(next.log.started).toISOString()} · ${next.log.frames.length} committed frames`
			: "For offline comparison, open the test recording, choose Use recorded test and load its live verdicts.";
	}
	function refresh() {
		const locked = !ready();
		freeze.disabled = include.disabled = load.disabled = locked;
		restore.hidden = !deck.recording?.hasInspection;
		restore.disabled = locked;
		save.disabled = !test || locked;
		addLimit.disabled =
			locked || !test || (test.extraLimits?.length ?? 0) >= maxExtraLimits;
		for (const remove of extraLimits.querySelectorAll("button"))
			remove.disabled = locked;
		replay.disabled = !scanning && (locked || !test);
		replay.textContent = scanning ? "Cancel scan" : "Test history";
		live.disabled = locked || !available || !test;
		count.disabled = duration.disabled = locked;
		loadLive.disabled = locked;
		saveLive.disabled = locked || !evidence || evidence.fromFile;
		verify.disabled =
			locked || !test || !evidence || !deck.recording?.hasInspection;
		const source = deck.historySource();
		if (comparisonRevision !== undefined && comparisonRevision !== source)
			clearComparison();
		const changed = revision !== undefined && revision !== source;
		if (changed && !working) {
			revision = undefined;
			summary.textContent = log ? `Previous history · ${log.summary()}` : "";
			status.textContent =
				"History changed. Test history to replace these results.";
		}
		first.disabled =
			locked ||
			log?.firstFailure === undefined ||
			revision === undefined ||
			changed;
		results.disabled = working || !log?.count;
	}
	function update(active: boolean, usb: boolean, settings: Settings) {
		busy = active;
		available = usb;
		bytes = captureLayout(settings).bytes;
		count.max = String(
			Math.min(auditLimit, Math.floor((archiveLimitMiB * MiB) / bytes)),
		);
		budget.textContent = `Live uses current settings. History saves up to ${Number(count.max).toLocaleString("en-US")} frames at this depth. Gaps between captures are unknown.`;
		refresh();
	}
	function install(json: string, parsed = parseInspection(json)) {
		test = parsed;
		text = json;
		log = undefined;
		revision = undefined;
		clearComparison();
		rule.textContent = describeTest(parsed);
		extraLimits.replaceChildren();
		const limits = parsed.extraLimits ?? [];
		extraLimits.hidden = !limits.length;
		for (const [index, limit] of limits.entries()) {
			const row = document.createElement("li");
			row.className = "lab-note";
			const label = describeLimit(limit);
			const remove = document.createElement("button");
			remove.type = "button";
			remove.dataset.lab = "test-remove-limit";
			remove.textContent = "Remove";
			remove.setAttribute("aria-label", `Remove limit: ${label}`);
			remove.onclick = async () => {
				await action(() => {
					const remaining = limits.filter((_, i) => index !== i);
					const next = {
						...parsed,
						extraLimits: remaining.length ? remaining : undefined,
					};
					install(serializeInspection(next), next);
				});
				if (!remove.isConnected) {
					const buttons = extraLimits.querySelectorAll("button");
					(buttons[Math.min(index, buttons.length - 1)] ?? addLimit).focus();
				}
			};
			row.append(`${label} `, remove);
			extraLimits.append(row);
		}
		summary.textContent = "";
		summary.dataset.result = "";
		status.textContent = "Test ready. Choose Test history or Run live test.";
	}
	async function action(work: () => void | Promise<void>) {
		if (!ready()) return;
		working = true;
		status.textContent = "";
		refresh();
		try {
			await work();
		} catch (error) {
			status.textContent =
				error instanceof Error ? error.message : String(error);
		} finally {
			scanning = working = false;
			refresh();
		}
	}
	function download(data: string, extension: "csv" | "json", kind = "test") {
		const link = document.createElement("a");
		const url = URL.createObjectURL(
			new Blob([data], {
				type: extension === "csv" ? "text/csv" : "application/json",
			}),
		);
		link.href = url;
		link.download = `hantek-${kind}-${Date.now()}.${extension}`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	freeze.onclick = () =>
		action(() => {
			const comparison = include.checked ? baseline() : undefined;
			if (include.checked && !comparison)
				throw Error(
					"Open Compare with a recorded reference and valid tolerance or envelope first.",
				);
			const { spec, settings } = draft();
			if (
				spec.lower === undefined &&
				spec.upper === undefined &&
				!spec.mask &&
				!comparison
			)
				throw Error("Enter a limit, enable a mask or include a comparison.");
			install(serializeInspection({ spec, settings, comparison }));
		});
	addLimit.onclick = () =>
		action(() => {
			if (!test) return;
			const { channel, reference, metric, lower, upper } = draft({
				limitsOnly: true,
			}).spec;
			if (lower === undefined && upper === undefined)
				throw Error("Enter a minimum, maximum or both before adding limits.");
			const limit = { channel, reference, metric, lower, upper };
			const next = {
				...test,
				extraLimits: [...(test.extraLimits ?? []), limit],
			};
			install(serializeInspection(next), next);
		});
	load.onclick = () => file.click();
	file.onchange = () => {
		const input = file.files?.[0];
		file.value = "";
		if (!input) return;
		void action(async () => {
			if (input.size > maxInspectionBytes) throw Error("Test file too large.");
			install(await input.text());
		});
	};
	restore.onclick = () =>
		action(async () => {
			const id = deck.diskId;
			if (!id) return;
			const json = await readInspection(id);
			if (id === deck.diskId) install(json);
		});
	save.onclick = () => download(text, "json");
	results.onclick = () => {
		if (log) download(log.csv(), "csv");
	};
	first.onclick = () =>
		action(async () => {
			const index = log?.firstFailure;
			if (
				index === undefined ||
				revision === undefined ||
				!(await deck.inspect(index, revision))
			)
				throw Error(
					"History changed. Replay the test recording and test history again.",
				);
			status.textContent = `First failure at record ${index + 1}: ${log?.firstDisplayReason}.`;
		});
	loadLive.onclick = () => liveFile.click();
	liveFile.onchange = () => {
		const input = liveFile.files?.[0];
		liveFile.value = "";
		if (!input) return;
		void action(async () => {
			setEvidence(undefined);
			if (input.size > maxLiveVerdictsBytes)
				throw Error("Live verdicts file too large.");
			setEvidence({
				log: parseLiveVerdicts(await input.text()),
				fromFile: true,
			});
		});
	};
	saveLive.onclick = () => {
		if (evidence && !evidence.fromFile)
			download(JSON.stringify(evidence.log), "json", "live-verdicts");
	};
	function publish(next: ReturnType<typeof inspectionLog>) {
		log = next;
		revision = deck.historySource();
		summary.textContent = next.summary();
		summary.dataset.result = next.firstFailure !== undefined ? "fail" : "";
	}
	async function scan(
		inspection: Inspection,
		mode: "replay" | "verify" | "live" = "replay",
	) {
		clearComparison();
		scanning = true;
		cancel = false;
		refresh();
		const source = deck.historySource();
		const recording = deck.recording;
		const baseline = evidence;
		let compare: ReturnType<typeof compareLiveVerdicts> | undefined;
		if (mode !== "replay") {
			if (!baseline || !recording?.hasInspection)
				throw Error(
					"Open the test recording and load its live verdicts first.",
				);
			status.textContent = "Reading the recorded test…";
			try {
				const recorded = await readInspection(recording.id);
				if (!cancel && source === deck.historySource())
					compare = compareLiveVerdicts(
						baseline.log,
						text,
						recorded,
						recording,
					);
			} catch (error) {
				if (!cancel && source === deck.historySource()) {
					comparisonRevision = source;
					verdictComparison.dataset.state = "unverified";
					verdictComparison.textContent = `Not verified · ${error instanceof Error ? error.message : String(error)}`;
					status.textContent = "";
					return;
				}
			}
			if (!compare) throw Error("Comparison cancelled or history changed.");
		}
		const next = inspectionLog(inspection);
		const complete = await deck.visitHistory(
			(frame) => {
				if (cancel) return false;
				const verdict = next.visit(frame);
				compare?.visit(frame, verdict);
				return true;
			},
			(n) => {
				status.textContent = `${compare ? "Comparing" : "Checking"} frame ${n}…`;
			},
		);
		if (cancel || !complete || source !== deck.historySource())
			throw Error(
				"Scan cancelled or history changed. Previous test log retained.",
			);
		if (compare) {
			const { state, detail } = compare.result();
			comparisonRevision = source;
			verdictComparison.dataset.state = state;
			const label =
				state === "agree"
					? "Agreement"
					: state === "different"
						? "Difference"
						: "Not verified";
			const from = baseline?.fromFile
				? "Loaded live verdicts"
				: "Committed live verdicts";
			verdictComparison.textContent = `${label} · ${from} vs recording replay. ${detail}`;
		}
		if (mode !== "live") publish(next);
		status.textContent =
			recording?.complete === false
				? "Unfinished recording. Results cover committed frames only."
				: compare
					? "Compared recorded frames only. Gaps between captures are unknown."
					: "Checked retained frames only.";
	}
	replay.onclick = () => {
		if (scanning) cancel = true;
		else void action(() => test && scan(test));
	};
	verify.onclick = () => action(() => test && scan(test, "verify"));
	live.onclick = () =>
		action(async () => {
			if (!test || !count.reportValidity() || !duration.reportValidity())
				return;
			const next = inspectionLog(test);
			const frames: FrameVerdict[] = [];
			setEvidence(undefined);
			revision = undefined;
			log = undefined;
			summary.textContent = "";
			summary.dataset.result = "";
			status.textContent = "Waiting for committed frames…";
			const session: LiveInspection = {
				text,
				committed(frame) {
					const result = next.visit(frame);
					const source = frame.acquisition;
					if (source)
						frames.push({
							...result,
							sequence: source.sequence,
							time: source.usbCompletedMs,
						});
					if (next.count === 1 || next.count % 10 === 0)
						summary.textContent = `Testing · ${next.count} committed${next.firstFailure === undefined ? "" : ` · First failure #${next.firstFailure + 1}`}`;
					return result;
				},
			};
			await run(session, bytes * count.valueAsNumber, duration.valueAsNumber);
			publish(next);
			if (!next.count)
				status.textContent = "No frames committed. Check acquisition status.";
			else if (!session.recordingId || session.recordingId !== deck.diskId) {
				revision = undefined;
				status.textContent =
					"Test interrupted or recording unavailable. Results cover committed frames only. Reopen History to inspect them.";
			} else {
				const recording = deck.recording;
				if (!recording?.complete || recording.count !== frames.length) {
					status.textContent =
						"Live verdict comparison unavailable: the committed log does not cover a complete recording.";
					return;
				}
				setEvidence({
					log: liveVerdicts(session.text, recording.started, frames),
					fromFile: false,
				});
				await scan(test, "live");
			}
		});
	refresh();
	return {
		update,
		snapshot: () => (test ? text : undefined),
		restore(json: string) {
			install(json);
			refresh();
		},
		ready,
	};
}
