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
} from "./inspection.ts";
import type { playback } from "./playback.ts";
import type { SavedComparison } from "./record.ts";
import { captureLayout, type Settings } from "./settings.ts";

export type LiveInspection = {
	text: string;
	committed: ReturnType<typeof inspectionLog>["visit"];
	recordingId?: string;
};

function describeTest({ spec, comparison, settings }: Inspection) {
	const { channel, startUs, endUs, lower, upper, mask } = spec;
	const parts = [`Gate: ${startUs}–${endUs} µs (end excluded)`];
	if (lower !== undefined || upper !== undefined)
		parts.push(`Primary limit: ${describeLimit(spec)}`);
	if (mask)
		parts.push(
			`Forbidden on CH${channel}: ${mask.startUs}–${mask.endUs} µs, ${mask.minV} to ${mask.maxV} V`,
		);
	if (comparison)
		parts.push(
			`CH${comparison.input} vs saved CH${comparison.reference} ${comparison.envelope ? `(${comparison.envelope.length}-point envelope)` : `±${comparison.tolerance} V`} · ${comparison.alignment} · shift ${comparison.shiftUs} µs`,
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
	return `CH${channel} ${title}${paired ? ` vs CH${reference}` : ""}: ${lower ?? "−∞"} to ${upper ?? "∞"} ${unit}`;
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
 <p class="lab-note" data-lab="test-status" role="status"></p>`;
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
		addLimit = button("add-limit");
	const count = node<HTMLInputElement>("count"),
		duration = node<HTMLInputElement>("duration"),
		include = node<HTMLInputElement>("compare"),
		file = panel.querySelector("input[type=file]") as HTMLInputElement;
	const status = node("status"),
		summary = node("summary"),
		budget = node("budget"),
		rule = node("rule"),
		extraLimits = node("extra-limits");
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
	function refresh() {
		const locked = busy || working;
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
		const changed = revision !== undefined && revision !== deck.historySource();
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
		if (working || busy) return;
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
	function download(data: string, extension: "csv" | "json") {
		const link = document.createElement("a");
		const url = URL.createObjectURL(
			new Blob([data], {
				type: extension === "csv" ? "text/csv" : "application/json",
			}),
		);
		link.href = url;
		link.download = `hantek-test-${Date.now()}.${extension}`;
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
			status.textContent = `First failure at record ${index + 1}: ${log?.firstReason}.`;
		});
	function publish(next: ReturnType<typeof inspectionLog>) {
		log = next;
		revision = deck.historySource();
		summary.textContent = next.summary();
		summary.dataset.result = next.firstFailure !== undefined ? "fail" : "";
	}
	replay.onclick = () => {
		if (scanning) {
			cancel = true;
			return;
		}
		void action(async () => {
			if (!test) return;
			scanning = true;
			cancel = false;
			refresh();
			const next = inspectionLog(test);
			const complete = await deck.visitHistory(
				(frame) => {
					if (cancel) return false;
					next.visit(frame);
					return true;
				},
				(n) => {
					status.textContent = `Checking frame ${n}…`;
				},
			);
			if (cancel || !complete)
				throw Error(
					"Scan cancelled or history changed. Previous results retained.",
				);
			publish(next);
			status.textContent =
				deck.recording?.complete === false
					? "Unfinished recording. Results cover committed frames only."
					: "Checked retained frames only.";
		});
	};
	live.onclick = () =>
		action(async () => {
			if (!test || !count.reportValidity() || !duration.reportValidity())
				return;
			const next = inspectionLog(test);
			revision = undefined;
			log = undefined;
			summary.textContent = "";
			summary.dataset.result = "";
			status.textContent = "Waiting for committed frames…";
			const session: LiveInspection = {
				text,
				committed(frame) {
					const result = next.visit(frame);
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
			} else
				status.textContent =
					"Test recording open. Results cover committed frames only.";
		});
	refresh();
	return update;
}
