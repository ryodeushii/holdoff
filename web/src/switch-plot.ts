import "./switch-plot.css";
import type { SimInput } from "./debounce.ts";
import { pinchGesture } from "./pinch.ts";
import type { Step, SwitchTrace, Thresholds } from "./switch-types.ts";
import { tracePath } from "./trace-samples.ts";

type PlotTrial = SimInput & {
	press: { end?: number };
	release: { end?: number };
};

const views = ["Full", "Press", "Release"] as const;
type View = (typeof views)[number] | "Custom";
const left = 64;
const right = 12;
const voltsTop = 34;
const voltsBottom = 148;
const digital = { high: 168, low: 184 };
const scanY = 205;
const output = { high: 226, low: 242 };
const axisY = 255;
const height = 290;
const instructions =
	"Drag to pan · Wheel or pinch to zoom · ←/→ samples · Shift + ←/→ pan · [ / ] scans";
const clamp = (n: number, min: number, max: number) =>
	Math.max(min, Math.min(n, max));
const number = (n: number, precision = 9) =>
	String(Number(n.toPrecision(precision)));
const contact = (pressed: boolean) => (pressed ? "pressed" : "released");

type Times = (i: number) => number;
type VoltageBounds = {
	low: number;
	high: number;
	firstGap: number;
	singletons: number[];
};

function after(time: number, length: number, at: Times, start = 0) {
	let end = length;
	while (start < end) {
		const mid = Math.floor((start + end) / 2);
		if (at(mid) <= time) start = mid + 1;
		else end = mid;
	}
	return start;
}

function button(label: string) {
	const el = document.createElement("button");
	el.type = "button";
	el.textContent = label;
	return el;
}

function line(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	x2: number,
	y2: number,
) {
	ctx.moveTo(x, y);
	ctx.lineTo(x2, y2);
}

function voltageBounds(values: Float64Array): VoltageBounds {
	let low = Infinity;
	let high = -Infinity;
	let firstGap = values.length;
	const singletons: number[] = [];
	for (let i = 0; i < values.length; i++) {
		if (!Number.isFinite(values[i])) {
			firstGap = Math.min(firstGap, i);
			continue;
		}
		low = Math.min(low, values[i]);
		high = Math.max(high, values[i]);
		if (!Number.isFinite(values[i - 1]) && !Number.isFinite(values[i + 1]))
			singletons.push(i);
	}
	return { low, high, firstGap, singletons };
}

export function switchPlot(root: HTMLElement) {
	root.classList.add("switch-plot");
	const toolbar = document.createElement("div");
	toolbar.className = "switch-plot-toolbar";
	const viewGroup = document.createElement("div");
	viewGroup.className = "switch-plot-views";
	viewGroup.setAttribute("role", "group");
	viewGroup.setAttribute("aria-label", "Time window");
	const viewButtons = views.map((view) => {
		const control = button(view);
		control.addEventListener("click", () => preset(view));
		return control;
	});
	viewGroup.append(...viewButtons);
	const zoomGroup = document.createElement("div");
	zoomGroup.className = "switch-plot-zoom";
	zoomGroup.setAttribute("role", "group");
	zoomGroup.setAttribute("aria-label", "Time zoom");
	const zoomOut = button("Zoom out");
	const zoomIn = button("Zoom in");
	zoomGroup.append(zoomOut, zoomIn);
	toolbar.append(viewGroup, zoomGroup);

	const frame = document.createElement("div");
	frame.className = "switch-plot-frame";
	frame.tabIndex = 0;
	frame.setAttribute("role", "slider");
	frame.setAttribute("aria-label", "Inspect switch trace time");
	frame.setAttribute("aria-description", instructions);
	const canvas = document.createElement("canvas");
	canvas.setAttribute("aria-hidden", "true");
	const ctx = canvas.getContext("2d");
	const cursor = document.createElement("div");
	cursor.className = "switch-plot-cursor";
	cursor.hidden = true;
	cursor.setAttribute("aria-hidden", "true");
	frame.append(canvas, cursor);
	const rails = document.createElement("div");
	rails.className = "switch-plot-rails";
	const lowRail = document.createElement("span");
	const highRail = document.createElement("span");
	rails.append(lowRail, highRail);
	const levels = document.createElement("span");
	levels.className = "switch-plot-levels";
	levels.textContent = "Upper digital level = pressed";
	rails.append(levels);
	const readout = document.createElement("div");
	readout.className = "switch-plot-readout";
	const hint = document.createElement("div");
	hint.className = "switch-plot-hint";
	hint.textContent = instructions;
	root.replaceChildren(toolbar, frame, rails, readout, hint);

	let trace: SwitchTrace | undefined;
	let thresholds: Thresholds;
	let trial: PlotTrial | undefined;
	let steps: Step[] = [];
	let bounds: VoltageBounds | undefined;
	let sampleUs = 0;
	const outputEdges: number[] = [];
	let max = 0;
	let first = 0;
	let last = 0;
	let selected = 0;
	let scanCount = 0;
	let observedUntil = 0;
	let width = 0;
	let mode: View = "Full";
	let painting = false;
	let drag: { id: number; x: number; first: number; span: number } | undefined;

	const plotWidth = () => Math.max(1, width - left - right);
	const span = () => Math.max(1, last - first);
	const x = (sample: number) =>
		left + ((sample - first) * plotWidth()) / span();
	const ratio = (x: number) => clamp((x - left) / plotWidth(), 0, 1);
	const scanAt = (i: number) => Math.min(max, steps[i].us / sampleUs);
	const outAt = (i: number) => outputEdges[i];
	const edgeAt = (i: number) => trial?.edges[i] ?? Infinity;

	function schedule() {
		if (painting) return;
		painting = true;
		requestAnimationFrame(() => {
			painting = false;
			paint();
			inspect();
		});
	}

	function inspect() {
		if (!trace) return;
		const sample = clamp(
			Math.floor(selected + 4 * Number.EPSILON * selected),
			0,
			max,
		);
		const value = trace.values[sample];
		const gap = !Number.isFinite(value);
		const index = after(selected, scanCount, scanAt) - 1;
		const step = selected <= observedUntil ? steps[index] : undefined;
		const atScan = step !== undefined && scanAt(index) === selected;
		const raw =
			trial && !gap && selected <= observedUntil
				? contact(
						atScan
							? step.pressed
							: after(selected, trial.edges.length, edgeAt) % 2 !== 0,
					)
				: "unavailable";
		const facts = [
			`${number(atScan ? step.us : selected * trace.us)} µs`,
			trace.values.length
				? `Sample ${sample} · ${gap ? "Gap" : `${number(value)} V`}`
				: "No samples",
			`Raw: ${raw}`,
			step
				? `${atScan ? "Scan" : "Last scan"} ${number(step.us)} µs: ${contact(step.pressed)} → ${contact(step.output)} · State ${number(step.state)}`
				: "No scan at or before cursor",
		];
		if (!step && scanCount && selected <= observedUntil)
			facts.push("Output: released (initial)");
		const text = facts.join("  |  ");
		if (readout.textContent !== text) readout.textContent = text;
		frame.setAttribute("aria-valuemin", String(first));
		frame.setAttribute("aria-valuemax", String(last));
		frame.setAttribute("aria-valuenow", String(selected));
		frame.setAttribute("aria-valuetext", text);
		cursor.hidden = !trace.values.length || !width;
		cursor.style.left = `${x(selected)}px`;
	}

	function drawLogic(
		ctx: CanvasRenderingContext2D,
		count: number,
		at: Times,
		lane: typeof digital,
		end: number,
	) {
		if (end < first) return;
		const dense = count > plotWidth() * 4;
		const level = (edges: number) => (edges % 2 ? lane.high : lane.low);
		let i = after(first, count, at);
		// Include a transition at the viewport boundary when the preceding level is known.
		if (i && at(i - 1) === first) i--;
		ctx.beginPath();
		ctx.moveTo(x(first), level(i));
		while (i < count && at(i) <= end) {
			const sample = at(i);
			const col = x(sample);
			ctx.lineTo(col, level(i));
			ctx.lineTo(col, level(i + 1));
			if (dense) {
				// Keep the first and last transitions of a crowded pixel, without shifting either in time.
				const boundary = Math.min(
					end,
					first + ((Math.floor(col - left) + 1) * span()) / plotWidth(),
				);
				const next = after(boundary, count, at, i + 1) - 1;
				if (next > i) {
					const endX = x(at(next));
					ctx.lineTo(endX, level(i + 1));
					ctx.lineTo(endX, level(next + 1));
					i = next;
				}
			}
			i++;
		}
		ctx.lineTo(x(end), level(i));
		ctx.stroke();
	}

	function paint() {
		if (!trace || !ctx || !bounds) return;
		const { singletons } = bounds;
		const isolatedAt = (i: number) => singletons[i];
		width = canvas.clientWidth;
		if (width <= left + right) return;
		const scale = window.devicePixelRatio || 1;
		const pixelWidth = Math.round(width * scale);
		const pixelHeight = Math.round(height * scale);
		if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
		if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
		ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
		ctx.clearRect(0, 0, width, height);
		const style = getComputedStyle(root);
		const color = (name: string) => style.getPropertyValue(name);
		const ink = color("--switch-plot-ink");
		const grid = color("--switch-plot-grid");
		const voltageColor = color("--switch-plot-volts");
		const outputColor = color("--switch-plot-output");
		const mono = color("--mono") || "monospace";
		const far = width - right;
		const rails = [
			{ value: thresholds.low, dash: [2, 4] },
			{ value: thresholds.high, dash: [7, 4] },
		].filter(({ value }) => Number.isFinite(value));
		let low = bounds.low;
		let high = bounds.high;
		for (const { value } of rails) {
			low = Math.min(low, value);
			high = Math.max(high, value);
		}
		if (low === Infinity) {
			low = -1;
			high = 1;
		}
		const padding = (high - low) * 0.1 || 0.1;
		const bottomV = low - padding;
		const topV = high + padding;
		const y = (v: number) =>
			voltsBottom -
			((v - bottomV) / (topV - bottomV)) * (voltsBottom - voltsTop);
		ctx.strokeStyle = grid;
		ctx.fillStyle = ink;
		ctx.lineWidth = 1;
		ctx.font = `11px ${mono}`;
		ctx.textBaseline = "middle";
		ctx.textAlign = "right";
		ctx.beginPath();
		ctx.fillText("Volts", left - 7, voltsTop - 17);
		for (const v of [topV, (low + high) / 2, bottomV]) {
			line(ctx, left, y(v), far, y(v));
			ctx.fillText(number(v, 4), left - 7, y(v), left - 12);
		}
		for (const [label, row] of [
			["Raw", digital.low],
			["Scans", scanY],
			["Output", output.low],
		] as const) {
			ctx.fillText(label, left - 7, row);
			line(ctx, left, row, far, row);
		}
		line(ctx, left, axisY, far, axisY);
		const unit = last * trace.us >= 1000 ? 1000 : 1;
		const divisions = Math.max(2, Math.floor(plotWidth() / 106));
		for (let i = 0; i <= divisions; i++) {
			if (first === last && i) break;
			const sample = first + ((last - first) * i) / divisions;
			const col = x(sample);
			line(ctx, col, voltsTop, col, axisY);
			ctx.textAlign = i === 0 ? "left" : i === divisions ? "right" : "center";
			ctx.fillText(
				number((sample * trace.us) / unit),
				col,
				axisY + 13,
				plotWidth() / divisions - 6,
			);
		}
		ctx.textAlign = "center";
		ctx.fillText(
			`Time from record start (${unit === 1000 ? "ms" : "µs"})`,
			(left + far) / 2,
			height - 8,
		);
		ctx.stroke();

		ctx.save();
		ctx.beginPath();
		ctx.rect(left - 1, 0, plotWidth() + 2, axisY);
		ctx.clip();
		ctx.strokeStyle = ink;
		for (const { value, dash } of rails) {
			ctx.setLineDash(dash);
			ctx.beginPath();
			line(ctx, left, y(value), far, y(value));
			ctx.stroke();
		}
		ctx.setLineDash([]);
		ctx.strokeStyle = voltageColor;
		ctx.fillStyle = voltageColor;
		ctx.lineWidth = 1.5;
		const count = Math.min(last + 1, trace.values.length) - first;
		tracePath(
			ctx,
			trace.values,
			first,
			count,
			left,
			(count * plotWidth()) / span(),
			y,
		);
		for (
			let i = after(first, bounds.singletons.length, isolatedAt);
			i < bounds.singletons.length && isolatedAt(i) < last;
			i++
		) {
			const sample = isolatedAt(i);
			ctx.fillRect(x(sample) - 1, y(trace.values[sample]) - 1, 2, 2);
		}
		if (
			Number.isFinite(trace.values[first]) &&
			(first === last || !Number.isFinite(trace.values[first + 1]))
		) {
			ctx.fillRect(left - 1, y(trace.values[first]) - 1, 2, 2);
		}
		if (
			first !== last &&
			Number.isFinite(trace.values[last]) &&
			!Number.isFinite(trace.values[last - 1])
		) {
			ctx.fillRect(far - 1, y(trace.values[last]) - 1, 2, 2);
		}

		const visibleEnd = Math.min(last, observedUntil);
		if (trial) {
			ctx.strokeStyle = color("--switch-plot-raw");
			drawLogic(ctx, trial.edges.length, edgeAt, digital, visibleEnd);
		}
		if (scanCount) {
			ctx.strokeStyle = ink;
			ctx.lineWidth = 1;
			ctx.beginPath();
			for (
				let i = after(
					first - 4 * Number.EPSILON * Math.max(1, first),
					scanCount,
					scanAt,
				);
				i < scanCount && scanAt(i) <= visibleEnd;
			) {
				const col = x(scanAt(i));
				line(ctx, col, scanY - 5, col, scanY + 5);
				const boundary =
					first + ((Math.floor(col - left) + 1) * span()) / plotWidth();
				i = after(boundary, scanCount, scanAt, i + 1);
			}
			ctx.stroke();
			ctx.strokeStyle = outputColor;
			ctx.lineWidth = 1.5;
			drawLogic(ctx, outputEdges.length, outAt, output, visibleEnd);
		}
		if (trial) {
			ctx.strokeStyle = ink;
			ctx.fillStyle = ink;
			ctx.lineWidth = 1;
			ctx.setLineDash([3, 5]);
			ctx.beginPath();
			let labelEnd = -Infinity;
			for (const [label, sample] of [
				["Press", trial.press.start],
				["Release", trial.release.start],
			] as const) {
				if (sample < first || sample > visibleEnd) continue;
				const col = x(sample);
				line(ctx, col, voltsTop - 8, col, digital.low + 5);
				const size = ctx.measureText(label).width;
				const labelX = clamp(col + 4, left, far - size);
				ctx.textAlign = "left";
				ctx.fillText(
					label,
					labelX,
					labelX < labelEnd + 5 ? voltsTop - 10 : voltsTop - 23,
				);
				labelEnd = labelX + size;
			}
			ctx.stroke();
		}
		ctx.restore();
	}

	function windowTo(start: number, size: number, view: View) {
		const duration = clamp(Math.round(size), Math.min(1, max), max);
		first = clamp(Math.round(start), 0, max - duration);
		last = first + duration;
		selected = clamp(selected, first, last);
		mode = duration === max && view === "Custom" ? "Full" : view;
		for (const [i, control] of viewButtons.entries()) {
			control.setAttribute("aria-pressed", String(mode === views[i]));
			control.disabled = i !== 0 && !trial;
		}
		zoomOut.disabled = duration === max;
		zoomIn.disabled = duration <= 1;
		schedule();
	}

	function preset(view: View) {
		if (!trace) return;
		const event =
			view === "Press"
				? trial?.press
				: view === "Release"
					? trial?.release
					: undefined;
		if (!event) {
			windowTo(0, max, "Full");
			return;
		}
		const end =
			event.end === undefined
				? event.start
				: Math.max(event.start, event.end - 1);
		const pad = Math.max(
			4,
			Math.ceil(
				Math.max(end - event.start, thresholds.holdUs / trace.us) * 0.25,
			),
		);
		selected = event.start;
		windowTo(event.start - pad, end - event.start + 2 * pad, view);
	}

	function zoom(factor: number, fraction: number) {
		const target = Math.round(span() * factor);
		const size = clamp(
			factor < 1 ? Math.min(target, span() - 1) : Math.max(target, span() + 1),
			Math.min(1, max),
			max,
		);
		if (size === last - first) return;
		windowTo(first + (last - first - size) * fraction, size, "Custom");
	}

	zoomIn.addEventListener("click", () => zoom(0.5, 0.5));
	zoomOut.addEventListener("click", () => zoom(2, 0.5));
	frame.addEventListener(
		"wheel",
		(event) => {
			if (!trace || !event.deltaY) return;
			const local = event.clientX - canvas.getBoundingClientRect().left;
			if (
				local < left ||
				local > width - right ||
				(event.deltaY < 0 ? zoomIn.disabled : zoomOut.disabled)
			)
				return;
			event.preventDefault();
			zoom(event.deltaY < 0 ? 0.75 : 4 / 3, ratio(local));
		},
		{ passive: false },
	);

	function point(event: PointerEvent) {
		const rect = canvas.getBoundingClientRect();
		const local = event.clientX - rect.left;
		const time = first + (last - first) * ratio(local);
		if (Math.abs(event.clientY - rect.top - scanY) <= 10) {
			const next = after(time, scanCount, scanAt);
			const before = next > 0 ? scanAt(next - 1) : -Infinity;
			const following = next < scanCount ? scanAt(next) : Infinity;
			const nearest = time - before < following - time ? before : following;
			if (
				nearest >= first &&
				nearest <= last &&
				Math.abs(x(nearest) - local) <= 6
			)
				return nearest;
		}
		return Math.round(time);
	}

	const pinching = pinchGesture(frame, {
		area: () => ({
			left: canvas.getBoundingClientRect().left + left,
			width: plotWidth(),
		}),
		begin() {
			if (!trace || max < 2) return;
			drag = undefined;
			return { first, span: last - first, size: max, minimum: 1 };
		},
		show: (start, size) => windowTo(start, size, "Custom"),
	});
	frame.addEventListener("pointerdown", (event) => {
		if (!trace || event.button !== 0 || !event.isPrimary) return;
		frame.focus({ preventScroll: true });
		drag = { id: event.pointerId, x: event.clientX, first, span: last - first };
		frame.setPointerCapture(event.pointerId);
		selected = point(event);
		inspect();
	});
	frame.addEventListener("pointermove", (event) => {
		if (!trace || !event.isPrimary || pinching()) return;
		if (drag?.id === event.pointerId && drag.span < max) {
			const start = clamp(
				Math.round(
					drag.first + ((drag.x - event.clientX) * drag.span) / plotWidth(),
				),
				0,
				max - drag.span,
			);
			if (start !== first && Math.abs(event.clientX - drag.x) > 2)
				windowTo(start, drag.span, "Custom");
		}
		const next = point(event);
		if (next !== selected) {
			selected = next;
			inspect();
		}
	});
	frame.addEventListener("lostpointercapture", () => {
		drag = undefined;
	});

	frame.addEventListener("keydown", (event) => {
		if (!trace || event.ctrlKey || event.metaKey || event.altKey) return;
		const direction =
			event.key === "ArrowLeft" || event.key === "ArrowDown"
				? -1
				: event.key === "ArrowRight" || event.key === "ArrowUp"
					? 1
					: 0;
		if (direction && event.shiftKey) {
			windowTo(
				first + direction * Math.max(1, Math.round(span() / 5)),
				last - first,
				"Custom",
			);
		} else if (direction) {
			selected =
				direction > 0 ? Math.floor(selected) + 1 : Math.ceil(selected) - 1;
		} else if (event.key === "Home" || event.key === "End") {
			selected = event.key === "Home" ? first : last;
		} else if (event.key === "]" || event.key === "[") {
			let i = after(selected, scanCount, scanAt);
			if (event.key === "[") {
				i--;
				if (i >= 0 && scanAt(i) === selected) i--;
			}
			if (i >= 0 && i < scanCount) selected = scanAt(i);
		} else return;
		event.preventDefault();
		selected = clamp(selected, 0, max);
		if (selected < first || selected > last) {
			windowTo(
				selected < first ? Math.floor(selected) : Math.ceil(selected) - span(),
				last - first,
				"Custom",
			);
		}
		inspect();
	});
	new ResizeObserver(schedule).observe(canvas);

	function clear() {
		trace = undefined;
		trial = undefined;
		steps = [];
		bounds = undefined;
		outputEdges.length = 0;
		scanCount = 0;
		if (drag && frame.hasPointerCapture(drag.id))
			frame.releasePointerCapture(drag.id);
		drag = undefined;
		ctx?.clearRect(0, 0, canvas.width, canvas.height);
		cursor.hidden = true;
		frame.tabIndex = -1;
		frame.setAttribute("aria-disabled", "true");
		for (const attr of [
			"aria-valuemin",
			"aria-valuemax",
			"aria-valuenow",
			"aria-valuetext",
		])
			frame.removeAttribute(attr);
		for (const control of viewButtons) {
			control.disabled = true;
			control.setAttribute("aria-pressed", "false");
		}
		zoomOut.disabled = true;
		zoomIn.disabled = true;
		rails.hidden = true;
		hint.hidden = true;
		readout.textContent = "No trace selected";
	}

	clear();
	return {
		clear,
		update(
			nextTrace: SwitchTrace,
			nextThresholds: Thresholds,
			nextTrial: PlotTrial | undefined,
			nextSteps: Step[],
		) {
			const changedTrace =
				!trace ||
				trace.id !== nextTrace.id ||
				trace.values !== nextTrace.values ||
				trace.us !== nextTrace.us;
			const changedTrial = trial !== nextTrial;
			trace = nextTrace;
			thresholds = nextThresholds;
			trial = nextTrial;
			steps = nextSteps;
			sampleUs = nextTrace.us;
			max = Math.max(0, trace.values.length - 1);
			if (changedTrace || !bounds) bounds = voltageBounds(trace.values);
			observedUntil = bounds.firstGap > max ? max : bounds.firstGap - 1;
			frame.tabIndex = 0;
			frame.removeAttribute("aria-disabled");
			rails.hidden = false;
			hint.hidden = false;
			scanCount = after(observedUntil, steps.length, scanAt);
			outputEdges.length = 0;
			let pressed = false;
			for (let i = 0; i < scanCount; i++) {
				if (steps[i].output === pressed) continue;
				pressed = steps[i].output;
				outputEdges.push(scanAt(i));
			}
			lowRail.textContent = Number.isFinite(thresholds.low)
				? `Low threshold ${number(thresholds.low)} V`
				: "Low threshold unavailable";
			highRail.textContent = Number.isFinite(thresholds.high)
				? `High threshold ${number(thresholds.high)} V`
				: "High threshold unavailable";
			if (changedTrace) {
				selected = Math.max(0, trial?.press.start ?? 0);
				preset("Full");
			} else if (changedTrial && mode !== "Custom") preset(mode);
			else windowTo(first, last - first, mode);
		},
	};
}
