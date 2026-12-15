import { node } from "./dom.ts";
import type { Frame } from "./record.ts";

export type Annotation = { start: number; end: number; text: string };
export function validNotes(notes: Annotation[], size: number) {
	return (
		Array.isArray(notes) &&
		notes.length <= 64 &&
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
	const form = node<HTMLFormElement>("#add-note");
	const input = node<HTMLInputElement>("#note-text");
	const list = node("#note-list");
	// A record can be visited repeatedly without retaining the whole run.
	const saved = new WeakMap<DataView, Annotation[]>();
	let frame: Frame | undefined,
		notes: Annotation[] = [],
		start = 0,
		end = 1;
	function render() {
		input.disabled = !frame || notes.length >= 64;
		list.replaceChildren();
		if (!frame) {
			list.textContent = "Capture or open a record first.";
			return;
		}
		for (const [index, note] of notes.entries()) {
			const row = document.createElement("div"),
				jump = document.createElement("button"),
				remove = document.createElement("button");
			jump.textContent = `${Number((note.start * frame.us).toPrecision(6))} µs · ${note.text}`;
			jump.onclick = () => select(note.start, note.end);
			remove.textContent = "Remove";
			remove.onclick = () => {
				notes.splice(index, 1);
				render();
				redraw();
			};
			row.append(jump, remove);
			list.append(row);
		}
		if (!notes.length)
			list.textContent =
				"Notes belong to this frame. Save a session to keep them.";
	}
	form.onsubmit = (e) => {
		e.preventDefault();
		const text = input.value.trim();
		if (!frame || !text || notes.length >= 64) return;
		if (!notes.length) notes = [];
		notes.push({ start, end, text });
		if (frame.raw) saved.set(frame.raw, notes);
		frame.notes = notes;
		input.value = "";
		render();
		redraw();
	};
	render();
	return {
		update(
			current: Frame,
			cursor: number,
			region?: { start: number; end: number },
		) {
			start = region?.start ?? cursor;
			end = region?.end ?? cursor + 1;
			if (frame === current) return;
			const next =
				current.notes ?? (current.raw ? saved.get(current.raw) : undefined);
			const unchanged = frame && !notes.length && !next?.length;
			frame = current;
			if (unchanged) return;
			notes = next ?? [];
			if (notes.length) frame.notes = notes;
			render();
		},
		draw(
			ctx: CanvasRenderingContext2D,
			left: number,
			width: number,
			top: number,
			first: number,
			span: number,
		) {
			ctx.save();
			ctx.fillStyle = "#f6bc68";
			ctx.textAlign = "left";
			let occupied = left;
			for (const [i, n] of notes.entries()) {
				const x = left + ((n.start - first) * width) / span;
				if (x < left || x >= left + width) continue;
				ctx.fillRect(x, top, 2, 13);
				if (x >= occupied) {
					ctx.fillText(
						`${i + 1} ${n.text}`,
						x + 4,
						top + 7,
						Math.min(140, left + width - x),
					);
					occupied = x + Math.min(148, ctx.measureText(n.text).width + 28);
				}
			}
			ctx.restore();
		},
	};
}
