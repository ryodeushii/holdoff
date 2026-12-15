import { node } from "./dom.ts";
import {
	type RangeTrace,
	rangeReadings,
	rangeResultsCsv,
} from "./range-data.ts";
import type { Frame } from "./record.ts";

export type Annotation = { start: number; end: number; text: string };

const noteLimit = 64;
function format(value: number | undefined, unit = "") {
	return value === undefined
		? "—"
		: `${Number(value.toPrecision(6))}${unit ? ` ${unit}` : ""}`;
}

function button(text: string, action: () => void, label?: string) {
	const el = document.createElement("button");
	el.type = "button";
	el.textContent = text;
	if (label) el.setAttribute("aria-label", label);
	el.onclick = action;
	return el;
}

function traceReadings(trace: RangeTrace, size: number) {
	const row = document.createElement("div"),
		title = document.createElement("strong"),
		stats = document.createElement("dl");
	row.className = "note-trace";
	title.textContent = `${trace.label}${trace.unit ? ` (${trace.unit})` : ""}`;
	function metric(label: string, value: string) {
		const pair = document.createElement("div"),
			term = document.createElement("dt"),
			result = document.createElement("dd");
		term.textContent = label;
		result.textContent = value;
		pair.append(term, result);
		stats.append(pair);
	}
	metric("Samples", `${trace.valid}/${size}`);
	metric("Mean", format(trace.mean));
	metric("RMS", format(trace.rms));
	metric("Min", format(trace.min));
	metric("Max", format(trace.max));
	if (trace.energyCoverageUs !== undefined) {
		metric("Energy", format(trace.energyJ, "J"));
		metric("Integrated time", format(trace.energyCoverageUs, "µs"));
	}
	row.append(title, stats);
	return row;
}
export function validNotes(notes: Annotation[], size: number) {
	return (
		Array.isArray(notes) &&
		notes.length <= noteLimit &&
		notes.every(
			(n) =>
				n &&
				Number.isInteger(n.start) &&
				Number.isInteger(n.end) &&
				n.start >= 0 &&
				n.start < n.end &&
				n.end <= size &&
				typeof n.text === "string" &&
				n.text.trim() &&
				n.text.length <= 160,
		)
	);
}

export function annotations(
	select: (start: number, end: number) => void,
	redraw: () => void,
) {
	const panel = node("#notes"),
		form = node<HTMLFormElement>("#add-note"),
		input = node<HTMLInputElement>("#note-text"),
		add = node<HTMLButtonElement>("#add-note button"),
		list = node("#note-list");
	const toolbar = document.createElement("div"),
		hint = document.createElement("small"),
		editor = document.createElement("form");
	toolbar.className = "note-toolbar";
	editor.className = "note-editor";
	editor.hidden = true;
	editor.innerHTML = `
		<label>Name <input name="name" maxlength="160" required></label>
		<label>Start sample <input name="start" type="number" min="0" required></label>
		<label>End sample (exclusive) <input name="end" type="number" min="1" required></label>
		<button class="primary">Save changes</button>`;
	const name = editor.elements.namedItem("name") as HTMLInputElement,
		begin = editor.elements.namedItem("start") as HTMLInputElement,
		until = editor.elements.namedItem("end") as HTMLInputElement;
	const save = button("Save results CSV", () => {
		if (!frame || !results.length) return;
		const url = URL.createObjectURL(
			new Blob([rangeResultsCsv(results, frame.us)], {
				type: "text/csv;charset=utf-8",
			}),
		);
		const link = document.createElement("a");
		link.href = url;
		link.download = "hantek-measurement-ranges.csv";
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	});
	editor.append(button("Cancel", () => closeEditor()?.focus()));
	toolbar.append(save, hint);
	list.before(editor, toolbar);

	// Replay can revisit a new wrapper around the same raw frame.
	const saved = new WeakMap<DataView, Annotation[]>();
	const empty: Annotation[] = [];
	const targets = new Map<Annotation, HTMLButtonElement>();
	let frame: Frame | undefined,
		notes = empty,
		ordered = empty,
		editing: Annotation | undefined,
		traces: { values: Float64Array; label: string; unit: string }[] = [],
		readings = new WeakMap<Annotation, RangeTrace[]>(),
		results: { note: Annotation; traces: RangeTrace[] }[] = [],
		dirty = true,
		start = 0,
		end = 1;

	function closeEditor() {
		const target = editing && targets.get(editing);
		editing = undefined;
		editor.hidden = true;
		return target;
	}
	function openEditor(note: Annotation, size: number) {
		editing = note;
		name.value = note.text;
		begin.max = String(size - 1);
		begin.value = String(note.start);
		until.max = String(size);
		until.value = String(note.end);
		name.setCustomValidity("");
		until.setCustomValidity("");
		editor.hidden = false;
		name.focus();
		name.select();
	}
	function orderNotes() {
		ordered = notes.length
			? [...notes].sort((a, b) => a.start - b.start || a.end - b.end)
			: empty;
		dirty = true;
	}
	function syncAdd(size: number) {
		const tooMany = notes.length >= noteLimit;
		const disabled = start < 0 || start >= end || end > size || tooMany;
		if (input.disabled !== disabled) add.disabled = input.disabled = disabled;
		const action = end - start === 1 ? "Add note" : "Pin range";
		if (add.textContent !== action) add.textContent = action;
	}
	function render() {
		dirty = false;
		list.replaceChildren();
		targets.clear();
		results = [];
		toolbar.hidden = !ordered.length;
		save.disabled = !traces.length;
		hint.hidden =
			notes.length < noteLimit && !traces.some((t) => t.unit === "W");
		hint.textContent =
			notes.length >= noteLimit
				? `${noteLimit} notes or ranges maximum. Remove one to add another.`
				: "Energy uses adjacent finite samples only.";
		if (!frame) {
			list.textContent = "Capture or open a record first.";
			return;
		}
		if (!ordered.length) {
			list.textContent =
				"Select an interval to pin a range, or label the cursor. Save a session to keep them.";
			return;
		}
		const size = frame.values[0].length;
		const stepUs = frame.us;
		for (const note of ordered) {
			const count = note.end - note.start;
			let stats = readings.get(note);
			if (!stats) {
				stats = traces.map(({ label, unit, values }) => ({
					label,
					unit,
					...rangeReadings(values, note, stepUs, unit),
				}));
				readings.set(note, stats);
			}
			results.push({ note, traces: stats });
			const row = document.createElement("article"),
				header = document.createElement("div"),
				time = document.createElement("span");
			header.className = "note-heading";
			time.textContent =
				count === 1
					? `Cursor · ${format(note.start * stepUs, "µs")}`
					: `[${format(note.start * stepUs)}, ${format(note.end * stepUs)}) µs · ${count} samples`;
			const jump = button(
				note.text,
				() => select(note.start, note.end),
				`Go to ${note.text}`,
			);
			jump.className = "note-jump";
			targets.set(note, jump);
			const edit = button(
				"Edit",
				() => openEditor(note, size),
				`Edit ${note.text}`,
			);
			const remove = button(
				"Remove",
				() => {
					const index = ordered.indexOf(note);
					const next = ordered[index + 1] ?? ordered[index - 1];
					if (editing === note) closeEditor();
					notes.splice(notes.indexOf(note), 1);
					if (!notes.length) traces = [];
					orderNotes();
					redraw();
					(next ? targets.get(next) : input)?.focus();
				},
				`Remove ${note.text}`,
			);
			header.append(jump, time, edit, remove);
			row.append(header, ...stats.map((trace) => traceReadings(trace, count)));
			list.append(row);
		}
	}
	function checkedName(field: HTMLInputElement) {
		const text = field.value.trim();
		if (!text) {
			field.setCustomValidity("Enter a name.");
			field.reportValidity();
		}
		return text;
	}
	input.oninput = () => input.setCustomValidity("");
	name.oninput = () => name.setCustomValidity("");
	begin.oninput = until.oninput = () => until.setCustomValidity("");
	form.onsubmit = (e) => {
		e.preventDefault();
		if (!frame || add.disabled) return;
		const text = checkedName(input);
		if (!text) return;
		if (!notes.length) notes = [];
		notes.push({ start, end, text });
		if (frame.raw) saved.set(frame.raw, notes);
		frame.notes = notes;
		input.value = "";
		orderNotes();
		redraw();
	};
	editor.onsubmit = (e) => {
		e.preventDefault();
		if (!editing) return;
		const text = checkedName(name);
		if (!text) return;
		if (until.valueAsNumber <= begin.valueAsNumber) {
			until.setCustomValidity("End must be after start.");
			until.reportValidity();
			return;
		}
		const note = editing;
		note.text = text;
		if (
			note.start !== begin.valueAsNumber ||
			note.end !== until.valueAsNumber
		) {
			note.start = begin.valueAsNumber;
			note.end = until.valueAsNumber;
			readings.delete(note);
		}
		closeEditor();
		orderNotes();
		redraw();
		targets.get(note)?.focus();
	};
	syncAdd(0);
	render();
	return {
		update(
			current: Frame,
			cursor: number,
			region: { start: number; end: number } | undefined,
			data: readonly Float64Array[],
			labels: readonly string[],
			units: readonly string[],
		) {
			start = region?.start ?? cursor;
			end = region?.end ?? cursor + 1;
			if (frame !== current) {
				const next =
					current.notes ??
					(current.raw ? saved.get(current.raw) : undefined) ??
					empty;
				if (next !== notes) {
					closeEditor();
					notes = next;
					orderNotes();
				}
				if (!frame || traces.length) {
					traces = [];
					readings = new WeakMap();
					dirty = true;
				}
				frame = current;
				if (notes.length) frame.notes = notes;
			}
			if (panel.hidden) return;
			syncAdd(current.values[0].length);
			if (
				notes.length &&
				(traces.length !== data.length ||
					data.some(
						(values, i) =>
							traces[i].values !== values ||
							traces[i].label !== labels[i] ||
							traces[i].unit !== units[i],
					))
			) {
				traces = data.map((values, i) => ({
					values,
					label: labels[i],
					unit: units[i],
				}));
				readings = new WeakMap();
				dirty = true;
			}
			if (dirty) render();
		},
		draw(
			ctx: CanvasRenderingContext2D,
			left: number,
			width: number,
			top: number,
			first: number,
			span: number,
		) {
			if (!ordered.length) return;
			ctx.save();
			ctx.textAlign = "left";
			let occupied = left;
			const right = left + width;
			for (const n of ordered) {
				if (n.end <= first || n.start >= first + span) continue;
				const x = left + ((n.start - first) * width) / span,
					until = left + ((n.end - first) * width) / span;
				if (n.end - n.start > 1) {
					const from = Math.max(left, x);
					ctx.fillStyle = "#f6bc6880";
					ctx.fillRect(from, top, Math.min(right, until) - from, 2);
					if (until <= right) ctx.fillRect(until - 1, top, 1, 13);
				}
				if (x < left) continue;
				ctx.fillStyle = "#f6bc68";
				ctx.fillRect(x, top, Math.min(2, right - x), 13);
				if (x >= occupied && x + 4 < right) {
					ctx.fillText(n.text, x + 4, top + 7, Math.min(140, right - x - 4));
					occupied = x + Math.min(148, ctx.measureText(n.text).width + 8);
				}
			}
			ctx.restore();
		},
	};
}
