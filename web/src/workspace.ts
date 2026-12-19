import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import "./shell.css";
import { createAnalysis } from "./analysis.ts";
import { annotations } from "./annotations.ts";
import { axisZoom, tickDigits } from "./axis-zoom.ts";
import { displayQualitySummary } from "./capture-quality.ts";
import { shiftGroup, timeGate } from "./cursor-tools.ts";
import { node } from "./dom.ts";
import { displayTiming, edgeTiming } from "./edge-timing.ts";
import { evaluate } from "./expressions.ts";
import type { GateTraces } from "./gate-data.ts";
import { lab } from "./lab.ts";
import { defaults as defaultColors } from "./layout-data.ts";
import { levelHandle, parseVolts } from "./level.ts";
import { mathEditor } from "./math-editor.ts";
import {
	autoBound,
	type MathLabel,
	mathColors,
	mathLabels,
	maxTraces,
} from "./math-traces.ts";
import { arithmetic } from "./measure.ts";
import { compareBurst } from "./overlay.ts";
import { pinchGesture, type Range } from "./pinch.ts";
import { powerPanel } from "./power.ts";
import { type DisplayResult, processing } from "./processing.ts";
import { readings } from "./readings.ts";
import type { Frame, View } from "./record.ts";
import { recordedReference } from "./recorded-reference.ts";
import { timeLabel } from "./settings.ts";
import { tools } from "./tools.ts";
import { snapSample, tracePath } from "./trace-samples.ts";
import { nominal, quantity } from "./units.ts";

const trace = node<HTMLCanvasElement>("#trace"),
	phase = node<HTMLCanvasElement>("#phase"),
	overview = node<HTMLCanvasElement>("#overview");
const main = node("main");
const threshold = levelHandle();
const edgeToggle = node<HTMLButtonElement>("#edge-toggle"),
	edgeInfo = node("#edge-info"),
	edgeJump = node<HTMLButtonElement>("#edge-jump");
let measuredEdge: ReturnType<typeof edgeTiming>;
function updateTiming(frame: Frame) {
	measuredEdge = edgeTiming(frame);
	const t = frame.trigger;
	const eligible = frame.triggered && t && !frame.acquisition?.settings.mode;
	node("#edge-level").textContent = eligible
		? `CH${t.channel} ${t.falling ? "falling" : "rising"} at ${nominal(t.level, "V")}`
		: "Requires an edge-triggered record";
	node("#edge-offset").textContent = measuredEdge
		? `Edge − T ${displayTiming(measuredEdge.offsetUs, frame.us)}`
		: eligible
			? "No crossing found"
			: "—";
	node("#edge-step").textContent = `Sample interval ${displayTiming(frame.us)}`;
	node("#edge-time").textContent =
		`Crossing ${measuredEdge ? displayTiming(measuredEdge.sample * frame.us, frame.us) : "—"}`;
	node("#edge-sample").textContent =
		`Sample ${measuredEdge ? measuredEdge.sample.toFixed(2) : "—"}`;
	edgeJump.disabled = !measuredEdge;
}
edgeToggle.onclick = () => {
	edgeInfo.hidden = !edgeInfo.hidden;
	edgeToggle.setAttribute("aria-expanded", String(!edgeInfo.hidden));
	if (current && !edgeInfo.hidden) updateTiming(current);
	else measuredEdge = undefined;
	draw();
};
edgeJump.onclick = () => {
	if (!measuredEdge) return;
	region = undefined;
	cursor = Math.round(measuredEdge.sample);
	move(cursor - span / 2);
};
export function setThreshold(
	channel: number,
	value: number,
	commit: (value: number) => void,
) {
	threshold.configure(channel, value, commit);
	if (current && !record.hidden && document.body.dataset.mode !== "generator")
		waveform();
}
export function selectInterval(start: number, end: number) {
	if (start < 0 || end <= start || end > size) return;
	region = { start, end };
	cursor = start;
	if (end - start > span) span = end - start;
	if (start < first || end > first + span) move((start + end - span) / 2);
	else draw();
}
const analysis = createAnalysis(node("#analysis"), selectInterval);
const labRoot = node("#lab");
type Evidence = { name: string; time: number };
let openEvidence: (point: Evidence) => void;
export function bindEvidence(open: (point: Evidence) => void) {
	openEvidence = open;
}
const advanced = lab(labRoot, selectInterval, (point) => openEvidence(point));
export const bindAudit = advanced.bindAudit;
export const testDraft = advanced.testDraft;
const notes = annotations(selectInterval, draw);
const table = readings(node("#metrics"));
const quality = node<HTMLDetailsElement>("#capture-quality");
let qualityGate:
	| { frame: Frame; start: number; end: number; selected: boolean }
	| undefined;
quality.ontoggle = () => {
	if (quality.open) draw();
	else qualityGate = undefined;
};
const snap = node<HTMLSelectElement>("#snap");
const snapChannel = node<HTMLSelectElement>("#snap-channel");
const track = node<HTMLButtonElement>("#crosshair");
const positioning = node<HTMLButtonElement>("#position-y");
const target = node<HTMLSelectElement>("#move-channel");
const zoomRegion = node<HTMLButtonElement>("#zoom-region");
let display: DisplayResult;
let units: string[] = [];
const processor = processing(node("#processing"), () => {
	volts = undefined;
	voltage.value = "";
	updateLevels();
	refreshTraces();
});
const mathRoot = node("#expressions");
const bounds = [0, 0, 0];
const formulas = mathEditor(mathRoot, (slot, changed) => {
	if (slot < 0) bounds.fill(0);
	else bounds[slot] = 0;
	if (changed) {
		if (slot <= 0) math.value = formulas.expression() ? "custom" : "";
		if (
			typeof volts?.channel === "string" &&
			(slot < 0 || volts.channel === mathLabels[slot])
		)
			clearMathCursor();
	}
	setMath();
});
const power = powerPanel(node("#power"), (expressions) => {
	formulas.restore(expressions);
	math.value = "custom";
	bounds.fill(0);
	if (typeof volts?.channel === "string") clearMathCursor();
	setMath();
});
let channelNames = ["", "", "", ""];
function updateLegend() {
	const legend = node("#signal-names");
	legend.replaceChildren();
	for (const ch of current?.channels ?? []) {
		const name = channelNames[ch - 1];
		if (!name) continue;
		const item = document.createElement("span");
		item.textContent = `CH${ch} · ${name}`;
		item.style.color = palette[ch - 1];
		legend.append(item);
	}
}
tools(draw, (p) => {
	channelNames = p.names;
	for (const [i, color] of p.colors.entries()) {
		palette[i] = color;
		document.documentElement.style.setProperty(`--channel-${i + 1}`, color);
	}
	table.favorites(p.favorites);
	updateLegend();
	if (current) {
		for (const [i, ch] of current.channels.entries())
			colors[i] = palette[ch - 1];
		table.columns(labels, colors, units);
		updateLevels();
	}
});
const modes = [
	...document.querySelectorAll<HTMLButtonElement>("nav button[data-mode]"),
];
const math = node<HTMLSelectElement>("#math");
const shifts = new Array<number>(maxTraces).fill(0);
const markers: number[] = [];
const lock = node<HTMLButtonElement>("#lock");
const loupe = node<HTMLCanvasElement>("#loupe");
let labels: string[] = [];
let inputs = 0;
let reference: Float64Array[] | undefined;
let gateTraces: GateTraces | undefined;
let referenceRevision = 0;
const pin = node("#reference");
const ideal = node<HTMLButtonElement>("#ideal"),
	difference = node<HTMLButtonElement>("#difference");
let comparison: ReturnType<typeof compareBurst>;
const pressed = (button: HTMLButtonElement) =>
	button.getAttribute("aria-pressed") === "true";
for (const button of [ideal, difference])
	button.onclick = () => {
		button.setAttribute("aria-pressed", String(!pressed(button)));
		draw();
	};
function showComparison(frame: Frame, view?: View) {
	const g = frame.generator;
	node("#comparison").hidden = !g;
	comparison = undefined;
	if (!g) return;
	comparison = compareBurst(g, frame.values[0], frame.us);
	node("#request").textContent =
		`${g.shape} · ${nominal(g.hz, "Hz")} · ${nominal(g.vpp, "V")}pp · ${nominal(g.offset, "V")} DC`;
	ideal.disabled = difference.disabled = !comparison;
	ideal.setAttribute(
		"aria-pressed",
		String(!!comparison && (view?.overlay?.ideal ?? true)),
	);
	difference.setAttribute(
		"aria-pressed",
		String(!!comparison && (view?.overlay?.difference ?? false)),
	);
	const errors = node("#errors");
	if (!comparison) {
		errors.textContent = "Not enough resolved samples to align";
		return;
	}
	const { amplitudeError, frequencyError, rms, drift, thd } = comparison;
	if (g.shape === "Arbitrary") {
		errors.textContent = `Best phase fit · ΔVpp ${quantity(amplitudeError, "V")} · RMS error ${quantity(rms, "V")}`;
		errors.title =
			"Cyclic fit to the requested table. Trigger delay and frequency drift are not inferred.";
		return;
	}
	const format = (n: number | undefined, unit: string) =>
		quantity(n ?? Number.NaN, unit);
	errors.textContent = `Full record · ΔVpp ${format(amplitudeError, "V")} · Δf ${format(frequencyError, "Hz")} · RMS error ${format(rms, "V")} · Phase drift ${format(drift, "°")}${g.shape === "Sine" ? ` · THD₂–₅ ${format(thd, "%")}` : ""}`;
	errors.title =
		"Ideal aligned to the rising midpoint nearest the center. Drift is measured between first and last rising edges, not absolute phase. THD uses harmonics 2–5.";
}
const record = node("#record");
let current: Frame | undefined;
const palette = [...defaultColors, ...mathColors];
let colors: string[] = [];
const less = node<HTMLButtonElement>("#less"),
	more = node<HTMLButtonElement>("#more");
const axis = "#aaa49a";
const grid = "#302f2b";
const ink = "#efebe2";
let size = 4096,
	us = 0.8;
let data: Float64Array[] = [];
let first = 0,
	span = size,
	cursor = size / 2;
let limits: number[][] = [];
function surface(canvas: HTMLCanvasElement) {
	const w = canvas.clientWidth,
		h = canvas.clientHeight;
	const d = devicePixelRatio;
	if (
		canvas.width !== Math.round(w * d) ||
		canvas.height !== Math.round(h * d)
	) {
		canvas.width = Math.round(w * d);
		canvas.height = Math.round(h * d);
	}
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Canvas unavailable");
	const ctx = context;
	ctx.setTransform(d, 0, 0, d, 0, 0);
	ctx.clearRect(0, 0, w, h);
	ctx.font = '11px "Geist Mono Variable"';
	ctx.textBaseline = "middle";
	function line(x: number, y: number, x2: number, y2: number, color = grid) {
		ctx.strokeStyle = color;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineTo(x2, y2);
		ctx.stroke();
	}
	function text(
		value: string,
		x: number,
		y: number,
		color = axis,
		align: CanvasTextAlign = "left",
	) {
		ctx.fillStyle = color;
		ctx.textAlign = align;
		ctx.fillText(value, x, y);
	}
	return { ctx, w, h, line, text };
}
function geometry() {
	const left = trace.clientWidth < 520 ? 51 : 76;
	return { left, width: trace.clientWidth - left - 23 };
}
type Region = { start: number; end: number };
let region: Region | undefined;
const voltage = node<HTMLSelectElement>("#voltage");
const levels = node("#levels");
const lockV = node("#lock-v");
const fields = {
	y1: node<HTMLInputElement>("#y1"),
	y2: node<HTMLInputElement>("#y2"),
};
let volts: View["voltage"];
const handles = { y1: 0, y2: 0 };
let voltsPerPixel = 0;
function updateLevels() {
	levels.hidden = !volts;
	if (!volts) return;
	const delta = Math.abs(volts.y2 - volts.y1);
	fields.y1.value = String(Number(volts.y1.toPrecision(8)));
	fields.y2.value = String(Number(volts.y2.toPrecision(8)));
	const unit = units[voltage.selectedIndex - 1] ?? "V";
	for (const label of levels.querySelectorAll("[data-level-unit]"))
		label.textContent = unit;
	node("#lock-v").textContent = `Lock Δ${unit}`;
	node("#swing").textContent =
		`Δ${unit} ${quantity(delta, unit, { digits: 5 })}`;
	lockV.setAttribute("aria-pressed", String(volts.locked));
	levels.style.color = colors[voltage.selectedIndex - 1];
}
function fitLevels() {
	const c = voltage.selectedIndex - 1;
	if (!current || c < 0) volts = undefined;
	else {
		let lo = Infinity,
			hi = -Infinity;
		for (
			let i = region?.start ?? first;
			i < (region?.end ?? first + span);
			i++
		) {
			const v = data[c][i];
			if (!Number.isFinite(v)) continue;
			lo = Math.min(lo, v);
			hi = Math.max(hi, v);
		}
		if (lo >= hi) {
			lo = -limits[c][1] / 6;
			hi = limits[c][1] / 6;
		}
		volts = {
			channel: c >= inputs ? (labels[c] as MathLabel) : current.channels[c],
			y1: lo,
			y2: hi,
			locked: false,
		};
	}
	updateLevels();
	draw();
}
voltage.onchange = fitLevels;
node("#extrema").onclick = fitLevels;
lockV.onclick = () => {
	if (volts) {
		volts.locked = !volts.locked;
		updateLevels();
	}
};
type Level = "y1" | "y2";
function setLevel(
	key: Level,
	value: number,
	base: NonNullable<View["voltage"]>,
) {
	const change = value - base[key];
	const next = { ...base };
	if (base.locked) {
		next.y1 += change;
		next.y2 += change;
	}
	next[key] = value;
	if (Math.abs(next.y1) < 1e9 && Math.abs(next.y2) < 1e9) volts = next;
	updateLevels();
	waveform();
}
for (const key of ["y1", "y2"] as const)
	fields[key].onchange = () => {
		if (!volts) return;
		const text = fields[key].value.trim();
		const value =
			units[voltage.selectedIndex - 1] === "V"
				? parseVolts(text)
				: text
					? Number(text)
					: NaN;
		if (Number.isFinite(value)) setLevel(key, value, volts);
		else updateLevels();
	};
let pan = false;
const selectButton = node<HTMLButtonElement>("#select");
const panButton = node<HTMLButtonElement>("#pan");
const clearButton = node<HTMLButtonElement>("#clear");
const summary = node("#region");
const extent = node("#extent");
function rangeOverlay(
	ctx: CanvasRenderingContext2D,
	left: number,
	width: number,
	top: number,
	height: number,
	start: number,
	count: number,
	handles: boolean,
) {
	if (!region || region.end <= start || region.start >= start + count) return;
	const x1 = left + ((region.start - start) * width) / count;
	const x2 = left + ((region.end - start) * width) / count;
	const x = Math.max(left, x1);
	ctx.fillStyle = "rgba(174,151,255,0.15)";
	ctx.fillRect(x, top, Math.min(left + width, x2) - x, height);
	if (!handles) return;
	ctx.fillStyle = "#b9a7ff";
	for (const [i, boundary] of [x1, x2].entries()) {
		if (boundary < left || boundary > left + width) continue;
		ctx.fillRect(boundary - 0.75, top, 1.5, height);
		const tag = boundary + (i === 0 ? -17 : 0);
		ctx.fillStyle = "#b9a7ff";
		ctx.fillRect(tag, top + height - 18, 17, 18);
		ctx.fillStyle = "#141312";
		ctx.textAlign = "center";
		ctx.fillText(i === 0 ? "A" : "B", tag + 8.5, top + height - 9);
		ctx.fillStyle = "#b9a7ff";
	}
}
function waveform() {
	const { ctx, w, h, line, text } = surface(trace);
	const { left, width } = geometry();
	const timeline = document.body.dataset.mode === "timeline";
	const compare = document.body.dataset.mode === "compare" || display.overlay;
	const top = timeline ? 35 : 18;
	const height = h - top - 34;
	// Group densely packed hardware divisions when fitting deep records.
	const step =
		span < 1000
			? span / (width < 460 ? 4 : 8)
			: 250 * Math.max(1, Math.ceil((span * 16) / (250 * width)));
	const divisions = span / step;
	node("#interval").textContent =
		`${span.toLocaleString("en-US")} pts · ${timeLabel(span * us)} · ${timeLabel(step * us)}/div`;
	const every = Math.max(1, Math.ceil((divisions * 68) / width));
	const unit = span * us >= 1000 ? "ms" : span * us >= 1 ? "µs" : "ns";
	const factor = unit === "ms" ? 0.001 : unit === "ns" ? 1000 : 1;
	for (let t = 0; t <= divisions; t++) {
		const x = left + (width * t) / divisions;
		line(x, top, x, top + height);
		if (t % every !== 0) continue;
		text(
			`${Number(((first + (t * span) / divisions) * us * factor).toFixed(3))}`,
			x,
			timeline ? 15 : h - 16,
			axis,
			"center",
		);
	}
	text(unit, 9, timeline ? 15 : h - 16);
	const triggerIndex = current?.trigger?.sample ?? Math.floor(size / 2);
	if (
		current?.triggered &&
		first <= triggerIndex &&
		first + span > triggerIndex
	) {
		const tx = left + ((triggerIndex - first) * width) / span;
		line(tx, top, tx, top + height, "#8a6936");
		text("T", tx + 8, top + 9, colors[0]);
	}
	if (
		!timeline &&
		measuredEdge &&
		measuredEdge.sample >= first &&
		measuredEdge.sample < first + span
	) {
		const x = left + ((measuredEdge.sample - first) * width) / span;
		ctx.save();
		ctx.setLineDash([3, 4]);
		line(x, top, x, top + height, "#66e1d0");
		ctx.restore();
		text("E", x - 5, top + 9, "#66e1d0", "right");
	}
	rangeOverlay(ctx, left, width, top, height, first, span, true);
	markers.length = 0;
	const source = current?.channels.indexOf(threshold.source + 1) ?? -1;
	const editable =
		source >= 0 &&
		!volts &&
		data[source] === current?.values[source] &&
		units[source] === "V";
	if (!editable) threshold.hide();
	for (let c = 0; c < data.length; c++) {
		const [low, high] = limits[c];
		const lane = compare ? height : height / data.length;
		const y0 = compare ? top : top + lane * c;
		const y = (v: number) =>
			y0 + (lane * (high - v)) / (high - low) + shifts[c] * height;
		if (!compare || c === 0) {
			const rows = c < inputs ? 12 : 8;
			for (let j = 0; j <= rows; j++) {
				const v = high - ((high - low) * j) / rows;
				const py = y0 + (lane * j) / rows;
				line(
					left,
					py,
					left + width,
					py,
					Math.abs(v) < 0.001 ? "#605d55" : grid,
				);
				if (!compare && j === 0 && lane >= 62 && left >= 70)
					text(
						`${Number(((high - low) / rows).toPrecision(3))}/div`,
						left - 4,
						py + 8,
						axis,
						"right",
					);
			}
		}
		const zero = y(0);
		if (editable && c === source)
			threshold.show(zero, (high - low) / lane, top, top + height, colors[c]);
		let tagY = Math.min(top + height - 10, Math.max(top + 10, zero));
		for (let d = 0; d < height; d += 20) {
			const candidate = [tagY - d, tagY + d].find(
				(v) =>
					v >= top + 9 &&
					v <= top + height - 9 &&
					markers.every((m) => Math.abs(v - m) >= 19),
			);
			if (candidate !== undefined) {
				tagY = candidate;
				break;
			}
		}
		if (tagY !== zero)
			line(
				left - 2,
				tagY,
				left + 5,
				Math.min(top + height, Math.max(top, zero)),
				colors[c],
			);
		markers.push(tagY);
		ctx.fillStyle = colors[c];
		ctx.fillRect(left - 45, tagY - 9, 43, 18);
		text(`${labels[c]} ↕`, left - 24, tagY, "#111", "center");
		ctx.save();
		ctx.beginPath();
		ctx.rect(left, top, width, height);
		ctx.clip();
		ctx.setLineDash([2, 5]);
		line(left, zero, left + width, zero, colors[c]);
		ctx.setLineDash([]);
		const path = (samples: Float64Array) =>
			tracePath(ctx, samples, first, span, left, width, y);
		ctx.strokeStyle = colors[c];
		if (c < inputs) {
			for (const trail of display.trails) {
				ctx.globalAlpha = trail.alpha;
				path(trail.values[c]);
			}
			ctx.globalAlpha = 1;
		}
		if (reference?.[c] && data[c] === current?.values[c] && units[c] === "V") {
			ctx.globalAlpha = 0.45;
			ctx.setLineDash([5, 4]);
			path(reference[c]);
			ctx.setLineDash([]);
			ctx.globalAlpha = 1;
		}
		ctx.lineWidth = 1.55;
		path(data[c]);
		if (c === 0 && comparison && !node("#comparison").hidden) {
			if (pressed(ideal)) {
				ctx.strokeStyle = ink;
				ctx.setLineDash([7, 5]);
				path(comparison.ideal);
				ctx.setLineDash([]);
			}
			if (pressed(difference)) {
				ctx.strokeStyle = palette[4];
				path(comparison.difference);
			}
		}
		const cx = left + ((cursor - first) * width) / span;
		ctx.fillStyle = colors[c];
		ctx.beginPath();
		if (Number.isFinite(data[c][cursor])) {
			const cy = y(data[c][cursor]);
			if (pressed(track) && snapChannel.selectedIndex === c) {
				ctx.setLineDash([4, 4]);
				line(left, cy, left + width, cy, colors[c]);
				ctx.setLineDash([]);
				ctx.beginPath();
			}
			ctx.arc(cx, cy, 3.5, 0, 2 * Math.PI);
		}
		ctx.fill();
		ctx.restore();
		if (volts && c === voltage.selectedIndex - 1) {
			voltsPerPixel = (high - low) / lane;
			for (const key of ["y1", "y2"] as const) {
				const py = y(volts[key]);
				handles[key] = Math.max(top + 9, Math.min(top + height - 9, py));
				if (py >= top && py <= top + height) {
					ctx.setLineDash([6, 4]);
					line(left, py, left + width, py, colors[c]);
					ctx.setLineDash([]);
				}
			}
			if (Math.abs(handles.y1 - handles.y2) < 22) {
				const mid = Math.min(
					top + height - 20,
					Math.max(top + 20, (handles.y1 + handles.y2) / 2),
				);
				const offset = volts.y1 > volts.y2 ? -11 : 11;
				handles.y1 = mid + offset;
				handles.y2 = mid - offset;
			}
			for (const key of ["y1", "y2"] as const) {
				const py = y(volts[key]),
					tag = handles[key],
					right = left + width;
				line(
					right - 26,
					Math.max(top, Math.min(top + height, py)),
					right - 6,
					tag,
					colors[c],
				);
				ctx.fillStyle = colors[c];
				ctx.fillRect(right - 6, tag - 9, 27, 18);
				text(key.toUpperCase(), right + 7, tag, "#111", "center");
			}
		}
	}
	notes.draw(ctx, left, width, top, first, span);
	const cx = left + ((cursor - first) * width) / span;
	ctx.setLineDash([4, 4]);
	line(cx, top, cx, top + height, ink);
	ctx.setLineDash([]);
	ctx.fillStyle = ink;
	ctx.beginPath();
	ctx.moveTo(cx - 5, top);
	ctx.lineTo(cx + 5, top);
	ctx.lineTo(cx, top + 7);
	ctx.fill();
	if (timeline) {
		text(labels.join(" + "), left, h - 15);
		text(`${Math.round(us * 1000)} ns/sample`, w - 20, h - 15, axis, "right");
	}
}
function navigatorPlot() {
	const { ctx, w, h } = surface(overview);
	for (let c = 0; c < data.length; c++) {
		const [low, high] = limits[c];
		ctx.beginPath();
		ctx.strokeStyle = colors[c];
		let gap = true;
		for (let i = 0; i < size; i++) {
			const v = data[c][i];
			if (!Number.isFinite(v)) {
				gap = true;
				continue;
			}
			const x = (w * i) / size,
				y = (h * (c + (high - v) / (high - low))) / data.length;
			if (gap) ctx.moveTo(x, y);
			else ctx.lineTo(x, y);
			gap = false;
		}
		ctx.stroke();
	}
	const x = (w * first) / size,
		dx = (w * span) / size;
	ctx.fillStyle = "#100f0ebf";
	ctx.fillRect(0, 0, x, h);
	ctx.fillRect(x + dx, 0, w - x - dx, h);
	ctx.strokeStyle = "#c8c0b3";
	ctx.strokeRect(x + 0.5, 0.5, dx - 1, h - 1);
	rangeOverlay(ctx, 0, w, 0, h, 0, size, false);
}
export const baseline = recordedReference(
	phase,
	draw,
	() => {
		node<HTMLButtonElement>('nav [data-mode="compare"]').click();
	},
	() => current,
	selectInterval,
	{
		cursor(i) {
			cursor = i;
			draw();
		},
		zoom,
		move,
		panning: () => pan,
		range: viewRange,
		show: showRange,
	},
);
const xSource = node<HTMLSelectElement>("#xy-x"),
	ySource = node<HTMLSelectElement>("#xy-y");
/** Each XY axis zooms over this many steps of its trace's display limits; a step is far smaller than a pixel. */
const XY_STEPS = 1 << 16;
const XY_LEFT = 58,
	XY_TOP = 18,
	XY_RIGHT = 23,
	XY_BOTTOM = 34;
const xyVisible = () =>
	document.body.dataset.mode === "compare" &&
	!record.hidden &&
	!baseline.visible() &&
	data.length >= 2;
function xyArea() {
	const { left, top, width, height } = phase.getBoundingClientRect();
	return {
		left: left + XY_LEFT,
		top: top + XY_TOP,
		width: width - XY_LEFT - XY_RIGHT,
		height: height - XY_TOP - XY_BOTTOM,
	};
}
let xyQueued = false;
// Both axes react to every gesture; one frame redraws for the pair.
function redrawXy() {
	if (xyQueued) return;
	xyQueued = true;
	requestAnimationFrame(() => {
		xyQueued = false;
		if (xyVisible()) xy();
	});
}
// The two axes take the same wheel, pinch and keys, so the plot zooms by one factor in both directions.
function xyAxis(source: HTMLSelectElement, vertical: boolean) {
	const zoom = axisZoom(
		phase,
		{
			active: xyVisible,
			area: xyArea,
			changed: redrawXy,
			// The keys centre on the time cursor's sample.
			focus() {
				const [low, high] = limits[source.selectedIndex];
				const value = data[source.selectedIndex][cursor];
				return Number.isFinite(value)
					? ((value - low) / (high - low)) * XY_STEPS
					: undefined;
			},
		},
		{ vertical, minimum: XY_STEPS / 64 },
	);
	zoom.fit(XY_STEPS);
	return zoom;
}
const xyAcross = xyAxis(xSource, false),
	xyUp = xyAxis(ySource, true);
xSource.onchange = ySource.onchange = () => {
	xyAcross.fit(XY_STEPS);
	xyUp.fit(XY_STEPS);
	draw();
};
let restoredAxes: View["xy"];
function updateAxes() {
	for (const [i, select] of [xSource, ySource].entries()) {
		const preferred = restoredAxes?.[i] ?? select.value;
		select.replaceChildren(
			...labels.map((label, j) => new Option(`${label} (${units[j]})`, label)),
		);
		select.value = labels.includes(preferred)
			? preferred
			: (labels.find(
					(label) => label !== (i ? xSource.value : ySource.value),
				) ?? labels[0]);
	}
	restoredAxes = undefined;
}
function xy() {
	const { ctx, w, h, line, text } = surface(phase);
	const left = XY_LEFT,
		top = XY_TOP,
		right = w - XY_RIGHT,
		bottom = h - XY_BOTTOM,
		width = right - left,
		height = bottom - top;
	if (data.length < 2) {
		text("Enable another input or math for XY", w / 2, h / 2, axis, "center");
		return;
	}
	const aIndex = xSource.selectedIndex,
		bIndex = ySource.selectedIndex;
	const xs = data[aIndex],
		ys = data[bIndex];
	const shown = ([low, high]: number[], { view }: typeof xyAcross) => {
		const step = (high - low) / XY_STEPS;
		return [low + view.first * step, low + (view.first + view.span) * step];
	};
	const [x0, x1] = shown(limits[aIndex], xyAcross),
		[y0, y1] = shown(limits[bIndex], xyUp);
	// A zoomed plot pans with one finger; at full view that finger scrolls the page.
	phase.toggleAttribute("data-zoomed", !xyAcross.full());
	const x = (v: number) => left + (width * (v - x0)) / (x1 - x0);
	const y = (v: number) => top + (height * (y1 - v)) / (y1 - y0);
	const xDigits = tickDigits(x0, x1, 4, 3),
		yDigits = tickDigits(y0, y1, 4, 3);
	for (let j = 0; j <= 8; j++) {
		const a = x0 + (j * (x1 - x0)) / 8,
			b = y0 + (j * (y1 - y0)) / 8;
		line(x(a), top, x(a), bottom);
		line(left, y(b), right, y(b));
		if (j % 2 === 0) {
			text(
				`${Number(a.toPrecision(xDigits))}`,
				x(a),
				h - 16,
				colors[aIndex],
				j === 8 ? "right" : "center",
			);
			text(
				`${Number(b.toPrecision(yDigits))}`,
				left - 10,
				y(b),
				colors[bIndex],
				"right",
			);
		}
	}
	if (x0 <= 0 && x1 >= 0) line(x(0), top, x(0), bottom, "#665f54");
	if (y0 <= 0 && y1 >= 0) line(left, y(0), right, y(0), "#665f54");
	ctx.save();
	ctx.beginPath();
	ctx.rect(left, top, width, height);
	ctx.clip();
	ctx.fillStyle = "#bba9ff85";
	for (let i = first; i < first + span; i++)
		ctx.fillRect(x(xs[i]) - 1, y(ys[i]) - 1, 2, 2);
	const px = x(xs[cursor]),
		py = y(ys[cursor]);
	if (Number.isFinite(px) && Number.isFinite(py)) {
		ctx.strokeStyle = ink;
		ctx.beginPath();
		ctx.arc(px, py, 6, 0, 2 * Math.PI);
		ctx.stroke();
	}
	ctx.restore();
}
function draw() {
	if (
		record.hidden ||
		!data.length ||
		document.body.dataset.mode === "generator"
	)
		return;
	if (current) notes.update(current, cursor, region, data, labels, units);
	waveform();
	if (document.body.dataset.mode === "timeline") navigatorPlot();
	if (document.body.dataset.mode === "compare" && current) {
		if (baseline.visible()) {
			baseline.plot(
				current,
				surface(phase),
				first,
				span,
				cursor,
				region,
				colors,
			);
		} else xy();
	}
	if (document.body.dataset.mode === "analysis" && current)
		analysis.update(data, labels, us, first, first + span, region, units);
	less.disabled = span === size;
	more.disabled = span <= Math.min(32, size);
	node("#scale").textContent = `${Number((size / span).toPrecision(3))}×`;
	const time = (index: number) =>
		quantity(index * us, "µs", { digits: 7, resolution: us });
	node("#cursor").textContent = time(cursor);
	const start = region?.start ?? first;
	const end = region?.end ?? first + span;
	const count = end - start;
	clearButton.disabled = zoomRegion.disabled = !region;
	if (
		current &&
		quality.open &&
		(qualityGate?.frame !== current ||
			qualityGate.start !== start ||
			qualityGate.end !== end ||
			qualityGate.selected !== !!region)
	) {
		qualityGate = { frame: current, start, end, selected: !!region };
		node("#quality-rows").textContent = displayQualitySummary(
			current,
			start,
			end,
		).join("\n");
		node("#quality-scale").textContent =
			`${region ? "Selection" : "Visible range"} · ${count} samples/input before display processing. ${current.acquisition?.profile ?? (current.raw ? "Unverified voltage scale" : "No raw ADC codes.")}`;
		node("#quality-note").hidden = !current.raw;
	}
	lock.disabled = !region;
	if (!region) lock.setAttribute("aria-pressed", "false");
	main.classList.toggle("selected", !!region);
	extent.textContent = region ? "Selection" : "Visible range";
	extent.dataset.selected = summary.dataset.selected = String(!!region);
	summary.textContent = region
		? `Δt ${time(count)} · 1/Δt ${quantity(1e6 / (count * us), "Hz")} · A ${time(start)} · B ${time(end)} · ${count.toLocaleString("en-US")} ${count === 1 ? "sample" : "samples"}`
		: pressed(positioning)
			? "Drag vertically or use ↑ and ↓"
			: pan
				? "Drag to pan · Tap to place cursor"
				: "Drag a range or move the time cursor";
	const validStart =
		current?.triggered === false && !region && end > 16
			? Math.max(16, start)
			: start;
	let validEnd = end;
	if (!region && current) {
		const samples = current.values[0];
		while (validEnd > validStart + 1 && !Number.isFinite(samples[validEnd - 1]))
			validEnd--;
	}
	table.update(
		data,
		validStart,
		validEnd,
		cursor,
		us,
		current?.raw ? display.ranges : undefined,
	);
	if (current && !mathRoot.hidden)
		power.update(current, validStart, validEnd, !!region);
	if (current && !labRoot.hidden) {
		if (!gateTraces) {
			let context: string | undefined;
			gateTraces = {
				labels,
				units,
				values: data,
				get context() {
					context ??= JSON.stringify({
						processing: processor.save(),
						math: math.value,
						expressions: mathLabels.map((_, slot) => formulas.expression(slot)),
						referenceRevision: reference ? referenceRevision : undefined,
					});
					return context;
				},
			};
		}
		advanced.update(current, validStart, validEnd, gateTraces);
	}
}
function move(start: number) {
	first = Math.max(0, Math.min(size - span, Math.round(start)));
	cursor = Math.max(first, Math.min(first + span - 1, cursor));
	draw();
}
const minSpan = 32;
function viewRange(): Range {
	return { first, span, size, minimum: minSpan };
}
function showRange(start: number, length: number) {
	if (length === span && start === first) return;
	span = length;
	move(start);
}
function zoom(factor: number, at = 0.5) {
	const previous = span;
	span = Math.min(size, Math.max(minSpan, Math.round(span * factor)));
	move(first + (previous - span) * at);
}
function fraction(e: MouseEvent) {
	const { left, width } = geometry();
	return Math.max(
		0,
		Math.min(
			1,
			(e.clientX - trace.getBoundingClientRect().left - left) / width,
		),
	);
}
function marker(e: MouseEvent) {
	const rect = trace.getBoundingClientRect();
	const { left } = geometry();
	if (e.clientX - rect.left > left || e.clientX - rect.left < left - 50)
		return -1;
	const y = e.clientY - rect.top;
	let closest = -1,
		dist = 20;
	for (const [i, m] of markers.entries()) {
		if (Math.abs(y - m) < dist) {
			dist = Math.abs(y - m);
			closest = i;
		}
	}
	return closest;
}
function refreshTraces() {
	if (!current) return;
	display = processor.update(current);
	limits = display.ranges.map((r) => [-r * 6, r * 6]);
	data = display.values.slice();
	formulas.update(current, reference);
	node("#comparison").hidden =
		!current.generator ||
		data[0] !== current.values[0] ||
		display.units[0] !== "V";
	const info = node("#info");
	info.textContent = info.title = [
		display.summary,
		current.setup ?? "Time from record start",
	].join(" · ");
	setMath();
}
function clearMathCursor() {
	volts = undefined;
	voltage.value = "";
	updateLevels();
}
function setMath() {
	if (!current) return;
	gateTraces = undefined;
	data.length = inputs;
	const nextUnits = display.units.slice();
	const active: number[] = [];
	for (const slot of mathLabels.keys()) {
		const text = formulas.expression(slot);
		if (!text) continue;
		const quick = slot === 0 && math.value !== "custom";
		const [a, op, b] = math.value;
		const { values, unit } = quick
			? {
					values: arithmetic(
						current.values[Number(a)],
						current.values[Number(b)],
						op,
					),
					unit: op === "*" ? "V²" : op === "/" ? "ratio" : "V",
				}
			: evaluate(text, current, reference);
		const manual = formulas.divisions()[slot];
		if (!manual) bounds[slot] = autoBound(values, bounds[slot]);
		const bound = manual * 4 || bounds[slot] || 1;
		limits[data.length] = [-bound, bound];
		data.push(values);
		nextUnits.push(unit || "ratio");
		active.push(slot);
	}
	limits.length = data.length;
	if (
		units.length !== nextUnits.length ||
		units.some((u, i) => u !== nextUnits[i]) ||
		active.some((slot, i) => labels[inputs + i] !== mathLabels[slot])
	) {
		const nextLabels = current.channels
			.map((ch) => `CH${ch}`)
			.concat(active.map((i) => mathLabels[i]));
		if (units.length) {
			const old = shifts.slice();
			for (let i = inputs; i < shifts.length; i++) {
				const prior = labels.indexOf(nextLabels[i]);
				shifts[i] = prior < 0 ? 0 : old[prior];
			}
		}
		units = nextUnits;
		labels = nextLabels;
		colors = current.channels
			.map((ch) => palette[ch - 1])
			.concat(active.map((i) => mathColors[i]));
		table.columns(labels, colors, units);
		const snapping = snapChannel.value,
			moving = target.value;
		snapChannel.replaceChildren();
		target.replaceChildren(new Option("All traces", "all"));
		voltage.replaceChildren(new Option("ΔV off", ""));
		for (const [i, label] of labels.entries()) {
			voltage.add(
				new Option(
					`Δ${units[i]} ${label}`,
					String(current.channels[i] ?? label),
				),
			);
			snapChannel.add(new Option(label, label));
			target.add(new Option(label, label));
		}
		if (labels.includes(snapping)) snapChannel.value = snapping;
		if (labels.includes(moving)) target.value = moving;
		if (typeof volts?.channel === "string" && !labels.includes(volts.channel))
			volts = undefined;
		voltage.value = volts ? String(volts.channel) : "";
		updateAxes();
		updateLevels();
	}
	draw();
}
math.onchange = () => {
	if (math.value === "custom") {
		formulas.choose(0);
		if (mathRoot.hidden)
			node<HTMLButtonElement>('#dock [data-pane="expressions"]').click();
		const applied = formulas.expression();
		const preset = Array.from(math.options).find((o) => o.text === applied);
		math.value = preset?.value ?? (applied ? "custom" : "");
		return;
	}
	if (volts?.channel === "M") clearMathCursor();
	formulas.quick(math.value ? math.selectedOptions[0].text : "");
	bounds[0] = 0;
	if (labels[inputs] === "M") shifts[inputs] = 0;
	setMath();
};
function clearReference() {
	reference = undefined;
	pin.setAttribute("aria-pressed", "false");
}
pin.onclick = () => {
	if (reference) clearReference();
	else {
		reference = current?.values.slice();
		referenceRevision++;
		pin.setAttribute("aria-pressed", "true");
	}
	refreshTraces();
};
export function show(frame: Frame, reset: boolean, view?: View) {
	const changed =
		!current ||
		frame.us !== us ||
		frame.channels.join() !== current.channels.join() ||
		frame.values[0].length !== size;
	if ((changed || reset) && drag) {
		drag = undefined;
		loupe.hidden = true;
	}
	if (frame.generator || current?.generator) showComparison(frame, view);
	current = frame;
	record.hidden = false;
	if (!edgeInfo.hidden) updateTiming(frame);
	node("#welcome").hidden = true;
	size = frame.values[0].length;
	us = frame.us;
	inputs = frame.values.length;
	node("#metadata").textContent =
		`${size.toLocaleString("en-US")} pts · ${nominal(1e6 / us, "S/s")}`;
	node("#trace-title").textContent =
		frame.triggered === null
			? "Voltage vs time"
			: frame.triggered
				? frame.trigger
					? `Triggered · CH${frame.trigger.channel} · nominal T ${Math.round((100 * frame.trigger.sample) / size)}%`
					: "Triggered · T at center"
				: "Auto · untriggered";
	if (changed || reset) {
		processor.reset();
		advanced.reset();
		advanced.gates.restore(view?.gates);
		units = [];
		if (view) processor.restore(view.processing);
		analysis.restore(view?.decoder);
		bounds.fill(0);
		clearReference();
		if (view?.reference) {
			reference = view.reference.map((row) =>
				Float64Array.from(row, (v) => (v === null ? NaN : v)),
			);
			pin.setAttribute("aria-pressed", "true");
		}
		first = view?.first ?? 0;
		span = view?.span ?? size;
		cursor = view?.cursor ?? Math.floor(size / 2);
		region = view?.region;
		lock.setAttribute("aria-pressed", "false");
		for (let i = 0; i < shifts.length; i++) shifts[i] = view?.shifts[i] ?? 0;
		labels = frame.channels.map((ch) => `CH${ch}`);
		updateLegend();
		colors = frame.channels.map((ch) => palette[ch - 1]);
		volts = view?.voltage;
		restoredAxes = view?.xy;
		math.replaceChildren(new Option("M off", ""));
		for (const [a, la] of labels.entries())
			for (const [b, lb] of labels.entries())
				if (a !== b)
					for (const op of ["-", "+", "*", "/"])
						math.add(new Option(`${la} ${op} ${lb}`, `${a}${op}${b}`));
		math.add(new Option("Expression…", "custom"));
		if (
			view?.math &&
			Array.from(math.options).some((o) => o.value === view.math)
		)
			math.value = view.math;
		const primary =
			math.value === "custom"
				? (view?.expression ?? "")
				: math.value
					? math.selectedOptions[0].text
					: "";
		formulas.restore(
			[primary, view?.extraMath?.[0] ?? "", view?.extraMath?.[1] ?? ""],
			view?.mathDivisions,
		);
		pan = false;
		positioning.setAttribute("aria-pressed", "false");
		target.hidden = true;
		panButton.setAttribute("aria-pressed", "false");
		selectButton.setAttribute("aria-pressed", "true");
	}
	refreshTraces();
	if (
		view?.decoder &&
		view.decoder.visible !== false &&
		document.body.dataset.mode !== "analysis"
	)
		node<HTMLButtonElement>('nav [data-mode="analysis"]').click();
}
export function snapshot(includeReference = false): View {
	return {
		decoder: analysis.decoder(document.body.dataset.mode === "analysis"),
		gates: advanced.gates.snapshot(),
		xy: data.length >= 2 ? [xSource.value, ySource.value] : undefined,
		first,
		span,
		cursor,
		overlay: current?.generator
			? { ideal: pressed(ideal), difference: pressed(difference) }
			: undefined,
		shifts: [...shifts],
		math: math.value,
		expression: math.value === "custom" ? formulas.expression() : undefined,
		extraMath: [formulas.expression(1), formulas.expression(2)],
		mathDivisions: [...formulas.divisions()],
		processing: processor.save(),
		reference: includeReference
			? reference?.map((row) => Array.from(row))
			: undefined,
		region,
		voltage: volts,
	};
}
node("#reset").onclick = () => {
	shifts.fill(0);
	draw();
};
trace.ondblclick = (e) => {
	const c = marker(e);
	if (c >= 0) {
		shifts[c] = 0;
		draw();
	}
};
lock.onclick = () =>
	lock.setAttribute(
		"aria-pressed",
		String(lock.getAttribute("aria-pressed") !== "true"),
	);
type Tool = "pan" | "cursor" | "range" | "start" | "end" | "position" | Level;
function vertical(action: Tool) {
	return action === "position" || action === "y1" || action === "y2";
}
function tool(e: PointerEvent): Tool {
	if (marker(e) >= 0) return "position";
	if (e.shiftKey || pan) return "pan";
	if (pressed(positioning)) return "position";
	const { width } = geometry();
	const position = fraction(e) * span + first;
	const tolerance = ((e.pointerType === "mouse" ? 8 : 22) * span) / width;
	const cursorDistance = Math.abs(cursor - position);
	if (volts) {
		const rect = trace.getBoundingClientRect();
		const px = e.clientX - rect.left,
			py = e.clientY - rect.top;
		const a = Math.abs(py - handles.y1),
			b = Math.abs(py - handles.y2);
		if (
			px >= rect.width - 42 &&
			Math.min(a, b) < (e.pointerType === "mouse" ? 11 : 21)
		)
			return a <= b ? "y1" : "y2";
	}
	if (
		region &&
		e.clientY - trace.getBoundingClientRect().top > trace.clientHeight - 53
	) {
		const px = ((position - region.start) * width) / span;
		const bx = ((position - region.end) * width) / span;
		if (px >= -17 && px <= 0) return "start";
		if (bx >= 0 && bx <= 17) return "end";
	}
	if (region) {
		const a = Math.abs(position - region.start),
			b = Math.abs(position - region.end);
		const nearHandle =
			e.clientY - trace.getBoundingClientRect().top > trace.clientHeight - 58;
		if (
			Math.min(a, b) <= tolerance &&
			(nearHandle || Math.min(a, b) < cursorDistance)
		)
			return a <= b ? "start" : "end";
	}
	return cursorDistance <= tolerance ? "cursor" : "range";
}
type Gesture = {
	id: number;
	x: number;
	origin: number;
	anchor: number;
	y: number;
	channel: number;
	original: number[];
	action: Tool;
	previous: Region | undefined;
	levels: View["voltage"];
	cursor: number;
	moved: boolean;
};
let drag: Gesture | undefined;
const pinching = pinchGesture(trace, {
	at(x) {
		const { left, width } = geometry();
		return (x - trace.getBoundingClientRect().left - left) / width;
	},
	begin() {
		cancelDrag();
		return viewRange();
	},
	show: showRange,
});
function updatePointer(e: PointerEvent) {
	if (!drag || drag.id !== e.pointerId) return;
	const delta = e.clientX - drag.x;
	const dy = e.clientY - drag.y;
	if (
		!drag.moved &&
		Math.abs(vertical(drag.action) ? dy : delta) <
			(e.pointerType === "mouse" ? 3 : 6)
	)
		return;
	drag.moved = true;
	if (drag.action === "position") {
		const height =
			trace.clientHeight -
			(document.body.dataset.mode === "timeline" ? 69 : 52);
		shiftGroup(shifts, drag.original, drag.channel, dy / height, data.length);
		waveform();
		return;
	}
	if (drag.action === "pan") {
		move(drag.origin - (delta * span) / geometry().width);
		return;
	}
	const index = snapped(e);
	if (drag.action === "y1" || drag.action === "y2") {
		if (drag.levels)
			setLevel(
				drag.action,
				drag.levels[drag.action] - dy * voltsPerPixel,
				drag.levels,
			);
	} else if (drag.action === "cursor")
		cursor = Math.min(first + span - 1, index);
	else if (
		drag.previous &&
		lock.getAttribute("aria-pressed") === "true" &&
		(drag.action === "start" || drag.action === "end")
	) {
		const { start, end } = drag.previous;
		const steps = Math.max(
			-start,
			Math.min(size - end, Math.round((delta * span) / geometry().width)),
		);
		region = { start: start + steps, end: end + steps };
	} else {
		const a = drag.anchor;
		if (index === a) return;
		region = { start: Math.min(a, index), end: Math.max(a, index) };
	}
	if (!vertical(drag.action)) draw();
	if (e.pointerType === "touch") {
		const rect = trace.getBoundingClientRect(),
			ctx = loupe.getContext("2d");
		if (!ctx) return;
		loupe.hidden = false;
		loupe.style.left = `${Math.max(0, Math.min(innerWidth - 164, e.clientX - 82))}px`;
		loupe.style.top = `${e.clientY > 132 ? e.clientY - 125 : e.clientY + 35}px`;
		const d = devicePixelRatio;
		ctx.clearRect(0, 0, 320, 160);
		ctx.drawImage(
			trace,
			(e.clientX - rect.left - 40) * d,
			(e.clientY - rect.top - 20) * d,
			80 * d,
			40 * d,
			0,
			0,
			320,
			160,
		);
	}
}
trace.onpointerdown = (e) => {
	if (drag || pinching() || !e.isPrimary || e.button !== 0) return;
	const action = tool(e);
	const label = marker(e);
	const channel = label >= 0 ? label : target.selectedIndex - 1;
	let anchor = snapped(e);
	if (region && action === "start") anchor = region.end;
	if (region && action === "end") anchor = region.start;
	trace.setPointerCapture(e.pointerId);
	drag = {
		id: e.pointerId,
		x: e.clientX,
		origin: first,
		y: e.clientY,
		channel,
		original: shifts.slice(),
		anchor,
		action,
		previous: region,
		levels: volts,
		cursor,
		moved: false,
	};
	trace.dataset.tool = vertical(action)
		? "position"
		: action === "pan"
			? "moving"
			: "resize";
};
trace.onpointermove = (e) => {
	if (pinching()) return;
	if (drag) {
		updatePointer(e);
		return;
	}
	const action = tool(e);
	trace.dataset.tool = vertical(action)
		? "position"
		: action === "pan"
			? "pan"
			: action === "range"
				? "select"
				: "resize";
};
trace.onpointerup = (e) => {
	if (!drag || drag.id !== e.pointerId) return;
	updatePointer(e);
	loupe.hidden = true;
	if (!drag.moved && !vertical(drag.action)) {
		cursor = Math.min(first + span - 1, snapped(e));
		draw();
	}
	drag = undefined;
	trace.dataset.tool = pan ? "pan" : "select";
};
function cancelDrag() {
	if (!drag) return;
	loupe.hidden = true;
	if (drag.action === "position")
		for (const [i, v] of drag.original.entries()) shifts[i] = v;
	region = drag.previous;
	volts = drag.levels;
	updateLevels();
	cursor = drag.cursor;
	first = drag.origin;
	drag = undefined;
	trace.dataset.tool = pan ? "pan" : "select";
	draw();
}
trace.onpointercancel = trace.onlostpointercapture = (e) => {
	if (drag?.id === e.pointerId) cancelDrag();
};
function setTool(tool: "pan" | "select" | "position") {
	pan = tool === "pan";
	target.hidden = tool !== "position";
	positioning.setAttribute("aria-pressed", String(!target.hidden));
	panButton.setAttribute("aria-pressed", String(pan));
	selectButton.setAttribute("aria-pressed", String(tool === "select"));
	trace.dataset.tool = tool;
	draw();
}
selectButton.onclick = () => setTool("select");
panButton.onclick = () => setTool("pan");
positioning.onclick = () => setTool("position");
const gateDialog = node<HTMLDialogElement>("#time-entry");
const timeA = node<HTMLInputElement>("#time-a"),
	timeB = node<HTMLInputElement>("#time-b");
const gateError = node("#gate-error");
node("#edit-time").onclick = summary.ondblclick = () => {
	timeA.value = `${Number(((region?.start ?? cursor) * us).toPrecision(14))} µs`;
	timeB.value = region ? `${Number((region.end * us).toPrecision(14))} µs` : "";
	gateError.textContent = "";
	gateDialog.showModal();
	timeA.select();
};
node("#gate-form").onsubmit = (e) => {
	e.preventDefault();
	try {
		const { start, end } = timeGate(timeA.value, timeB.value, us, size);
		if (end !== undefined) selectInterval(start, end);
		else {
			region = undefined;
			cursor = start;
			move(start < first || start >= first + span ? start - span / 2 : first);
		}
		gateDialog.close();
	} catch (error) {
		gateError.textContent =
			error instanceof Error ? error.message : String(error);
	}
};
clearButton.onclick = () => {
	region = undefined;
	draw();
};
trace.onwheel = (e) => {
	e.preventDefault();
	if (drag) return;
	zoom(e.deltaY > 0 ? 2 : 0.5, fraction(e));
};
overview.onclick = (e) =>
	move((e.offsetX / overview.clientWidth) * size - span / 2);
overview.onkeydown = (e) => {
	if (e.altKey || e.ctrlKey || e.metaKey || drag) return;
	switch (e.key) {
		case "Home":
			move(0);
			break;
		case "End":
			move(size - span);
			break;
		case "ArrowLeft":
			move(first - span / 2);
			break;
		case "ArrowRight":
			move(first + span / 2);
			break;
		default:
			return;
	}
	e.preventDefault();
	e.stopPropagation();
};
less.onclick = () => zoom(2);
more.onclick = () => zoom(0.5);
node("#fit").onclick = () => zoom(size);
function snapped(e: PointerEvent) {
	const index = first + Math.round(fraction(e) * span);
	return snapSample(
		data[snapChannel.selectedIndex],
		snap.value,
		index,
		first,
		first + span,
	);
}
function tracking() {
	snapChannel.hidden = !snap.value && !pressed(track);
	draw();
}
snap.onchange = tracking;
snapChannel.onchange = tracking;
track.onclick = () => {
	track.setAttribute("aria-pressed", String(!pressed(track)));
	tracking();
};
zoomRegion.onclick = () => {
	if (!region) return;
	span = Math.min(size, Math.max(32, region.end - region.start));
	move((region.start + region.end - span) / 2);
};
for (const mode of modes)
	mode.onclick = () => {
		document.body.dataset.mode = mode.dataset.mode;
		if (mode.dataset.mode !== "compare") baseline.disarm();
		for (const m of modes) m.setAttribute("aria-pressed", String(m === mode));
		draw();
	};
window.onkeydown = (e) => {
	if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || drag) return;
	if (
		e.target instanceof HTMLSelectElement ||
		e.target instanceof HTMLTextAreaElement ||
		e.target instanceof HTMLInputElement ||
		document.querySelector("dialog[open]")
	)
		return;
	if (/^[1-5]$/.test(e.key)) {
		e.preventDefault();
		if (!e.repeat) modes[Number(e.key) - 1].click();
		return;
	}
	if (document.body.dataset.mode === "generator") return;
	if (e.key === "Escape") {
		clearButton.click();
		return;
	}
	if (
		!data.length ||
		(e.target instanceof Element && e.target.closest("#generator-panel"))
	)
		return;
	if (pressed(positioning) && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
		e.preventDefault();
		shiftGroup(
			shifts,
			shifts,
			target.selectedIndex - 1,
			(e.key === "ArrowUp" ? -1 : 1) * (e.shiftKey ? 0.05 : 0.005),
			data.length,
		);
		waveform();
		return;
	}
	if (e.key === "+" || e.key === "=") zoom(0.5);
	else if (e.key === "-") zoom(2);
	else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
		e.preventDefault();
		cursor += e.key === "ArrowRight" ? 1 : -1;
		move(first);
	}
};
new ResizeObserver(draw).observe(trace);
document.fonts.ready.then(draw);
