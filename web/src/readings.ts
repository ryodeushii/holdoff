import { groupNames, groups } from "./layout-data.ts";
import { maxTraces } from "./math-traces.ts";
import { measure } from "./measure.ts";
import { quantity } from "./units.ts";

/** One table cell: the value with the unit of its trace beside it. */
export function reading(value: number, key: string, unit: string) {
	if (key === "frequency") return quantity(value, "Hz");
	if (key === "duty") return quantity(value, "%", { digits: 3 });
	// Measured per µs; a slope per ms reads in the same prefix as the trace.
	if (key === "slope") return quantity(value * 1000, `${unit}/ms`);
	return quantity(value, unit);
}
export function readings(root: HTMLElement) {
	const cells = new Map<string, HTMLTableCellElement[]>();
	const headings: HTMLTableRowElement[] = [];
	let traceUnits: string[] = [];
	for (const [index, group] of groups.entries()) {
		const table = document.createElement("table");
		const header = table.createTHead().insertRow();
		headings.push(header);
		for (let i = 0; i <= maxTraces; i++)
			header.append(document.createElement("th"));
		header.cells[0].textContent = groupNames[index];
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
			traceUnits = units;
			for (let i = 0; i < maxTraces; i++) {
				const hidden = i >= labels.length;
				for (const header of headings) {
					const th = header.cells[i + 1];
					th.hidden = hidden;
					th.style.color = colors[i] ?? "";
					th.textContent = hidden ? "" : labels[i];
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
					const text = reading(values[key], key, traceUnits[c] ?? "");
					if (row[c].textContent !== text) row[c].textContent = text;
				}
			}
		},
	};
}
