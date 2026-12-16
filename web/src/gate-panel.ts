import {
	type GateResult,
	gatesCsv,
	type MeasurementGate,
	measureGate,
} from "./gate-data.ts";
import type { Frame } from "./record.ts";
import "./gate-panel.css";

const metrics = {
	period: ["Period", "µs"],
	duty: ["Positive duty", "%"],
	rms: ["RMS", "V"],
} as const;
const fmt = (n: number) => String(Number(n.toPrecision(7)));
const pageSize = 24;
type Source = { frame: Frame; channel: number; start: number; end: number };

export function gatePanel(
	panel: HTMLDetailsElement,
	select: (start: number, end: number) => void,
	plot: (host: HTMLElement, values: number[], unit: string) => void,
	download: (csv: string) => void,
) {
	panel.innerHTML = `<summary>Pinned measurements · Cycle evidence<span></span></summary>
 <div class="lab-toolbar"><label>Metric <select data-lab="pin-metric">${Object.entries(
		metrics,
 )
		.map(([key, [name]]) => `<option value="${key}">${name}</option>`)
		.join("")}</select></label>
 <button type="button" data-lab="pin-range" disabled>Pin range</button><button type="button" data-lab="gates-csv" disabled>Export gates CSV</button></div>
 <p class="lab-note">Pin the input and range shown above. Each gate follows the same samples in each new frame, before display processing. End samples are excluded.</p>
 <div class="gate-list"></div>
 <div class="gate-detail" hidden><figure><figcaption></figcaption><div></div></figure>
 <div><p class="lab-note"></p><div class="lab-toolbar"><label>Order <select data-lab="cycle-order"><option value="time">Record time</option><option value="min">Lowest first</option><option value="max">Highest first</option><option value="missing">Unresolved only</option></select></label>
 <button type="button" data-lab="cycles-back">Earlier</button><button type="button" data-lab="cycles-more">Later</button><span></span></div>
 <div class="gate-cycles"></div></div></div>`;
	const get = <T extends HTMLElement = HTMLElement>(s: string) =>
		panel.querySelector(s) as T;
	const pin = get<HTMLButtonElement>("[data-lab=pin-range]"),
		csv = get<HTMLButtonElement>("[data-lab=gates-csv]"),
		metric = get<HTMLSelectElement>("[data-lab=pin-metric]");
	const count = get("summary span"),
		list = get(".gate-list"),
		detail = get(".gate-detail"),
		figure = get("figure"),
		chart = get("figure div"),
		caption = get("figcaption"),
		note = get(".gate-detail p"),
		cycles = get(".gate-cycles");
	const order = get<HTMLSelectElement>("[data-lab=cycle-order]"),
		back = get<HTMLButtonElement>("[data-lab=cycles-back]"),
		more = get<HTMLButtonElement>("[data-lab=cycles-more]"),
		position = get(".gate-detail span");
	let gates: MeasurementGate[] = [],
		source: Source | undefined,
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
		const unit = metrics[result.gate.metric][1];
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
					: `${fmt(row.value)} ${unit}`;
			if (value.textContent !== text) value.textContent = text;
		}
	}
	function sort() {
		const rows = results[active].rows;
		indices = [];
		for (let i = 0; i < rows.length; i++)
			if (order.value !== "missing" || rows[i].value === undefined)
				indices.push(i);
		if (order.value === "min" || order.value === "max") {
			const sign = order.value === "min" ? 1 : -1;
			indices.sort((a, b) => {
				const x = rows[a].value,
					y = rows[b].value;
				return x === undefined
					? Number(y !== undefined)
					: y === undefined
						? -1
						: sign * (x - y);
			});
		}
		page();
	}
	function evidence() {
		const result = results[active];
		detail.hidden = !result?.rows.length;
		if (detail.hidden) return;
		const [name, unit] = metrics[result.gate.metric];
		const values: number[] = [];
		for (const row of result.rows)
			if (row.value !== undefined) values.push(row.value);
		figure.hidden = !values.length;
		caption.textContent = `CH${result.gate.channel} · ${name} per cycle`;
		if (values.length) plot(chart, values, unit);
		note.textContent = `${values.length} resolved · ${result.rows.length - values.length} unresolved · Select an interval to locate its samples.`;
		sort();
	}
	function render() {
		count.textContent = gates.length ? `${gates.length}/8` : "";
		pin.disabled = !source || gates.length >= 8;
		csv.disabled = !source || !gates.length;
		if (!panel.open || !source) return;
		const { frame } = source;
		results = gates.map((gate) => measureGate(frame, gate));
		while (list.childElementCount > results.length)
			list.lastElementChild?.remove();
		results.forEach(({ gate, value, valid, reason }, i) => {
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
						const { start, end } = gates[i];
						select(start, end);
					}),
					document.createElement("span"),
					document.createElement("small"),
					button("Remove", "gate-remove", () => {
						gates = gates.filter((_, index) => index !== i);
						if (active >= i) active = Math.max(0, active - 1);
						offset = 0;
						render();
					}),
				);
			}
			const [label, unit] = metrics[gate.metric];
			const [link, reading, coverage, remove] = row.children;
			const title = `CH${gate.channel} · ${label} · [${gate.start}, ${gate.end})`;
			if (link.textContent !== title) {
				link.textContent = title;
				remove.setAttribute("aria-label", `Remove ${title}`);
			}
			reading.textContent = value === undefined ? "—" : `${fmt(value)} ${unit}`;
			coverage.textContent =
				reason ??
				`${fmt(gate.start * frame.us)}–${fmt(gate.end * frame.us)} µs · ${valid}/${gate.end - gate.start} samples`;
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
		const { channel, start, end } = source;
		gates = [
			...gates,
			{
				channel,
				start,
				end,
				metric: metric.value as MeasurementGate["metric"],
			},
		];
		active = gates.length - 1;
		offset = 0;
		order.value = "time";
		render();
	};
	csv.onclick = () => {
		if (source) download(gatesCsv(results, source.frame.us));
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
		update(next: Source) {
			const changed = source?.frame !== next.frame;
			source = next;
			if (changed) render();
		},
		restore(saved: MeasurementGate[] = []) {
			source = undefined;
			gates = saved;
			results = [];
			indices = [];
			offset = active = 0;
			order.value = "time";
			list.replaceChildren();
			detail.hidden = true;
			panel.open = !!saved.length;
			render();
		},
		snapshot: () => (gates.length ? gates : undefined),
	};
}
