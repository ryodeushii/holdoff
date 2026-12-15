import "./math-editor.css";
import {
	expressionLimit,
	expressionNames,
	expressionTokens,
	inspectExpression,
	previewExpression,
	tokenTone,
} from "./expressions.ts";
import {
	decodeFormulaPresets,
	type FormulaPreset,
	presetNameLimit,
	presetStorageKey,
	withFormulaPreset,
} from "./formula-presets.ts";
import {
	type Divisions,
	type MathSlots,
	mathColors,
	mathLabels,
} from "./math-traces.ts";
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
	["Compare after deskew", "CH3 - delay(CH4, -2us)"],
	["Sliding RMS", "rms(CH3, 100us)"],
];
let editorCount = 0;

function loadFormulas() {
	try {
		return decodeFormulaPresets(localStorage.getItem(presetStorageKey));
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

export function mathEditor(
	root: HTMLElement,
	changed: (slot: number, formulaChanged: boolean) => void,
) {
	const id = `math-formula-${++editorCount}`;
	root.classList.add("math-workbench");
	root.innerHTML = `
		<div id="power"></div>
		<div class="math-slots" role="group" aria-label="Math trace to edit">
			${mathLabels.map((label) => `<button type="button" aria-pressed="false" data-slot="${label}">${label}</button>`).join("")}
			<label>Units/div <input type="number" step="any" min="0" max="1e15" placeholder="Auto" data-division></label>
			<button type="button" data-fit>Fit Y</button>
			<button type="button" data-clear-math>Clear all</button>
		</div>
		<div class="math-library">
			<label for="${id}-library">Formula library</label>
			<select id="${id}-library" data-math-library></select>
		</div>
		<div class="math-library math-preset">
			<label for="${id}-preset">Preset name</label>
			<input id="${id}-preset" type="text" maxlength="${presetNameLimit}" autocomplete="off" spellcheck="false" aria-describedby="${id}-library-status">
			<button type="button" data-math-save>Save preset</button>
			<button type="button" data-math-forget hidden>Delete preset</button>
		</div>
		<p class="math-status" id="${id}-library-status" data-math-library-status role="status"></p>
		<label for="${id}">Expression</label>
		<div class="math-source">
			<pre aria-hidden="true"></pre>
			<textarea id="${id}" rows="2" maxlength="${expressionLimit}" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="${id}-help ${id}-time-help ${id}-status" placeholder="CH1 - CH2"></textarea>
		</div>
		<div class="math-completions" role="group" aria-label="Expression completions" hidden></div>
		<p class="math-help" id="${id}-help">CH1–CH4 are inputs; REF1–REF4 use the pinned reference. Tab inserts the first suggestion. Enter values like <code>500 mV</code>, <code>4k7Ω</code> or <code>0.1[V/A]</code>.</p>
		<p class="math-help" id="${id}-time-help">In <code>delay(CH4, -2us)</code>, a negative time advances the trace. <code>rms(CH3, 100us)</code> rounds the trailing window up to whole samples and waits for a full window without gaps.</p>
		<div class="math-preview">
			<div class="math-preview-heading">
				<strong>Draft preview · full record</strong>
				<span class="math-unit" hidden></span>
			</div>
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
	const presetName = node<HTMLInputElement>(".math-preset input");
	const libraryStatus = node("[data-math-library-status]");
	const save = node<HTMLButtonElement>("[data-math-save]");
	const forget = node<HTMLButtonElement>("[data-math-forget]");
	const apply = node<HTMLButtonElement>("[data-math-apply]");
	const remove = node<HTMLButtonElement>("[data-math-remove]");
	const summary = node("[data-math-summary]");
	const status = node(`#${id}-status`);
	const unit = node(".math-unit");
	const chart = node<HTMLCanvasElement>("canvas");
	let saved = loadFormulas();
	let presetIndex: number | undefined;
	let draft = "";
	let inspection = inspectExpression(draft);
	let selected = 0;
	let applied: MathSlots = ["", "", ""];
	let drafts: MathSlots = ["", "", ""];
	let divisions: Divisions = [0, 0, 0];
	const slots = Array.from(
		root.querySelectorAll<HTMLButtonElement>("[data-slot]"),
	);
	const division = node<HTMLInputElement>("[data-division]");
	const clear = node<HTMLButtonElement>("[data-clear-math]");
	function syncSlots() {
		for (const [i, button] of slots.entries()) {
			button.setAttribute("aria-pressed", String(i === selected));
			button.style.color = mathColors[i];
			button.textContent = `${mathLabels[i]} · ${applied[i] ? "On" : "Off"}`;
			button.title = applied[i];
		}
		apply.textContent = `Apply to ${mathLabels[selected]}`;
		remove.textContent = `Remove ${mathLabels[selected]}`;
		division.value = divisions[selected] ? String(divisions[selected]) : "";
		clear.disabled = !applied.some(Boolean);
	}
	function choose(i: number) {
		selected = i;
		presetIndex = undefined;
		presetName.value = library.value = "";
		field.value = drafts[i];
		syncSlots();
		edit(false);
	}
	for (const [i, button] of slots.entries()) button.onclick = () => choose(i);
	function restore(texts: MathSlots, scales: Divisions = [0, 0, 0]) {
		applied = [...texts];
		drafts = [...texts];
		divisions = [...scales];
		choose(0);
	}
	clear.onclick = () => {
		restore(["", "", ""]);
		changed(-1, true);
	};
	division.onchange = () => {
		if (!division.reportValidity()) return;
		divisions[selected] = division.valueAsNumber || 0;
		changed(selected, false);
	};
	node("[data-fit]").onclick = () => {
		division.value = "";
		divisions[selected] = 0;
		changed(selected, false);
	};
	let frame: Frame | undefined;
	let reference: Float64Array[] | undefined;
	let pending: number | undefined;
	let suggestions: readonly string[] = [];
	let notice = "";

	function fillLibrary() {
		const list = document.createElement("optgroup");
		list.label = "Examples";
		for (const [index, [label, formula]] of examples.entries())
			list.append(new Option(`${label}: ${formula}`, `example:${index}`));
		library.replaceChildren(new Option("No preset · save as new", ""), list);
		if (saved.length) {
			const own = document.createElement("optgroup");
			own.label = "Saved in this browser";
			for (const [index, { name }] of saved.entries())
				own.append(new Option(name, `preset:${index}`));
			library.append(own);
		}
		library.value = presetIndex === undefined ? "" : `preset:${presetIndex}`;
	}

	function presetMessage(message: string, error = false) {
		libraryStatus.textContent = message;
		libraryStatus.toggleAttribute("data-error", error);
	}

	function syncPresetActions() {
		const current = presetIndex === undefined ? undefined : saved[presetIndex];
		const name = presetName.value.trim();
		save.textContent = current ? "Update preset" : "Save preset";
		save.disabled =
			!draft ||
			!!inspection.error ||
			!name ||
			(current?.name === name && current.expression === draft);
		forget.hidden = !current;
	}

	function saveLibrary(
		next: FormulaPreset[],
		index: number | undefined,
		success: string,
	) {
		try {
			localStorage.setItem(presetStorageKey, JSON.stringify(next));
		} catch {
			presetMessage("Formula library storage is unavailable.", true);
			return false;
		}
		saved = next;
		presetIndex = index;
		presetName.value = index === undefined ? "" : saved[index].name;
		fillLibrary();
		syncPresetActions();
		presetMessage(success);
		return true;
	}

	function refresh() {
		const result =
			draft && !inspection.error && frame
				? previewExpression(draft, frame, reference)
				: undefined;
		const error = draft ? (inspection.error ?? result?.error) : undefined;
		const missing = result?.missing;
		const valid = !!result && !error;
		apply.disabled = !valid || draft === applied[selected];
		remove.disabled = !applied[selected];
		field.setAttribute("aria-invalid", String(!!error));
		status.toggleAttribute("data-error", !!error);
		const message =
			error ??
			(notice || (missing ? `${missing} is unavailable in this record.` : ""));
		const state = applied[selected]
			? draft === applied[selected]
				? `Trace ${mathLabels[selected]} applied.`
				: `Trace ${mathLabels[selected]} uses the applied formula.`
			: "";
		const line = message && state ? `${message} ${state}` : message || state;
		if (status.textContent !== line) status.textContent = line;
		chart.hidden = !valid;
		if (result && !error && frame) {
			const range = drawPreview(chart, result.values, result.unit, frame.us);
			chart.hidden = range === undefined;
			const interpolation = /\bdelay\s*\(/i.test(draft)
				? " · Fractional delay uses linear interpolation"
				: "";
			summary.textContent = range ? range + interpolation : "No valid samples";
		} else {
			summary.textContent = !draft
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
		const beforeCaret =
			show && field.selectionStart === field.selectionEnd
				? field.value.slice(0, field.selectionStart)
				: "";
		const prefix =
			beforeCaret.lastIndexOf("[") <= beforeCaret.lastIndexOf("]")
				? beforeCaret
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
		presetMessage("");
		draft = field.value.trim();
		drafts[selected] = field.value;
		inspection = inspectExpression(draft);
		unit.hidden = !!inspection.error;
		unit.textContent = inspection.error
			? ""
			: `Result unit: ${inspection.unit || "unitless"}`;
		syncPresetActions();
		paintSource();
		offerCompletions(offer);
		schedulePreview();
	}

	function applyDraft() {
		if (draft === applied[selected] || !refresh()) return;
		applied[selected] = draft;
		notice = "";
		syncSlots();
		changed(selected, true);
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
		const [kind, position] = library.value.split(":");
		const index = Number(position);
		presetIndex = kind === "preset" ? index : undefined;
		presetName.value = kind === "preset" ? saved[index].name : "";
		if (kind === "preset") field.value = saved[index].expression;
		else if (kind === "example") field.value = examples[index][1];
		edit(false);
	};
	presetName.oninput = () => {
		presetMessage("");
		syncPresetActions();
	};
	save.onclick = () => {
		const result = withFormulaPreset(
			saved,
			presetName.value,
			draft,
			presetIndex,
		);
		if ("error" in result) {
			presetMessage(result.error, true);
			return;
		}
		if (
			saveLibrary(
				result.presets,
				presetIndex ?? saved.length,
				presetIndex === undefined
					? "Preset saved in this browser."
					: "Preset updated.",
			)
		)
			library.focus();
	};
	forget.onclick = () => {
		if (presetIndex === undefined) return;
		if (
			saveLibrary(
				saved.filter((_, index) => index !== presetIndex),
				undefined,
				"Preset deleted. The draft is unchanged.",
			)
		)
			library.focus();
	};
	apply.onclick = applyDraft;
	remove.onclick = () => {
		if (!applied[selected]) return;
		applied[selected] = "";
		notice = `Trace ${mathLabels[selected]} removed.`;
		syncSlots();
		changed(selected, true);
		schedulePreview();
	};
	fillLibrary();
	syncSlots();
	syncPresetActions();
	refresh();
	new ResizeObserver(schedulePreview).observe(root);
	return {
		update(nextFrame: Frame, nextReference: Float64Array[] | undefined) {
			frame = nextFrame;
			reference = nextReference;
			if (draft) schedulePreview();
		},
		expression: (slot = 0) => applied[slot],
		divisions: () => divisions,
		restore,
		quick(text: string) {
			applied[0] = text;
			divisions[0] = 0;
			if (text) drafts[0] = text;
			if (!selected) choose(0);
			else syncSlots();
		},
		choose,
	};
}
