import { type EnvelopePoint, validEnvelope } from "./compare-data.ts";
import { node } from "./dom.ts";

// Edit a draft. Acquisition and exported tests see only the applied points.
export function envelopeEditor(
	limit: HTMLInputElement,
	invalidate: () => void,
) {
	const open = node<HTMLButtonElement>("#base-envelope");
	const dialog = node<HTMLDialogElement>("#envelope-editor");
	const rows = node("#envelope-points");
	const status = node("#envelope-status");
	const apply = node<HTMLButtonElement>("#envelope-apply");
	const flat = node<HTMLButtonElement>("#envelope-flat");
	let points: EnvelopePoint[] | undefined;
	let lastUs = 0;
	function restore(end: number, saved?: EnvelopePoint[]) {
		dialog.close();
		lastUs = end;
		points = saved;
		limit.disabled = !!points;
		open.textContent = points
			? `Envelope · ${points.length} points`
			: "Edit envelope";
		open.disabled = !(end > 0);
	}
	function draft() {
		return Array.from(rows.querySelectorAll("tr"), (row) => {
			const [us, below, above] = row.querySelectorAll("input");
			return {
				us: us.valueAsNumber,
				below: below.valueAsNumber,
				above: above.valueAsNumber,
			};
		});
	}
	function validate() {
		const data = draft();
		const ok = validEnvelope(data, lastUs);
		apply.disabled = !ok;
		status.textContent = ok
			? `Reference: 0–${lastUs} µs · ${data.length}/64 points`
			: `Enter increasing times from 0 to ${lastUs} µs and nonnegative margins.`;
		for (const [i, row] of Array.from(rows.querySelectorAll("tr")).entries()) {
			const [add, remove] = row.querySelectorAll("button");
			const a = data[i].us,
				b = data[i + 1]?.us ?? lastUs;
			add.disabled =
				!ok || data.length >= 64 || !((a + b) / 2 > a && (a + b) / 2 < b);
			remove.disabled = data.length <= 2;
		}
	}
	function render(data: EnvelopePoint[], focus?: number) {
		rows.replaceChildren();
		for (const [i, p] of data.entries()) {
			const row = document.createElement("tr");
			for (const [name, value] of [
				["Reference time (µs)", p.us],
				["Below (V)", p.below],
				["Above (V)", p.above],
			] as const) {
				const field = document.createElement("input");
				field.type = "number";
				field.step = "any";
				field.min = "0";
				field.required = true;
				field.value = String(value);
				field.setAttribute("aria-label", `${name}, point ${i + 1}`);
				row.insertCell().append(field);
			}
			const add = document.createElement("button"),
				remove = document.createElement("button");
			add.type = remove.type = "button";
			add.textContent = "Insert";
			remove.textContent = "Remove";
			add.setAttribute("aria-label", `Insert after point ${i + 1}`);
			remove.setAttribute("aria-label", `Remove point ${i + 1}`);
			add.onclick = () => {
				const values = draft(),
					a = values[i],
					b = values[i + 1] ?? { ...a, us: lastUs };
				values.splice(i + 1, 0, {
					us: (a.us + b.us) / 2,
					below: a.below / 2 + b.below / 2,
					above: a.above / 2 + b.above / 2,
				});
				render(values, i + 1);
			};
			remove.onclick = () => {
				const values = draft();
				values.splice(i, 1);
				render(values, Math.min(i, values.length - 1));
			};
			row.insertCell().append(add, remove);
			rows.append(row);
		}
		validate();
		if (focus !== undefined)
			rows.children[focus].querySelector("input")?.focus();
	}
	open.onclick = () => {
		if (!limit.reportValidity()) return;
		const v = limit.valueAsNumber;
		render(points ?? [0, lastUs].map((us) => ({ us, below: v, above: v })));
		flat.disabled = !points;
		dialog.showModal();
	};
	rows.oninput = validate;
	apply.onclick = () => {
		const data = draft();
		if (validEnvelope(data, lastUs)) {
			restore(lastUs, data);
			invalidate();
		}
	};
	flat.onclick = () => {
		restore(lastUs);
		invalidate();
	};
	node("#envelope-cancel").onclick = () => dialog.close();
	return {
		restore,
		get points() {
			return points;
		},
	};
}
