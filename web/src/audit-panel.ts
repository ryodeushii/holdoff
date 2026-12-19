import { type AuditSpec, auditReport, type VisitHistory } from "./audit.ts";
import { recordingTrend } from "./audit-trend.ts";
import { showRecordingTrend } from "./audit-trend-panel.ts";
import { metrics } from "./lab-data.ts";
import { quantity } from "./units.ts";

type AuditHistory = {
	visitHistory: VisitHistory;
	historySource: () => number;
	inspect: (index: number, source: number) => Promise<boolean>;
	unfinished: () => boolean;
};

export function auditPanel(
	root: HTMLElement,
	context: (
		validateMask: boolean,
	) => Omit<AuditSpec, "metric" | "lower" | "upper">,
	download: (csv: string) => void,
) {
	const controls = document.createElement("div");
	controls.innerHTML = `
 <p class="lab-note">Scan all retained frames using the current input and time gate. To include a verdict, enter inclusive limits or enable the forbidden mask above, then choose Check history.</p>
 <div class="lab-toolbar">
 <label>Metric <select>${metrics.map(([key, title, unit]) => `<option value="${key}" ${key === "period" ? "selected" : ""}>${title} (${unit})</option>`).join("")}</select></label>
 <label>Minimum <input type="number" step="any" placeholder="No lower limit"></label>
 <label>Maximum <input type="number" step="any" placeholder="No upper limit"></label>
 <button type="button" data-lab="scan-trend">Scan trend</button>
 <button type="button" data-lab="check">Check history</button>
 <button type="button" data-lab="audit-csv" disabled>Save results CSV</button></div><p class="lab-note" role="status"></p>`;
	const plot = document.createElement("div");
	plot.className = "lab-audit-trend";
	const navigation = document.createElement("p");
	navigation.className = "lab-note";
	navigation.setAttribute("role", "status");
	root.append(controls, plot, navigation);
	const metric = controls.querySelector("select") as HTMLSelectElement;
	const [min, max] = controls.querySelectorAll("input");
	const [scan, check, save] = controls.querySelectorAll("button");
	const status = controls.querySelector("[role=status]") as HTMLElement;
	let history: AuditHistory | undefined;
	let serial = 0;
	let source: number | undefined;
	let running = false;
	function idle() {
		running = false;
		scan.textContent = "Scan trend";
		check.textContent = "Check history";
		scan.disabled = check.disabled = false;
	}
	function reset() {
		idle();
		serial++;
		source = undefined;
		plot.replaceChildren();
		navigation.textContent = "";
		save.disabled = true;
		save.onclick = null;
		status.textContent = "";
	}
	controls.oninput = reset;
	metric.onchange = () => {
		min.value = max.value = "";
		reset();
	};
	function draft({
		checkLimits = true,
		validateMask = checkLimits,
	}: {
		checkLimits?: boolean;
		validateMask?: boolean;
	} = {}): AuditSpec {
		if (
			checkLimits &&
			(!min.validity.valid ||
				!max.validity.valid ||
				min.valueAsNumber > max.valueAsNumber)
		)
			throw Error("Use numeric limits with minimum ≤ maximum.");
		return {
			...context(validateMask),
			metric: metrics[metric.selectedIndex],
			lower: checkLimits && min.value ? min.valueAsNumber : undefined,
			upper: checkLimits && max.value ? max.valueAsNumber : undefined,
		};
	}
	async function run(checkLimits: boolean) {
		if (!history) return;
		const deck = history;
		const cancel = running;
		reset();
		if (cancel) {
			status.textContent = "Cancelled. No results.";
			return;
		}
		const id = serial;
		const revision = deck.historySource();
		source = revision;
		try {
			const spec = draft({ checkLimits });
			if (checkLimits && !min.value && !max.value && !spec.mask)
				throw Error("Enter at least one limit or enable a valid mask.");
			const report = checkLimits ? auditReport(spec) : undefined;
			const trend = recordingTrend(spec);
			running = true;
			(checkLimits ? check : scan).textContent = "Cancel";
			(checkLimits ? scan : check).disabled = true;
			const complete = await deck.visitHistory(
				(frame, index, skipped) => {
					if (id !== serial) return false;
					const estimate = trend.visit(frame, index, skipped);
					report?.visit(frame, estimate);
					return true;
				},
				(count) => {
					if (id === serial) status.textContent = `Scanning frame ${count}…`;
				},
			);
			if (id !== serial) return;
			if (!complete || revision !== deck.historySource()) {
				status.textContent = "History changed. No results.";
				return;
			}
			const result = trend.result();
			if (!result.points.length) {
				status.textContent = "No retained frames.";
				return;
			}
			let openRequest = 0;
			showRecordingTrend(plot, result, spec, async (index) => {
				if (id !== serial || invalidateSource()) return;
				const request = ++openRequest;
				const opened = await deck.inspect(index, revision);
				if (id !== serial || request !== openRequest || invalidateSource())
					return;
				navigation.textContent = opened
					? `Opened retained frame #${index + 1}.`
					: `Could not open frame #${index + 1}. Stop acquisition and try again.`;
			});
			const coverage = deck.unfinished()
				? " · Unfinished recording; retained frames only."
				: "";
			if (report) {
				const limits =
					min.value || max.value
						? ` · ${spec.metric[1]} ${spec.lower === undefined ? "−∞" : quantity(spec.lower, spec.metric[2])} to ${spec.upper === undefined ? "∞" : quantity(spec.upper, spec.metric[2])}`
						: "";
				status.textContent = `${report.summary()} · CH${spec.channel} · ${quantity(spec.startUs, "µs")} to ${quantity(spec.endUs, "µs")}${limits}${spec.mask ? " · mask enabled" : ""}${coverage}`;
				save.disabled = false;
				save.onclick = () => {
					if (!invalidateSource()) download(report.csv());
				};
			} else {
				status.textContent = `Scanned ${result.points.length} retained frames${coverage || "."}`;
			}
		} catch (error) {
			if (id === serial)
				status.textContent =
					error instanceof Error ? error.message : String(error);
		} finally {
			if (id === serial) idle();
		}
	}
	function invalidateSource() {
		if (source === undefined || source === history?.historySource())
			return false;
		reset();
		status.textContent = "History changed. Scan again.";
		return true;
	}
	scan.onclick = () => run(false);
	check.onclick = () => run(true);
	return {
		reset,
		draft,
		frameChanged: invalidateSource,
		bind(deck: AuditHistory) {
			history = deck;
		},
	};
}
