import "./recorded-reference.css";
import {
	type Alignment,
	type Comparison,
	compareSignals,
} from "./compare-data.ts";
import { node } from "./dom.ts";
import { envelopeEditor } from "./envelope-editor.ts";
import { FailureQuota, failureLimit } from "./failure-quota.ts";
import { pinchGesture, type Range } from "./pinch.ts";
import {
	type Frame,
	load,
	type SavedComparison,
	sessionMiB,
} from "./record.ts";
import { tracePath } from "./trace-samples.ts";
import { correction } from "./voltage-calibration.ts";

interface Surface {
	ctx: CanvasRenderingContext2D;
	w: number;
	h: number;
	text: (
		value: string,
		x: number,
		y: number,
		color?: string,
		align?: CanvasTextAlign,
	) => void;
	line: (x: number, y: number, x2: number, y2: number, color?: string) => void;
}
type Region = { start: number; end: number };
type Navigation = {
	cursor: (index: number) => void;
	zoom: (factor: number, at: number) => void;
	move: (first: number) => void;
	panning: () => boolean;
	range: () => Range;
	show: (first: number, span: number) => void;
};
const left = 53,
	right = 15;
function channels(select: HTMLSelectElement, ids: number[], preferred: number) {
	select.replaceChildren(...ids.map((id) => new Option(`CH${id}`, String(id))));
	if (ids.includes(preferred)) select.value = String(preferred);
}
const reading = (n: number) => (Number.isFinite(n) ? n.toFixed(3) : "—");
export function recordedReference(
	canvas: HTMLCanvasElement,
	redraw: () => void,
	open: () => void,
	current: () => Frame | undefined,
	select: (a: number, b: number) => void,
	nav: Navigation,
) {
	const panel = node("#baseline"),
		title = node(".xy strong"),
		pair = node("#pair"),
		name = node("#base-name"),
		state = node("#base-state"),
		values = node("#base-values"),
		error = node("#base-error");
	const sourceTools = document.createElement("section");
	sourceTools.className = "comparison-sources";
	sourceTools.setAttribute("aria-label", "Comparison sources");
	const fromFile = document.createElement("button");
	fromFile.id = "compare-reference-file";
	fromFile.type = "button";
	fromFile.textContent = "Open as reference";
	fromFile.onclick = () => node("#load-base").click();
	const fromHistory = document.createElement("button");
	fromHistory.id = "compare-reference-history";
	fromHistory.type = "button";
	fromHistory.textContent = "From history";
	fromHistory.setAttribute("aria-haspopup", "dialog");
	fromHistory.onclick = () => node("#recorded-base").click();
	const sourceHint = document.createElement("small");
	sourceTools.append(sourceHint, fromFile, fromHistory);
	error.before(sourceTools);
	const file = node<HTMLInputElement>("#base-file"),
		input = node<HTMLSelectElement>("#base-live"),
		reference = node<HTMLSelectElement>("#base-ref"),
		alignment = node<HTMLSelectElement>("#base-align"),
		view = node<HTMLSelectElement>("#base-view"),
		limit = node<HTMLInputElement>("#base-limit"),
		shift = node<HTMLInputElement>("#base-shift"),
		stop = node<HTMLInputElement>("#base-stop"),
		quota = node<HTMLSelectElement>("#base-count"),
		post = node<HTMLSelectElement>("#base-post"),
		progress = node("#base-progress"),
		find = node<HTMLButtonElement>("#base-find");
	const remove = node<HTMLButtonElement>("#base-clear");
	remove.textContent = "Remove reference";
	const referenceFields = [
		...panel.querySelectorAll(".base-controls label"),
		node("#base-envelope"),
		progress,
	];
	const envelope = envelopeEditor(limit, invalidate);
	let saved: Frame | undefined,
		cached: Frame | undefined,
		result: Comparison | undefined,
		ids = "",
		first = 0,
		span = 1;
	let loading = 0;
	function visible() {
		return !!saved && view.value !== "xy";
	}
	for (let i = 0; i <= failureLimit; i++) {
		if (i) quota.add(new Option(String(i)));
		post.add(new Option(String(i)));
	}
	let counter: FailureQuota | undefined;
	function reset() {
		counter = undefined;
		progress.textContent = "";
	}
	function disarm() {
		stop.checked = false;
		reset();
	}
	stop.onchange = reset;
	quota.onchange = post.onchange = disarm;
	function mode() {
		disarm();
		const compare = visible();
		sourceHint.textContent = compare
			? "The tolerance check covers the whole frame, even when zoomed."
			: saved
				? "XY uses the current frame. Choose Overlay, Side by side or Signal − ref to compare with the loaded reference."
				: "XY plots one signal against another. Load a reference to compare waveforms over time.";
		for (const field of referenceFields)
			field.toggleAttribute("hidden", !compare);
		pair.hidden = compare;
		title.textContent = compare ? "Recorded reference" : "XY plot";
		canvas.toggleAttribute("data-recorded", compare);
		canvas.setAttribute(
			"aria-label",
			compare
				? "Recorded comparison in volts. Drag to select, shift-drag to pan."
				: "XY plot",
		);
		stop.disabled = !compare;
		find.hidden = !compare;
		state.hidden = values.hidden = !compare;
	}
	mode();
	function invalidate() {
		cached = undefined;
		result = undefined;
		disarm();
		redraw();
	}
	function use(frame: Frame, restore?: SavedComparison) {
		const live = current();
		if (!live) return;
		loading++;
		saved = frame;
		name.textContent = name.title = frame.name;
		error.hidden = true;
		panel.hidden = false;
		const trigger = live.trigger?.channel;
		const common =
			trigger &&
			frame.channels.includes(trigger) &&
			live.channels.includes(trigger)
				? trigger
				: (frame.channels.find((c) => live.channels.includes(c)) ??
					live.channels[0]);
		ids = live.channels.join();
		channels(input, live.channels, restore?.input ?? common);
		channels(reference, frame.channels, restore?.reference ?? common);
		alignment.value =
			restore?.alignment ??
			(live.triggered && live.trigger && frame.triggered && frame.trigger
				? "trigger"
				: "start");
		shift.value = String(restore?.shiftUs ?? 0);
		envelope.restore(
			(frame.values[0].length - 1) * frame.us,
			restore?.envelope,
		);
		view.value = restore?.mode ?? "overlay";
		if (restore) {
			limit.value = String(restore.tolerance);
			quota.value = String(restore.count);
			post.value = String(restore.post);
		}
		mode();
		cached = undefined;
		result = undefined;
		open();
		redraw();
	}
	function snapshot(): SavedComparison | undefined {
		if (
			!saved ||
			!visible() ||
			!shift.validity.valid ||
			!limit.validity.valid ||
			!Number.isFinite(shift.valueAsNumber) ||
			!Number.isFinite(limit.valueAsNumber)
		)
			return;
		return {
			frame: saved,
			mode: view.value as SavedComparison["mode"],
			input: Number(input.value),
			reference: Number(reference.value),
			alignment: alignment.value as Alignment,
			shiftUs: shift.valueAsNumber,
			tolerance: limit.valueAsNumber,
			envelope: envelope.points,
			count: Number(quota.value),
			post: Number(post.value),
		};
	}
	node("#load-base").onclick = () => file.click();
	file.onchange = async () => {
		const source = file.files?.[0];
		file.value = "";
		if (!source) return;
		const request = ++loading;
		error.hidden = true;
		try {
			if (source.size > sessionMiB * 1024 * 1024)
				throw Error(`Choose a session or CSV up to ${sessionMiB} MiB.`);
			const contents = await source.text();
			if (request === loading) use(load(contents, source.name).frame);
		} catch (e) {
			if (request !== loading) return;
			error.hidden = false;
			error.textContent = `Reference not loaded: ${e instanceof Error ? e.message : String(e)}`;
		}
	};
	remove.onclick = () => {
		loading++;
		saved = undefined;
		panel.hidden = error.hidden = true;
		mode();
		invalidate();
		fromFile.focus();
	};
	view.onchange = () => {
		mode();
		redraw();
	};
	for (const field of [input, reference, alignment, shift, limit])
		field.oninput = invalidate;
	function evaluate(frame: Frame) {
		if (!saved) throw Error("No recorded reference");
		if (cached === frame && result) return result;
		const key = frame.channels.join();
		if (key !== ids) {
			ids = key;
			const previous = Number(input.value);
			channels(input, frame.channels, previous);
			if (!frame.channels.includes(previous)) disarm();
		}
		cached = frame;
		result = compareSignals(frame, saved, {
			input: Number(input.value),
			reference: Number(reference.value),
			alignment: alignment.value as Alignment,
			shiftUs: shift.valueAsNumber,
			tolerance: limit.valueAsNumber,
			envelope: envelope.points,
		});
		return result;
	}
	function monitor(frame: Frame, marked: number) {
		const r = evaluate(frame);
		if (!stop.checked) return;
		counter ??= new FailureQuota(
			Math.min(Number(quota.value), failureLimit - marked),
			Number(post.value),
		);
		const result = counter.observe(r.firstFailure);
		progress.textContent = `${counter.failures}/${counter.limit} failed${counter.extra ? ` · ${result.after}/${counter.extra} after` : ""}`;
		return result;
	}
	find.onclick = () => {
		const i = result?.firstFailure;
		if (i !== undefined && i >= 0) select(i, i + 1);
	};
	function plot(
		frame: Frame,
		surface: Surface,
		start: number,
		count: number,
		cursor: number,
		region: Region | undefined,
		colors: string[],
	) {
		first = start;
		span = count;
		const r = evaluate(frame);
		find.disabled = !r.failures;
		stop.disabled = !stop.checked && (!!r.error || !r.compared);
		state.dataset.fail = String(!!r.failures);
		if (r.error !== undefined) {
			title.textContent = "Recorded reference";
			state.textContent = r.error;
			state.removeAttribute("title");
			values.textContent = "";
			return;
		}
		const verdict = r.failures
			? `FAIL · ${r.failures} outside`
			: r.compared === r.measured.length
				? "PASS"
				: r.compared
					? "Partial · no violations"
					: "No overlap · check alignment and shift";
		const summary = `${verdict} · ${r.compared}/${r.measured.length} · shift ${Number(r.shift.toPrecision(5))} µs${r.interpolated ? " · linear" : ""}`;
		const active = frame.acquisition;
		const baseline = saved?.acquisition;
		const a = active && correction(active.settings, Number(input.value) - 1);
		const b =
			baseline && correction(baseline.settings, Number(reference.value) - 1);
		const different =
			active &&
			baseline &&
			(active.profile !== baseline.profile ||
				a?.gain !== b?.gain ||
				a?.offset !== b?.offset);
		state.textContent = different
			? `Different voltage scales · ${summary}`
			: summary;
		state.title = `Full record · ${r.compared} paired samples · ${r.failures} outside tolerance`;
		values.textContent = `Ref ${reading(r.aligned[cursor])} · Δ ${reading(r.delta[cursor])} · RMS ${reading(r.rms)} · max |Δ| ${reading(r.compared ? r.peak : NaN)} V`;
		const delta = view.value === "delta",
			split = view.value === "split";
		title.textContent = delta
			? `CH${input.value} − REF${reference.value} · V`
			: split
				? `REF${reference.value} · V`
				: `CH${input.value} + dashed REF${reference.value} · V`;
		const range =
			Math.max(
				frame.ranges[r.lane],
				saved?.ranges[saved.channels.indexOf(Number(reference.value))] ?? 0,
			) * 6;
		paint(
			surface,
			r,
			first,
			span,
			cursor,
			region,
			range,
			colors[r.lane],
			delta,
			split,
			frame.us,
		);
	}
	const fraction = (e: MouseEvent) =>
		Math.max(
			0,
			Math.min(
				1,
				(e.clientX - canvas.getBoundingClientRect().left - left) /
					(canvas.clientWidth - left - right),
			),
		);
	canvas.onwheel = (e) => {
		if (visible()) {
			e.preventDefault();
			nav.zoom(e.deltaY < 0 ? 0.5 : 2, fraction(e));
		}
	};
	let drag:
		| { id: number; x: number; anchor: number; start: number; pan: boolean }
		| undefined;
	const pinching = pinchGesture(canvas, {
		area: () => ({
			left: canvas.getBoundingClientRect().left + left,
			width: canvas.clientWidth - left - right,
		}),
		begin() {
			if (!visible()) return;
			drag = undefined;
			return nav.range();
		},
		show: nav.show,
	});
	const index = (e: PointerEvent) =>
		first + Math.min(span - 1, Math.floor(span * fraction(e)));
	canvas.onpointerdown = (e) => {
		if (!visible() || drag || pinching() || e.button !== 0) return;
		canvas.setPointerCapture(e.pointerId);
		drag = {
			id: e.pointerId,
			x: e.clientX,
			anchor: index(e),
			start: first,
			pan: e.shiftKey || nav.panning(),
		};
	};
	canvas.onpointermove = (e) => {
		if (!drag || drag.id !== e.pointerId) return;
		const dx = e.clientX - drag.x;
		if (drag.pan)
			nav.move(drag.start - (dx * span) / (canvas.clientWidth - left - right));
		else if (Math.abs(dx) > 3) {
			const i = index(e);
			select(Math.min(i, drag.anchor), Math.max(i, drag.anchor) + 1);
		}
	};
	canvas.onpointerup = (e) => {
		if (drag?.id === e.pointerId && Math.abs(e.clientX - drag.x) <= 3)
			nav.cursor(index(e));
		drag = undefined;
	};
	canvas.onpointercancel = canvas.onlostpointercapture = () => {
		drag = undefined;
	};
	return {
		visible,
		use,
		snapshot,
		plot,
		monitor,
		reset,
		disarm,
		armed: () => visible() && stop.checked,
	};
}

function paint(
	{ ctx, w, h, text, line }: Surface,
	r: Extract<Comparison, { measured: Float64Array }>,
	first: number,
	span: number,
	cursor: number,
	region: Region | undefined,
	range: number,
	color: string,
	delta: boolean,
	split: boolean,
	us: number,
) {
	const width = w - left - right,
		height = h - 52,
		top = 18;
	if (width <= 0 || height <= 0) return;
	const x = (i: number) => left + ((i - first) * width) / span,
		y = (v: number) => top + height * (0.5 - v / (range * 2));
	const ticks = width < 360 ? 2 : 4;
	for (let j = 0; j <= ticks; j++) {
		const index = first + (span * j) / ticks,
			px = x(index);
		line(px, top, px, top + height);
		text(
			`${Number((index * us).toPrecision(5))}`,
			px,
			h - 16,
			undefined,
			j === ticks ? "right" : "center",
		);
	}
	text("µs", 5, h - 16);
	for (let j = -4; j <= 4; j++) {
		const v = (range * j) / 4,
			py = y(v);
		line(left, py, left + width, py, j === 0 ? "#625f55" : undefined);
		if (j % 2 === 0)
			text(`${Number(v.toPrecision(3))}`, left - 6, py, undefined, "right");
	}
	ctx.save();
	ctx.beginPath();
	ctx.rect(left, top, width, height);
	ctx.clip();
	if (region) {
		ctx.fillStyle = "#b9a7ff22";
		ctx.fillRect(x(region.start), top, x(region.end) - x(region.start), height);
	}
	const step = width / span;
	ctx.fillStyle = "#77dcb833";
	if (
		delta &&
		r.flatTolerance !== undefined &&
		r.compared === r.measured.length
	) {
		ctx.fillRect(
			left,
			y(r.flatTolerance),
			width,
			y(-r.flatTolerance) - y(r.flatTolerance),
		);
	} else {
		for (let i = first; i < first + span; i++) {
			if (!Number.isFinite(r.aligned[i])) continue;
			const ref = delta ? 0 : r.aligned[i];
			const upper = y(ref + r.aboveAt(i));
			ctx.fillRect(x(i), upper, step, y(ref - r.belowAt(i)) - upper);
		}
	}
	const path = (a: Float64Array) =>
		tracePath(ctx, a, first, span, left, width, y);
	ctx.lineWidth = 1.5;
	if (!split) {
		ctx.strokeStyle = color;
		path(delta ? r.delta : r.measured);
	}
	if (!delta) {
		ctx.strokeStyle = "#c9b8ff";
		if (!split) ctx.setLineDash([6, 4]);
		path(r.aligned);
		ctx.setLineDash([]);
	}
	ctx.fillStyle = "#ff887b";
	if (r.failures)
		for (let i = first; i < first + span; i++)
			if (r.delta[i] > r.aboveAt(i) || r.delta[i] < -r.belowAt(i)) {
				ctx.fillRect(x(i), top, Math.max(1, step), 4);
				ctx.fillRect(x(i) - 1, y(delta ? r.delta[i] : r.measured[i]) - 1, 2, 2);
			}
	ctx.setLineDash([4, 4]);
	line(x(cursor), top, x(cursor), top + height, "#efe9df");
	ctx.restore();
}
