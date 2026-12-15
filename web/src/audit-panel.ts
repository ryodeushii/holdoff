import { type AuditSpec, auditReport, type VisitHistory } from "./audit.ts";
import { metrics } from "./lab-data.ts";

export function auditPanel(
	root: HTMLElement,
	context: () => Omit<AuditSpec, "metric" | "lower" | "upper">,
	download: (csv: string) => void,
) {
	const controls = document.createElement("div");
	controls.innerHTML = `
 <p class="lab-note">Check all retained frames or the open recording, not just displayed frames. Use the current input and time gate. Enter inclusive limits or enable the forbidden mask above.</p>
 <div class="lab-toolbar">
 <label>Metric <select>${metrics.map(([key, title, unit]) => `<option value="${key}" ${key === "period" ? "selected" : ""}>${title} (${unit})</option>`).join("")}</select></label>
 <label>Minimum <input type="number" step="any" placeholder="No lower limit"></label>
 <label>Maximum <input type="number" step="any" placeholder="No upper limit"></label>
 <button type="button" data-lab="check">Check history</button>
 <button type="button" data-lab="audit-csv" disabled>Save results CSV</button></div><p class="lab-note" role="status"></p>`;
	root.append(controls);
	const metric = controls.querySelector("select") as HTMLSelectElement;
	const [min, max] = controls.querySelectorAll("input");
	const [run, save] = controls.querySelectorAll("button");
	const status = controls.querySelector("[role=status]") as HTMLElement;
	let scan: VisitHistory | undefined,
		serial = 0,
		running = false;
	function reset() {
		running = false;
		serial++;
		run.textContent = "Check history";
		save.disabled = true;
		save.onclick = null;
		status.textContent = "";
	}
	controls.oninput = reset;
	metric.onchange = () => {
		min.value = max.value = "";
		reset();
	};
	run.onclick = async () => {
		if (!scan) return;
		const cancel = running;
		reset();
		if (cancel) {
			status.textContent = "Cancelled. No verdict.";
			return;
		}
		const id = serial;
		try {
			const spec: AuditSpec = {
				...context(),
				metric: metrics[metric.selectedIndex],
				lower: min.value ? min.valueAsNumber : undefined,
				upper: max.value ? max.valueAsNumber : undefined,
			};
			if (
				!min.validity.valid ||
				!max.validity.valid ||
				min.valueAsNumber > max.valueAsNumber
			)
				throw Error("Use numeric limits with minimum ≤ maximum.");
			if (!min.value && !max.value && !spec.mask)
				throw Error("Enter at least one limit or enable a valid mask.");
			const report = auditReport(spec);
			running = true;
			run.textContent = "Cancel";
			const complete = await scan(
				(frame) => {
					if (id !== serial) return false;
					report.visit(frame);
					return true;
				},
				(count) => {
					if (id === serial) status.textContent = `Checking frame ${count}…`;
				},
			);
			if (id !== serial) return;
			if (!complete) {
				status.textContent = "History changed. No verdict.";
				return;
			}
			const limits =
				min.value || max.value
					? `${spec.metric[1]} ${min.value || "−∞"} to ${max.value || "∞"} ${spec.metric[2]}`
					: "";
			status.textContent = `${report.summary()} · CH${spec.channel} · ${spec.startUs}–${spec.endUs} µs · ${limits}${spec.mask ? " · mask enabled" : ""}`;
			save.disabled = false;
			save.onclick = () => download(report.csv());
		} catch (error) {
			if (id === serial)
				status.textContent =
					error instanceof Error ? error.message : String(error);
		} finally {
			if (id === serial) {
				running = false;
				run.textContent = "Check history";
			}
		}
	};
	return {
		reset,
		bind(visit: VisitHistory) {
			scan = visit;
		},
	};
}
