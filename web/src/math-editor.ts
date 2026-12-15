import "./math-editor.css";
import {
	expressionLimit,
	expressionNames,
	expressionTokens,
	previewExpression,
	tokenTone,
} from "./expressions.ts";
import type { Frame } from "./record.ts";

const examples = [
	["Difference", "CH1 - CH2"],
	["Sum", "CH1 + CH2"],
	["Product", "CH1 * CH2"],
	["Ratio", "CH1 / CH2"],
	["Current from shunt", "CH1 / 0.1Ω"],
	["Subtract reference", "CH1 - REF1"],
	["Invert", "-CH1"],
	["Absolute value", "abs(CH1)"],
	["Integral", "integrate(CH1)"],
	["Derivative", "diff(CH1)"],
	["Low-pass filter", "lowpass(CH1, 10kHz)"],
	["High-pass filter", "highpass(CH1, 10kHz)"],
	["Delay", "delay(CH2, 20ns)"],
];
const storageKey = "hantek-math-formulas";
const savedLimit = 12;
let editorCount = 0;

function loadFormulas(): string[] {
	try {
		const stored: unknown = JSON.parse(
			localStorage.getItem(storageKey) ?? "null",
		);
		return Array.isArray(stored)
			? stored
					.filter(
						(item): item is string =>
							typeof item === "string" &&
							item.length > 0 &&
							item.length <= expressionLimit,
					)
					.slice(0, savedLimit)
			: [];
	} catch {
		return [];
	}
}

const number = (value: number) => Number(value.toPrecision(5)).toString();

function drawPreview(
	canvas: HTMLCanvasElement,
	values: Float64Array,
	unit: string,
	us: number,
) {
	let low = Infinity;
	let high = -Infinity;
	let count = 0;
	for (const value of values) {
		if (!Number.isFinite(value)) continue;
		low = Math.min(low, value);
		high = Math.max(high, value);
		count++;
	}
	if (count === 0) return undefined;
	const width = canvas.clientWidth;
	const height = canvas.clientHeight;
	const pixelWidth = Math.round(width * devicePixelRatio);
	const pixelHeight = Math.round(height * devicePixelRatio);
	if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
	if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
	const ctx = canvas.getContext("2d");
	if (ctx && width >= 10 && height >= 10) {
		ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
		ctx.clearRect(0, 0, width, height);
		const halfRange = high / 2 - low / 2;
		const y = (value: number) =>
			halfRange > 0
				? height - 4 - ((value / 2 - low / 2) / halfRange) * (height - 8)
				: height / 2;
		const columns = width - 8;
		const steps = Math.max(1, values.length - 1);
		ctx.strokeStyle = getComputedStyle(canvas).color;
		ctx.lineWidth = 1.5;
		ctx.lineCap = "round";
		ctx.beginPath();
		// Within each pixel column retain both extrema, but never merge runs across a gap.
		let connected = false;
		for (let i = 0; i < values.length; ) {
			if (!Number.isFinite(values[i])) {
				connected = false;
				i++;
				continue;
			}
			const first = i;
			const col = Math.floor((i * columns) / steps);
			let min = i;
			let max = i;
			while (
				++i < values.length &&
				Math.floor((i * columns) / steps) === col &&
				Number.isFinite(values[i])
			) {
				if (values[i] < values[min]) min = i;
				if (values[i] > values[max]) max = i;
			}
			const x = 4 + col;
			if (connected) ctx.lineTo(x, y(values[first]));
			else {
				ctx.moveTo(x, y(values[first]));
				ctx.lineTo(x + 0.01, y(values[first]));
			}
			ctx.lineTo(x, y(values[Math.min(min, max)]));
			ctx.lineTo(x, y(values[Math.max(min, max)]));
			ctx.lineTo(x, y(values[i - 1]));
			connected = true;
		}
		ctx.stroke();
	}
	const spread =
		low === high ? number(low) : `${number(low)} to ${number(high)}`;
	const duration = number((values.length - 1) * us);
	return `${spread}${unit ? ` ${unit}` : " (unitless)"} · ${count.toLocaleString()} of ${values.length.toLocaleString()} samples · ${duration} µs`;
}

export function mathEditor(root: HTMLElement, changed: () => void) {
	const id = `math-formula-${++editorCount}`;
	root.classList.add("math-workbench");
	root.innerHTML = `
		<div class="math-library">
			<label for="${id}-library">Formula library</label>
			<select id="${id}-library" data-math-library></select>
			<button type="button" data-math-save>Save formula</button>
			<button type="button" data-math-forget hidden>Forget saved formula</button>
		</div>
		<label for="${id}">Expression</label>
		<div class="math-source">
			<pre aria-hidden="true"></pre>
			<textarea id="${id}" rows="2" maxlength="${expressionLimit}" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="${id}-help ${id}-status" placeholder="CH1 - CH2"></textarea>
		</div>
		<div class="math-completions" role="group" aria-label="Expression completions" hidden></div>
		<p class="math-help" id="${id}-help">CH1–CH4 are inputs. REF1–REF4 use the pinned reference. Tab inserts the first suggestion.</p>
		<div class="math-preview">
			<strong>Draft preview · full record</strong>
			<canvas width="360" height="64" aria-hidden="true" hidden></canvas>
			<p data-math-summary></p>
		</div>
		<p class="math-status" id="${id}-status" role="status"></p>
		<div class="math-actions">
			<button type="button" data-math-apply aria-keyshortcuts="Control+Enter Meta+Enter">Apply to trace M</button>
			<button type="button" data-math-remove>Remove trace M</button>
		</div>`;
	function node<T extends HTMLElement = HTMLElement>(selector: string) {
		const element = root.querySelector<T>(selector);
		if (!element) throw new Error(selector);
		return element;
	}
	const field = node<HTMLTextAreaElement>("textarea");
	const highlight = node("pre");
	const completion = node(".math-completions");
	const library = node<HTMLSelectElement>("[data-math-library]");
	const save = node<HTMLButtonElement>("[data-math-save]");
	const forget = node<HTMLButtonElement>("[data-math-forget]");
	const apply = node<HTMLButtonElement>("[data-math-apply]");
	const remove = node<HTMLButtonElement>("[data-math-remove]");
	const summary = node("[data-math-summary]");
	const status = node(".math-status");
	const chart = node<HTMLCanvasElement>("canvas");
	let saved = loadFormulas();
	let applied = "";
	let frame: Frame | undefined;
	let reference: Float64Array[] | undefined;
	let pending: number | undefined;
	let suggestions: readonly string[] = [];
	let notice = "";

	function fillLibrary() {
		const list = document.createElement("optgroup");
		list.label = "Examples";
		for (const [label, formula] of examples)
			list.append(new Option(`${label}: ${formula}`, formula));
		library.replaceChildren(new Option("Choose a formula…", ""), list);
		if (saved.length) {
			const own = document.createElement("optgroup");
			own.label = "Saved on this device";
			for (const formula of saved) own.append(new Option(formula, formula));
			library.append(own);
		}
		library.value = field.value.trim();
		if (library.selectedIndex < 0) library.selectedIndex = 0;
	}

	function saveLibrary(next: string[], success: string) {
		try {
			localStorage.setItem(storageKey, JSON.stringify(next));
			saved = next;
			notice = success;
			fillLibrary();
		} catch {
			notice = "Formula library storage is unavailable.";
		}
		refresh();
	}

	function refresh() {
		const text = field.value.trim();
		const result =
			text && frame ? previewExpression(text, frame, reference) : undefined;
		const error = result?.error;
		const missing = result?.missing;
		const valid = !!result && !error;
		const known =
			saved.includes(text) || examples.some(([, formula]) => formula === text);
		apply.disabled = !valid || text === applied;
		remove.disabled = !applied;
		save.disabled = !valid || known || saved.length >= savedLimit;
		save.title =
			saved.length >= savedLimit ? `Limit of ${savedLimit} saved formulas` : "";
		forget.hidden = !saved.includes(text);
		field.setAttribute("aria-invalid", String(!!error));
		status.toggleAttribute("data-error", !!error);
		const message =
			error ??
			(notice || (missing ? `${missing} is unavailable in this record.` : ""));
		const state = applied
			? text === applied
				? "Trace M applied."
				: "Trace M uses the applied formula."
			: "";
		const line = message && state ? `${message} ${state}` : message || state;
		if (status.textContent !== line) status.textContent = line;
		chart.hidden = !valid;
		if (result && !error && frame) {
			const range = drawPreview(chart, result.values, result.unit, frame.us);
			chart.hidden = range === undefined;
			const interpolation = /\bdelay\s*\(/i.test(text)
				? " · Delay uses linear interpolation"
				: "";
			summary.textContent = range ? range + interpolation : "No valid samples";
		} else {
			summary.textContent = !text
				? "Enter an expression or choose a formula."
				: error
					? "Preview unavailable."
					: "Waiting for a record.";
		}
		return valid;
	}

	function schedulePreview() {
		if (pending !== undefined) return;
		pending = requestAnimationFrame(() => {
			pending = undefined;
			if (root.getClientRects().length) refresh();
		});
	}

	function alignHighlight() {
		highlight.scrollTop = field.scrollTop;
		highlight.scrollLeft = field.scrollLeft;
	}

	function paintSource() {
		const text = field.value;
		if (text.length > expressionLimit) {
			highlight.textContent = text;
		} else {
			const spans = document.createDocumentFragment();
			for (const { value, kind } of expressionTokens(text)) {
				if (kind === "space" || kind === "operator") {
					spans.append(value);
				} else {
					const span = document.createElement("span");
					span.dataset.tone = kind === "name" ? tokenTone(value) : kind;
					span.textContent = value;
					spans.append(span);
				}
			}
			// Keep the shadow layer aligned when the final line is empty.
			if (text.endsWith("\n")) spans.append(" ");
			highlight.replaceChildren(spans);
		}
		alignHighlight();
	}

	function complete(name: string) {
		const text = field.value;
		const caret = field.selectionStart;
		const start =
			caret -
			(text.slice(0, caret).match(/[A-Za-z][A-Za-z0-9]*$/)?.[0].length ?? 0);
		const end =
			caret + (text.slice(caret).match(/^[A-Za-z0-9]*/)?.[0].length ?? 0);
		const addCall =
			!/^(?:CH|REF)/.test(name) && !/^\s*\(/.test(text.slice(end));
		const insertion = name + (addCall ? "()" : "");
		const next = text.slice(0, start) + insertion + text.slice(end);
		if (next.length > expressionLimit) return;
		field.value = next;
		field.focus();
		field.selectionStart = field.selectionEnd =
			start + name.length + (addCall ? 1 : 0);
		edit(false);
	}

	function offerCompletions(show: boolean) {
		const prefix =
			show && field.selectionStart === field.selectionEnd
				? field.value
						.slice(0, field.selectionStart)
						.match(/(?:^|[\s(,+*/-])([A-Za-z][A-Za-z0-9]*)$/)?.[1]
						?.toLowerCase()
				: undefined;
		suggestions = prefix
			? expressionNames.filter(
					(name) =>
						name.toLowerCase() !== prefix &&
						name.toLowerCase().startsWith(prefix),
				)
			: [];
		completion.replaceChildren();
		completion.hidden = !suggestions.length;
		for (const name of suggestions) {
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = name;
			button.onpointerdown = (event) => event.preventDefault();
			button.onclick = () => complete(name);
			completion.append(button);
		}
	}

	function edit(offer: boolean) {
		notice = "";
		library.value = field.value.trim();
		if (library.selectedIndex < 0) library.selectedIndex = 0;
		paintSource();
		offerCompletions(offer);
		schedulePreview();
	}

	function applyDraft() {
		const text = field.value.trim();
		if (text === applied || !refresh()) return;
		applied = text;
		notice = "";
		changed();
		schedulePreview();
	}

	field.oninput = () => edit(true);
	field.onscroll = alignHighlight;
	field.onkeydown = (event) => {
		if (event.isComposing) return;
		if (event.key === "Tab" && !event.shiftKey && suggestions[0]) {
			event.preventDefault();
			complete(suggestions[0]);
		} else if (event.key === "Escape" && suggestions.length) {
			event.preventDefault();
			offerCompletions(false);
		} else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			applyDraft();
		}
	};
	field.onkeyup = ({ key }) => {
		if (
			[
				"ArrowLeft",
				"ArrowRight",
				"ArrowUp",
				"ArrowDown",
				"Home",
				"End",
			].includes(key)
		)
			offerCompletions(true);
	};
	field.onclick = () => offerCompletions(true);
	field.onselect = () => {
		if (field.selectionStart !== field.selectionEnd) offerCompletions(false);
	};
	root.addEventListener("focusout", (event) => {
		if (
			event.relatedTarget instanceof Node &&
			root.contains(event.relatedTarget)
		)
			return;
		offerCompletions(false);
	});
	library.onchange = () => {
		if (!library.value) return;
		field.value = library.value;
		edit(false);
	};
	save.onclick = () => {
		const text = field.value.trim();
		if (!refresh() || save.disabled) return;
		saveLibrary([...saved, text], "Formula saved on this device.");
	};
	forget.onclick = () => {
		const text = field.value.trim();
		saveLibrary(
			saved.filter((formula) => formula !== text),
			"Formula removed from the library.",
		);
		save.focus();
	};
	apply.onclick = applyDraft;
	remove.onclick = () => {
		if (!applied) return;
		applied = "";
		notice = "Trace M removed.";
		changed();
		schedulePreview();
	};
	fillLibrary();
	refresh();
	new ResizeObserver(schedulePreview).observe(root);
	return {
		update(nextFrame: Frame, nextReference: Float64Array[] | undefined) {
			frame = nextFrame;
			reference = nextReference;
			if (field.value.trim()) schedulePreview();
		},
		expression: () => applied,
		restore(text: string) {
			applied = text.trim();
			field.value = applied;
			edit(false);
		},
	};
}
