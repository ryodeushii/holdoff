import { node } from "./dom.ts";
import {
	type Layout,
	loadLayouts,
	metrics,
	type NamedLayout,
	panes,
	presets,
	readable,
	standard,
	views,
} from "./layout-data.ts";
import "./layouts.css";

const key = "hantek-workspaces-v1";
export function layouts(
	snapshot: () => Layout,
	apply: (layout: Layout) => void,
) {
	const dialog = node<HTMLDialogElement>("#layouts");
	const analyzer = node<HTMLSelectElement>(".signal-mode select");
	const modes = Array.from(analyzer.options, (o) => o.value);
	dialog.innerHTML = `<form>
 <h2>Workspace</h2>
 <div class="layout-line"><label>Start from<select name="source"></select></label><button type="button" data-delete>Delete</button></div>
 <div class="layout-grid"><label>View<select name="mode"></select></label><label>Tool pane<select name="pane"></select></label><label>Analysis<select name="analysis"></select></label><label>Pane height (px)<input name="height" type="number" placeholder="Auto" min="84" max="2000"></label><label>Bench width (px)<input name="width" type="number" min="280" max="640" placeholder="Auto"></label><label><input name="show" type="checkbox">Show readings</label></div>
 <label data-power-open><input type="checkbox" name="power">Expand shunt power &amp; energy</label>
 <fieldset><legend>Channel labels and colors</legend><div class="layout-channels">${[1, 2, 3, 4].map((ch) => `<div><label>CH${ch}<input name="ch${ch}" type="text" placeholder="Optional label" maxlength="16"></label><input name="color${ch}" aria-label="CH${ch} color" type="color"></div>`).join("")}</div></fieldset>
 <fieldset><legend>Favorite readings</legend><div class="layout-metrics">${metrics.map(([id, text]) => `<label><input type="checkbox" name="favorite" value="${id}">${text}</label>`).join("")}</div></fieldset>
 <div class="layout-line"><label>Save on this browser<input name="title" type="text" maxlength="40" placeholder="Workspace name"></label><button type="button" data-store>Save copy</button></div>
 <p role="status"></p><div class="actions"><button type="button" data-cancel>Cancel</button><button class="primary">Apply workspace</button></div></form>`;
	const form = dialog.querySelector("form") as HTMLFormElement;
	const field = <
		T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement,
	>(
		name: string,
	) => form.elements.namedItem(name) as T;
	const source = field<HTMLSelectElement>("source"),
		title = field("title"),
		store = node<HTMLButtonElement>("[data-store]"),
		remove = node<HTMLButtonElement>("#layouts [data-delete]"),
		status = node("#layouts [role=status]");
	const boxes = Array.from(
		form.querySelectorAll<HTMLInputElement>("[name=favorite]"),
	);
	for (const [name, entries] of [
		["mode", views],
		["pane", panes],
	] as const)
		for (const [id, label] of Object.entries(entries))
			field<HTMLSelectElement>(name).add(new Option(label, id));
	for (const option of analyzer.options)
		field<HTMLSelectElement>("analysis").add(
			new Option(option.text, option.value),
		);
	let saved: NamedLayout[] = [];
	let current: Layout;
	let writable = true;
	const index = () => source.selectedIndex - 1 - presets.length;
	function list() {
		source.replaceChildren(new Option("Current view"));
		for (const p of presets) source.add(new Option(`Preset · ${p.name}`));
		for (const p of saved) source.add(new Option(`Saved · ${p.name}`));
	}
	function sync() {
		const updating = title.value.trim() === saved[index()]?.name;
		store.textContent = updating ? "Update" : "Save copy";
		store.disabled = !writable || !title.value.trim();
		remove.disabled = !writable || index() < 0;
		field("analysis").disabled = field("mode").value !== "analysis";
		field("height").disabled = field("pane").value === "closed";
		field("width").disabled =
			!field("show").checked || field("mode").value !== "bench";
		node("#layouts [data-power-open]").hidden =
			field("pane").value !== "expressions";
	}
	function fill() {
		const preset = presets[source.selectedIndex - 1];
		const p = saved[index()]?.layout ?? preset?.layout ?? current;
		title.value = saved[index()]?.name ?? "";
		for (const name of ["mode", "pane", "analysis", "width", "height"] as const)
			field(name).value = String(p[name] || "");
		field("show").checked = !p.hidden;
		field("power").checked = p.power;
		const channels = preset && p !== standard ? current : p;
		for (let i = 0; i < 4; i++) {
			field(`ch${i + 1}`).value = channels.names[i];
			field(`color${i + 1}`).value = channels.colors[i];
		}
		for (const box of boxes) box.checked = p.favorites.includes(box.value);
		if (writable)
			status.textContent =
				"Display only. Acquisition and generator settings stay unchanged.";
		sync();
	}
	function read(): Layout | undefined {
		if (!form.reportValidity()) return;
		for (const name of ["height", "width"]) {
			const input = field(name);
			if (
				input.disabled &&
				input.value &&
				(Number(input.value) < Number(input.min) ||
					Number(input.value) > Number(input.max) ||
					!Number.isInteger(Number(input.value)))
			)
				input.value = "";
		}
		const favorites = boxes.filter((b) => b.checked).map((b) => b.value);
		if (!favorites.length) {
			status.textContent = "Choose at least one reading.";
			boxes[0].focus();
			return;
		}
		const names = [],
			colors = [];
		for (let i = 1; i <= 4; i++) {
			const color = field(`color${i}`);
			if (!readable(color.value)) {
				status.textContent = `Choose a brighter CH${i} color for contrast on the dark grid.`;
				color.focus();
				return;
			}
			names.push(field(`ch${i}`).value.trim());
			colors.push(color.value);
		}
		return {
			mode: field("mode").value as Layout["mode"],
			pane: field("pane").value as Layout["pane"],
			analysis: field("analysis").value,
			hidden: !field("show").checked,
			power: field("power").checked,
			width: Number(field("width").value),
			height: Number(field("height").value),
			favorites,
			names,
			colors,
		};
	}
	function persist(next: NamedLayout[]) {
		try {
			localStorage.setItem(key, JSON.stringify(next));
		} catch {
			status.textContent = "Could not save workspaces. Check browser storage.";
			return false;
		}
		saved = next;
		list();
		return true;
	}
	store.onclick = () => {
		const layout = read();
		if (!layout) return;
		const name = title.value.trim();
		const next = saved.slice();
		const existing = next.findIndex((p) => p.name === name);
		if (existing >= 0 && existing !== index()) {
			status.textContent =
				"Choose a new name or select the saved workspace to update it.";
			return;
		}
		if (existing < 0 && next.length >= 32) {
			status.textContent = "32 workspaces saved. Delete one first.";
			return;
		}
		const at = existing < 0 ? next.length : existing;
		next[at] = { name, layout };
		if (!persist(next)) return;
		source.selectedIndex = at + 1 + presets.length;
		fill();
		status.textContent = `Saved ${name}. Apply to switch views.`;
	};
	remove.onclick = () => {
		const i = index();
		if (i < 0 || !confirm(`Delete workspace “${saved[i].name}”?`)) return;
		if (persist(saved.filter((_, j) => i !== j))) fill();
	};
	form.oninput = sync;
	source.onchange = fill;
	form.onsubmit = (e) => {
		e.preventDefault();
		const p = read();
		if (!p) return;
		dialog.close();
		apply(p);
	};
	node("#layouts [data-cancel]").onclick = () => dialog.close();
	node("#workspace").onclick = () => {
		current = snapshot();
		writable = true;
		try {
			saved = loadLayouts(localStorage.getItem(key) ?? "[]", modes);
		} catch {
			saved = [];
			writable = false;
			status.textContent =
				"Saved layouts unavailable. You can still apply a temporary view.";
		}
		list();
		fill();
		dialog.showModal();
	};
}
