import { node } from "./dom.ts";
import type { playback } from "./playback.ts";
import type { Frame } from "./record.ts";
import { voltsPerCode } from "./settings.ts";
import {
	displayTransient,
	type Transient,
	type TransientSpec,
} from "./transient.ts";
import { evidencePlot } from "./transient-plot.ts";
import {
	characterization,
	summarize,
	transientCsv,
} from "./transient-report.ts";
import { stats } from "./transient-samples.ts";
import { quantity } from "./units.ts";
import { selectInterval, snapshot } from "./workspace.ts";

export function transientPanel(deck: ReturnType<typeof playback>) {
	const root = node("#transients");
	const scan = node<HTMLButtonElement>("#transient-scan"),
		save = node<HTMLButtonElement>("#transient-save"),
		pin = node<HTMLButtonElement>("#transient-pin");
	const margin = node<HTMLInputElement>("#debounce-margin"),
		list = node<HTMLSelectElement>("#transient-list");
	const status = node("#transient-status"),
		summary = node("#transient-summary"),
		held = node("#transient-held"),
		plot = node("#transient-plot");
	let spec: TransientSpec | undefined,
		frame: Frame | undefined,
		report: ReturnType<typeof characterization> | undefined;
	let revision = 0,
		scanning = false,
		source = -1,
		page = 0;
	const pageSize = 50;
	const pick = node<HTMLButtonElement>("#transient-target");
	pick.onclick = () => {
		if (!frame || spec?.kind !== "settling") return;
		const gate = snapshot().region;
		if (!gate || gate.end - gate.start < 2) {
			status.textContent =
				"Select at least two stable samples on the waveform.";
			return;
		}
		if (spec.percent) {
			status.textContent =
				"Choose a voltage tolerance to check the selected level before using it as a fixed target.";
			return;
		}
		const { min, max, mean } = stats(
			frame.values[frame.channels.indexOf(spec.channel)],
			gate.start,
			gate.end,
		);
		if (
			!Number.isFinite(mean) ||
			max - mean > spec.tolerance ||
			mean - min > spec.tolerance
		) {
			status.textContent =
				"The selection has missing samples or exceeds the voltage tolerance.";
			return;
		}
		node<HTMLInputElement>("#event-target").valueAsNumber = mean;
		const estimate = node<HTMLSelectElement>("#event-estimate");
		estimate.value = "fixed";
		estimate.dispatchEvent(new Event("change", { bubbles: true }));
		const settings = frame.acquisition?.settings;
		const resolution = settings && voltsPerCode(settings, spec.channel - 1);
		status.textContent = `Fixed target ${quantity(mean, "V", { resolution })} from samples [${gate.start}, ${gate.end}).`;
	};
	const back = node<HTMLButtonElement>("#transient-back"),
		more = node<HTMLButtonElement>("#transient-more");
	function clear() {
		revision++;
		if (scanning) deck.pause();
		scanning = false;
		scan.textContent = "Analyze history";
		report = undefined;
		summary.textContent = status.textContent = "";
		list.replaceChildren();
		node("#transition-picker").hidden = true;
		plot.replaceChildren();
		save.disabled = pin.disabled = true;
	}
	function summaries() {
		if (!report) return;
		const digital = report.spec.kind === "bounce";
		const us = report.rows[0]?.us;
		const resolution = report.rows.every((row) => row.us === us)
			? us
			: undefined;
		const time = (value: number) => quantity(value, "µs", { resolution });
		summary.replaceChildren();
		for (const row of summarize(report.rows)) {
			const line = document.createElement("div");
			const parts = [
				`${row.label} · ${row.count} resolved`,
				`${row.failed} failed`,
				`${row.incomplete} incomplete`,
			];
			if (row.excluded) parts.push(`${row.excluded} pulses filtered`);
			if (
				row.worst !== undefined &&
				row.median !== undefined &&
				row.p95 !== undefined
			) {
				parts.push(
					`Median ${time(row.median)}`,
					`P95 ${time(row.p95)}`,
					`Worst ${time(row.worst)}`,
				);
				if (digital) {
					parts.push(`Max ${row.maxReversals} reversals`);
					if (margin.valueAsNumber >= 0)
						parts.push(
							`Debounce estimate ${time(row.worst + margin.valueAsNumber)} (worst + ${quantity(margin.valueAsNumber, "µs")}, not guaranteed)`,
						);
				}
			}
			line.textContent = parts.join(" · ");
			summary.append(line);
		}
	}
	margin.oninput = summaries;
	pin.onclick = () => {
		if (!report) return;
		held.textContent = `Saved comparison · ${report.rows[0].name} · ${displayTransient(report.spec)} · limit ${quantity(report.spec.maxUs, "µs")}`;
		held.append(summary.cloneNode(true));
		held.lastElementChild?.removeAttribute("id");
		node("#held-comparison").hidden = false;
	};
	node("#transient-dismiss").onclick = () => {
		held.replaceChildren();
		node("#held-comparison").hidden = true;
	};
	function options() {
		if (!report) return;
		const first = page * pageSize;
		list.replaceChildren(
			new Option(
				`Inspect events ${first + 1}–${Math.min(first + pageSize, report.rows.length)} of ${report.rows.length}`,
				"",
			),
		);
		for (
			let i = first;
			i < Math.min(first + pageSize, report.rows.length);
			i++
		) {
			const row = report.rows[i];
			list.add(
				new Option(
					`${i + 1} · ${row.label} · ${row.status}${row.elapsed === undefined ? "" : ` · ${quantity(row.elapsed, "µs", { resolution: row.us })}`} · ${row.name} @ ${quantity(row.event.start * row.us, "µs", { resolution: row.us })}`,
					String(i),
				),
			);
		}
		back.disabled = !page;
		more.disabled = first + pageSize >= report.rows.length;
		node("#transition-picker").hidden = false;
	}
	back.onclick = () => {
		page--;
		options();
	};
	more.onclick = () => {
		page++;
		options();
	};
	function show(input: Frame, c: TransientSpec, event: Transient) {
		evidencePlot(plot, input, c, event);
		plot.scrollIntoView({ block: "nearest" });
	}
	list.onchange = async () => {
		if (!report || !list.value) return;
		const item = report.rows[Number(list.value)],
			id = revision;
		if (source !== deck.historySource()) return clear();
		const selected = await deck.inspect(item.index);
		if (!selected || !frame || id !== revision || !report) return;
		selectInterval(item.event.start, item.event.end);
		show(frame, report.spec, item.event);
	};
	scan.onclick = async () => {
		const cancel = scanning;
		clear();
		if (cancel || !spec) return;
		const id = revision;
		scanning = true;
		scan.textContent = "Cancel scan";
		const next = characterization(spec);
		source = deck.historySource();
		try {
			const complete = await deck.visitHistory(next.add, (n) => {
				status.textContent = `Checking ${n} frames…`;
			});
			if (id !== revision) return;
			if (!complete) {
				status.textContent = "Scan interrupted. No partial statistics.";
				return;
			}
			report = next;
			status.textContent = `${next.frames} ${next.frames === 1 ? "frame" : "frames"} · ${next.rows.length} observations · Includes incomplete events`;
			if (!next.rows.length) {
				status.textContent += " · Check thresholds and capture length.";
				return;
			}
			summaries();
			page = 0;
			options();
			save.disabled = pin.disabled = false;
		} catch (error) {
			if (id === revision)
				status.textContent =
					error instanceof Error ? error.message : String(error);
		} finally {
			if (id === revision) {
				scanning = false;
				scan.textContent = "Analyze history";
				status.scrollIntoView({ block: "nearest" });
			}
		}
	};
	save.onclick = () => {
		if (!report) return;
		const a = document.createElement("a");
		a.download = `hantek-${report.spec.kind}.csv`;
		a.href = URL.createObjectURL(
			new Blob([transientCsv(report)], { type: "text/csv;charset=utf-8" }),
		);
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	};
	return {
		show,
		clear,
		update(
			c: TransientSpec | undefined,
			current: Frame | undefined,
			ready: boolean,
		) {
			root.hidden = !c;
			spec = c;
			if (current !== frame) {
				plot.replaceChildren();
				list.value = "";
				frame = current;
			}
			if ((report || scanning) && source !== deck.historySource()) clear();
			node("#margin-control").hidden = c?.kind !== "bounce";
			scan.disabled = !ready;
			pick.hidden = c?.kind !== "settling";
			pick.disabled = !ready;
			list.disabled = !ready;
		},
	};
}
