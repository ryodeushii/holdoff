import { groups } from "./layout-data.ts";
import { maxTraces } from "./math-traces.ts";
import { measure } from "./measure.ts";

function reading(value: number, key: string) {
	if (!Number.isFinite(value)) return "—";
	if (key === "slope") value *= 1000;
	if (value !== 0 && (Math.abs(value) < 0.1 || Math.abs(value) >= 10000))
		return value.toExponential(3);
	return value.toFixed(key === "frequency" || key === "duty" ? 1 : 3);
}
export function readings(root: HTMLElement) {
	const cells = new Map<string, HTMLTableCellElement[]>();
	const headings: HTMLTableRowElement[] = [];
	for (const group of groups) {
		const table = document.createElement("table");
		const header = table.createTHead().insertRow();
		headings.push(header);
		for (let i = 0; i <= maxTraces; i++)
			header.append(document.createElement("th"));
		header.cells[0].textContent = "Signal";
		const body = table.createTBody();
		for (const [key, label] of group) {
			const row = body.insertRow(),
				th = document.createElement("th");
			th.textContent = label;
			row.dataset.readingKey = key;
			row.append(th);
			cells.set(
				key,
				Array.from({ length: maxTraces }, () => row.insertCell()),
			);
			if (["a", "b", "delta", "slope"].includes(key))
				row.className = "boundaries";
		}
		root.append(table);
	}
	return {
		favorites(keys: string[]) {
			for (const [id, row] of cells)
				row[0].closest("tr")?.toggleAttribute("hidden", !keys.includes(id));
			for (const header of headings) {
				const table = header.closest("table");
				if (table)
					table.hidden = !table.querySelector("tbody tr:not([hidden])");
			}
		},
		columns(labels: string[], colors: string[], units: string[]) {
			root.style.setProperty("--traces", String(labels.length));
			for (let i = 0; i < maxTraces; i++) {
				const hidden = i >= labels.length;
				for (const header of headings) {
					const th = header.cells[i + 1];
					th.hidden = hidden;
					th.style.color = colors[i] ?? "";
					th.textContent = hidden ? "" : `${labels[i]} ${units[i] || "ratio"}`;
				}
				for (const row of cells.values()) row[i].hidden = hidden;
			}
		},
		update(
			data: Float64Array[],
			start: number,
			end: number,
			cursor: number,
			us: number,
			noiseFloor?: number[],
		) {
			for (const [c, samples] of data.entries()) {
				const values: Record<string, number> = {
					...measure(samples, start, end, us, (noiseFloor?.[c] ?? 0) / 4),
					cursor: samples[cursor],
				};
				for (const [key, row] of cells) {
					const text = reading(values[key], key);
					if (row[c].textContent !== text) row[c].textContent = text;
				}
			}
		},
	};
}
