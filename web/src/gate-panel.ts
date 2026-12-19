import {
	type GateResult,
	type GateTraces,
	gateMetrics,
	gatesCsv,
	type MeasurementGate,
	measureGate,
} from "./gate-data.ts";
import { GateStats, gateHistoryLimit } from "./gate-stats.ts";
import { captureContext } from "./lab-data.ts";
import type { Frame } from "./record.ts";
import { voltsPerCode } from "./settings.ts";
import { quantity } from "./units.ts";
import "./gate-panel.css";

function readingOptions(result: GateResult, frame: Frame) {
	const { unit, gate } = result;
	const settings = frame.acquisition?.settings;
	const resolution =
		unit === "µs"
			? frame.us
			: unit === "V" && settings && typeof gate.channel === "number"
				? voltsPerCode(settings, gate.channel - 1)
				: undefined;
	return { digits: unit === "%" ? 3 : 4, resolution };
}
const pageSize = 24;
const maxGates = 8;
type Source = { frame: Frame; channel: number; start: number; end: number };
type PinnedGate = { gate: MeasurementGate; stats: GateStats };

export function gatePanel(
	panel: HTMLDetailsElement,
	select: (start: number, end: number) => void,
	plot: (host: HTMLElement, values: number[], unit: string) => void,
	download: (csv: string) => void,
) {
	panel.innerHTML = `<summary>Pinned measurements · Cycle evidence<span></span></summary>
 <div class="lab-toolbar">
 <label>Trace <select data-lab="pin-trace" disabled><option value="raw">Raw input above</option></select></label>
 <label>Metric <select data-lab="pin-metric">${Object.entries(gateMetrics)
		.map(([key, name]) => `<option value="${key}">${name}</option>`)
		.join("")}</select></label>
 <button type="button" data-lab="pin-range" disabled>Pin range</button><button type="button" data-lab="gates-csv" disabled>Export gates CSV</button></div>
 <p class="lab-note">Each gate keeps its own trace and sample range as frames change. The end sample is excluded.</p>
 <div class="gate-list"></div>
 <div class="gate-detail" hidden>
 <button type="button" data-lab="gate-extremum" hidden></button>
 <section class="gate-frame-stats" aria-label="Displayed-frame statistics">
 <div class="lab-toolbar"><strong>Displayed-frame statistics</strong><button type="button" data-lab="gate-stats-reset">Reset frame stats</button></div>
 <p class="lab-note">One gate reading per displayed frame, up to ${gateHistoryLimit} frames. Only resolved readings contribute to statistics.</p>
 <p class="lab-note" data-lab="gate-stats-count"></p>
 <dl><div><dt>Min</dt><dd></dd></div><div><dt>Max</dt><dd></dd></div><div><dt>Mean</dt><dd></dd></div><div><dt>Population SD</dt><dd></dd></div></dl>
 </section>
 <div class="gate-cycle-evidence" hidden><figure><figcaption></figcaption><div></div></figure>
 <div><p class="lab-note"></p><div class="lab-toolbar"><label>Order <select data-lab="cycle-order"><option value="time">Record time</option><option value="min">Lowest first</option><option value="max">Highest first</option><option value="deviation">Farthest from cycle mean</option><option value="missing">Unresolved only</option></select></label>
 <button type="button" data-lab="cycles-back">Earlier</button><button type="button" data-lab="cycles-more">Later</button><span></span></div>
 <div class="gate-cycles"></div></div></div></div>`;
	const get = <T extends HTMLElement = HTMLElement>(s: string) =>
		panel.querySelector(s) as T;
	const pin = get<HTMLButtonElement>("[data-lab=pin-range]"),
		csv = get<HTMLButtonElement>("[data-lab=gates-csv]"),
		trace = get<HTMLSelectElement>("[data-lab=pin-trace]"),
		metric = get<HTMLSelectElement>("[data-lab=pin-metric]"),
		extremum = get<HTMLButtonElement>("[data-lab=gate-extremum]"),
		reset = get<HTMLButtonElement>("[data-lab=gate-stats-reset]");
	const count = get("summary span"),
		list = get(".gate-list"),
		detail = get(".gate-detail"),
		frameCount = get("[data-lab=gate-stats-count]"),
		frameReadings = panel.querySelectorAll(".gate-frame-stats dd"),
		cycleEvidence = get(".gate-cycle-evidence"),
		figure = get("figure"),
		chart = get("figure div"),
		caption = get("figcaption"),
		note = get(".gate-cycle-evidence p"),
		cycles = get(".gate-cycles");
	const order = get<HTMLSelectElement>("[data-lab=cycle-order]"),
		back = get<HTMLButtonElement>("[data-lab=cycles-back]"),
		more = get<HTMLButtonElement>("[data-lab=cycles-more]"),
		position = get(".gate-cycle-evidence .lab-toolbar span");
	let gates: PinnedGate[] = [],
		source: Source | undefined,
		traces: GateTraces | undefined,
		traceLabels = "",
		traceScope = "",
		rawScope = "",
		capture: string | undefined,
		results: GateResult[] = [],
		active = 0,
		offset = 0;
	let indices: number[] = [];
	function button(text: string, key: string, action: () => void) {
		const b = document.createElement("button");
		b.type = "button";
		b.textContent = text;
		b.dataset.lab = key;
		b.onclick = action;
		return b;
	}
	function page() {
		const result = results[active];
		if (!source) return;
		const options = readingOptions(result, source.frame);
		if (offset >= indices.length) offset = 0;
		const stop = Math.min(indices.length, offset + pageSize);
		position.textContent = indices.length
			? `${offset + 1}–${stop} of ${indices.length}`
			: "No matches";
		back.disabled = !offset;
		more.disabled = stop === indices.length;
		while (cycles.childElementCount > stop - offset)
			cycles.lastElementChild?.remove();
		for (let i = offset; i < stop; i++) {
			const slot = i - offset;
			const index = indices[i],
				row = result.rows[index];
			let b = cycles.children[slot];
			if (!b) {
				b = button("", "cycle-link", () => {
					const { start, end } = results[active].rows[indices[offset + slot]];
					select(start, end);
				});
				b.append(
					document.createElement("span"),
					document.createElement("span"),
				);
				cycles.append(b);
			}
			const [label, value] = b.children;
			const range = `#${index + 1} · [${row.start}, ${row.end})`;
			if (label.textContent !== range) label.textContent = range;
			const text =
				row.value === undefined
					? (row.reason ?? "Unresolved")
					: quantity(row.value, result.unit, options);
			if (value.textContent !== text) value.textContent = text;
		}
	}
	function sort() {
		const { rows, value } = results[active];
		const mode = order.value;
		indices = [];
		for (let i = 0; i < rows.length; i++)
			if (mode !== "missing" || rows[i].value === undefined) indices.push(i);
		if (mode !== "time" && mode !== "missing") {
			indices.sort((a, b) => {
				const x = rows[a].value,
					y = rows[b].value;
				if (x === undefined) return Number(y !== undefined);
				if (y === undefined) return -1;
				if (mode === "deviation" && value !== undefined)
					return Math.abs(y - value) - Math.abs(x - value);
				return mode === "min" ? x - y : y - x;
			});
		}
		page();
	}
	function frameStatistics(result: GateResult, frame: Frame) {
		const { total, resolved, min, max, mean, deviation } =
			gates[active].stats.summary();
		frameCount.textContent = total
			? `${resolved} resolved · ${total - resolved} unresolved`
			: "No new displayed frames since reset.";
		reset.disabled = !total;
		const options = readingOptions(result, frame);
		for (const [i, value] of [min, max, mean, deviation].entries())
			frameReadings[i].textContent = quantity(
				value ?? NaN,
				result.unit,
				options,
			);
	}
	function evidence() {
		const result = results[active];
		detail.hidden = !result;
		if (!result || !source) return;
		frameStatistics(result, source.frame);
		extremum.hidden = result.sample === undefined;
		if (result.sample !== undefined)
			extremum.textContent = `Locate sample ${result.sample} in this frame`;
		cycleEvidence.hidden = !result.rows.length;
		if (cycleEvidence.hidden) return;
		const values: number[] = [];
		for (const row of result.rows)
			if (row.value !== undefined) values.push(row.value);
		figure.hidden = !values.length;
		caption.textContent = `${result.label} · ${gateMetrics[result.gate.metric]} per cycle`;
		if (values.length) plot(chart, values, result.unit);
		note.textContent = `${values.length} resolved · ${result.rows.length - values.length} unresolved cycles in this frame. Select an interval to locate its samples.`;
		sort();
	}
	function measure(frame: Frame, { gate, stats }: PinnedGate) {
		const result = measureGate(frame, gate, traces);
		let scope = rawScope;
		if (typeof gate.channel === "string") {
			const index = traces?.labels.indexOf(gate.channel) ?? -1;
			scope = JSON.stringify([rawScope, traces?.context, traces?.units[index]]);
		}
		stats.add(frame.raw ?? frame, scope, result.value, capture);
		return result;
	}
	function render() {
		count.textContent = gates.length ? `${gates.length}/${maxGates}` : "";
		trace.disabled = !source;
		pin.disabled = !source || gates.length >= maxGates;
		csv.disabled = !source || !gates.length;
		if (!panel.open || !source) return;
		const { frame } = source;
		while (list.childElementCount > results.length)
			list.lastElementChild?.remove();
		const time = (sample: number) =>
			quantity(sample * frame.us, "µs", { resolution: frame.us });
		results.forEach((result, i) => {
			const { gate, value, valid, reason, label } = result;
			let row = list.children[i];
			if (!row) {
				row = document.createElement("div");
				list.append(row);
				row.append(
					button("", "gate-focus", () => {
						active = i;
						offset = 0;
						order.value = "time";
						highlight();
						evidence();
						const { start, end } = gates[i].gate;
						select(start, end);
					}),
					document.createElement("span"),
					document.createElement("small"),
					button("Remove", "gate-remove", () => {
						gates.splice(i, 1);
						results.splice(i, 1);
						if (active > i || active >= gates.length)
							active = Math.max(0, active - 1);
						offset = 0;
						render();
					}),
				);
			}
			const [link, valueLabel, coverage, remove] = row.children;
			const title = `${label} · ${gateMetrics[gate.metric]} · [${gate.start}, ${gate.end})`;
			if (link.textContent !== title) {
				link.textContent = title;
				remove.setAttribute("aria-label", `Remove ${title}`);
			}
			valueLabel.textContent = quantity(
				value ?? NaN,
				result.unit,
				readingOptions(result, frame),
			);
			coverage.textContent =
				reason ??
				`${time(gate.start)} to ${time(gate.end)} · ${valid}/${gate.end - gate.start} samples`;
		});
		highlight();
		evidence();
	}
	function highlight() {
		for (const [i, row] of Array.from(list.children).entries())
			row.firstElementChild?.setAttribute("aria-pressed", String(i === active));
	}
	pin.onclick = () => {
		if (!source) return;
		const { frame, channel, start, end } = source;
		const pinned = {
			gate: {
				channel: trace.value === "raw" ? channel : trace.value,
				start,
				end,
				metric: metric.value as MeasurementGate["metric"],
			},
			stats: new GateStats(),
		};
		gates.push(pinned);
		results.push(measure(frame, pinned));
		active = gates.length - 1;
		offset = 0;
		order.value = "time";
		render();
	};
	csv.onclick = () => {
		if (source) download(gatesCsv(results, source.frame.us));
	};
	extremum.onclick = () => {
		const sample = results[active]?.sample;
		if (sample !== undefined) select(sample, sample + 1);
	};
	reset.onclick = () => {
		if (!source) return;
		gates[active].stats.reset(source.frame.raw ?? source.frame, capture);
		frameStatistics(results[active], source.frame);
	};
	order.onchange = () => {
		offset = 0;
		cycles.scrollTop = 0;
		sort();
	};
	back.onclick = () => {
		offset -= pageSize;
		cycles.scrollTop = 0;
		page();
	};
	more.onclick = () => {
		offset += pageSize;
		cycles.scrollTop = 0;
		page();
	};
	panel.ontoggle = () => {
		if (panel.open) render();
	};
	return {
		update(next: Source, nextTraces?: GateTraces) {
			const { frame, channel } = next;
			const newFrame = source?.frame !== frame;
			if (newFrame) {
				const { setup, time } = captureContext(frame);
				rawScope = JSON.stringify([
					setup,
					frame.channels,
					frame.ranges,
					frame.us,
					frame.values[0]?.length,
					Boolean(frame.raw),
				]);
				capture = time === undefined ? undefined : `${time}:${frame.name}`;
			}
			if (source?.channel !== channel)
				trace.options[0].text = `Raw CH${channel} (input above)`;
			source = next;
			traces = nextTraces;
			const labels = traces?.labels.join(",") ?? "";
			if (labels !== traceLabels) {
				const choice = trace.value;
				trace.length = 1;
				for (const label of traces?.labels ?? [])
					trace.add(
						new Option(
							label.startsWith("CH") ? `Display ${label}` : label,
							label,
						),
					);
				trace.value = traces?.labels.includes(choice) ? choice : "raw";
				traceLabels = labels;
			}
			const scope = JSON.stringify([
				traceLabels,
				traces?.context,
				traces?.units,
			]);
			if (newFrame || traceScope !== scope) {
				traceScope = scope;
				if (gates.length)
					results = gates.map((pinned) => measure(frame, pinned));
				render();
			}
		},
		restore(saved: MeasurementGate[] = []) {
			source = traces = undefined;
			trace.length = 1;
			trace.options[0].text = "Raw input above";
			trace.value = "raw";
			traceLabels = "";
			gates = saved.map((gate) => ({ gate, stats: new GateStats() }));
			results = [];
			indices = [];
			offset = active = 0;
			order.value = "time";
			list.replaceChildren();
			detail.hidden = true;
			panel.open = !!saved.length;
			render();
		},
		snapshot: () => (gates.length ? gates.map(({ gate }) => gate) : undefined),
	};
}
