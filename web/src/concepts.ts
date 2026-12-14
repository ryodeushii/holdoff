import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./concepts.css";

function node<T extends HTMLElement = HTMLElement>(selector: string) {
	const el = document.querySelector<T>(selector);
	if (!el) throw new Error(selector);
	return el;
}
const trace = node<HTMLCanvasElement>("#trace"),
	phase = node<HTMLCanvasElement>("#phase"),
	overview = node<HTMLCanvasElement>("#overview");
const file = node<HTMLInputElement>("#file");
const main = node("main");
const message = node("#message");
const modes = [...document.querySelectorAll<HTMLButtonElement>("nav button")];
const rows = [...document.querySelectorAll<HTMLTableRowElement>("tbody tr")];
const less = node<HTMLButtonElement>("#less"),
	more = node<HTMLButtonElement>("#more");
const colors = ["#66e1cc", "#f6bc68"];
const axis = "#aaa49a";
const grid = "#302f2b";
const ink = "#efebe2";
const size = 4096,
	us = 0.8;
let data: Float64Array[] = [];
let first = 0,
	span = size,
	cursor = size / 2;
const limits = [
	[-0.8, 0.8],
	[-1, 3],
];
function parse(text: string) {
	const [header, ...lines] = text.trim().split(/\r?\n/);
	if (
		header !== "time_ns,ch3_adc,ch3_volts,ch4_adc,ch4_volts" ||
		lines.length !== size
	)
		throw new Error("Choose a 4,096-sample CH3 + CH4 loopback CSV.");
	const channels = [new Float64Array(size), new Float64Array(size)];
	for (const [i, line] of lines.entries()) {
		const raw = line.split(",");
		const values = raw.map(Number);
		if (
			raw.length !== 5 ||
			raw.some((s) => !s.trim()) ||
			!values.every(Number.isFinite) ||
			values[0] !== 800 * i ||
			Math.abs(values[2]) > 2 ||
			Math.abs(values[4]) > 4
		)
			throw new Error(`Unexpected loopback data at sample ${i}.`);
		channels[0][i] = values[2];
		channels[1][i] = values[4];
	}
	return channels;
}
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
	for (const boundary of [x1, x2]) {
		if (boundary < left || boundary > left + width) continue;
		ctx.fillRect(boundary - 0.75, top, 1.5, height);
		ctx.fillRect(boundary - 5, top + height - 13, 10, 13);
	}
}
function waveform() {
	const { ctx, w, h, line, text } = surface(trace);
	const { left, width } = geometry();
	const timeline = document.body.dataset.mode === "timeline";
	const compare = document.body.dataset.mode === "compare";
	const top = timeline ? 35 : 18;
	const height = h - top - 34;
	const ticks = width < 460 ? 4 : 8;
	for (let t = 0; t <= ticks; t++) {
		const x = left + (width * t) / ticks;
		line(x, top, x, top + height);
		text(
			`${(((first + (t * span) / ticks) * us) / 1000).toFixed(3)}`,
			x,
			timeline ? 15 : h - 16,
			axis,
			"center",
		);
	}
	text("ms", 9, timeline ? 15 : h - 16);
	rangeOverlay(ctx, left, width, top, height, first, span, true);
	for (let c = 0; c < 2; c++) {
		const [low, high] = limits[c];
		const y0 = compare ? top : top + (height * c) / 2;
		const lane = compare ? height : height / 2;
		const y = (v: number) => y0 + (lane * (high - v)) / (high - low);
		if (!compare || c === 0) {
			for (let j = 0; j <= 8; j++) {
				const v = high - ((high - low) * j) / 8;
				const py = y(v);
				line(
					left,
					py,
					left + width,
					py,
					Math.abs(v) < 0.001 ? "#605d55" : grid,
				);
				if (!compare && j % 2 === 0 && j !== 0 && j !== 8)
					text(`${v.toFixed(1)} V`, left - 8, py, axis, "right");
			}
		}
		text(`CH${3 + c}`, 9, compare ? top + 16 + c * 20 : y0 + 10, colors[c]);
		if (compare)
			text(
				c === 0 ? "200 mV/div" : "500 mV/div",
				left + 10,
				top + 14 + c * 18,
				colors[c],
			);
		ctx.lineWidth = 1.55;
		ctx.strokeStyle = colors[c];
		ctx.beginPath();
		for (let i = first; i < first + span; i++)
			ctx.lineTo(left + ((i - first) * width) / span, y(data[c][i]));
		ctx.stroke();
		const cx = left + ((cursor - first) * width) / span;
		ctx.fillStyle = colors[c];
		ctx.beginPath();
		ctx.arc(cx, y(data[c][cursor]), 3.5, 0, 2 * Math.PI);
		ctx.fill();
	}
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
		line(0, top + height / 2, w, top + height / 2, "#514c43");
		text("CH3 + CH4 · DC", left, h - 15);
		text("800 ns/sample", w - 20, h - 15, axis, "right");
	}
}
function navigatorPlot() {
	const { ctx, w, h } = surface(overview);
	for (let c = 0; c < 2; c++) {
		const [low, high] = limits[c];
		ctx.beginPath();
		ctx.strokeStyle = colors[c];
		for (let i = 0; i < size; i++)
			ctx.lineTo(
				(w * i) / size,
				(h * (c + (high - data[c][i]) / (high - low))) / 2,
			);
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
function xy() {
	const { ctx, w, h, line, text } = surface(phase);
	const left = 58,
		width = w - left - 23,
		height = h - 52;
	const x = (v: number) => left + (width * (v + 0.8)) / 1.6;
	const y = (v: number) => 18 + (height * (3 - v)) / 4;
	for (let j = 0; j <= 8; j++) {
		const a = j / 5 - 0.8,
			b = j / 2 - 1;
		line(x(a), 18, x(a), h - 34, j === 4 ? "#665f54" : grid);
		line(left, y(b), w - 23, y(b), j === 2 ? "#665f54" : grid);
		if (j % 2 === 0) {
			text(`${a.toFixed(1)} V`, x(a), h - 16, colors[0], "center");
			text(`${b} V`, left - 10, y(b), colors[1], "right");
		}
	}
	ctx.fillStyle = "#bba9ff85";
	for (let i = first; i < first + span; i++)
		ctx.fillRect(x(data[0][i]) - 1, y(data[1][i]) - 1, 2, 2);
	const px = x(data[0][cursor]),
		py = y(data[1][cursor]);
	ctx.strokeStyle = ink;
	ctx.beginPath();
	ctx.arc(px, py, 6, 0, 2 * Math.PI);
	ctx.stroke();
}
function draw() {
	if (!data.length) return;
	waveform();
	if (document.body.dataset.mode === "timeline") navigatorPlot();
	if (document.body.dataset.mode === "compare") xy();
	less.disabled = span === size;
	more.disabled = span === 128;
	node("#scale").textContent = `${size / span}×`;
	node("#cursor").textContent = `${(cursor * us).toFixed(1)} µs`;
	const start = region?.start ?? first;
	const end = region?.end ?? first + span;
	const count = end - start;
	clearButton.disabled = !region;
	extent.textContent = region ? "Selection" : "Visible range";
	extent.dataset.selected = summary.dataset.selected = String(!!region);
	summary.textContent = region
		? `${(start * us).toFixed(1)}–${(end * us).toFixed(1)} µs · Δ ${(count * us).toFixed(1)} µs · ${count} samples`
		: pan
			? "Drag to pan · Tap to place cursor"
			: "Drag a range or move the time cursor";
	node("#interval").textContent =
		`${span.toLocaleString("en-US")} samples · ${(us * span).toFixed(1)} µs`;
	for (let c = 0; c < 2; c++) {
		let low = Infinity,
			high = -Infinity,
			sum = 0,
			squares = 0;
		for (let i = start; i < end; i++) {
			const value = data[c][i];
			low = Math.min(low, value);
			high = Math.max(high, value);
			sum += value;
			squares += value * value;
		}
		const cells = rows[c].cells;
		for (const [i, value] of [
			high - low,
			Math.sqrt(squares / count),
			sum / count,
			data[c][cursor],
		].entries()) {
			cells[i + 1].textContent = `${value.toFixed(3)} V`;
			cells[i + 1].dataset.label =
				node(`thead th:nth-child(${i + 2})`).textContent ?? "";
		}
	}
}
function move(start: number) {
	first = Math.max(0, Math.min(size - span, Math.round(start)));
	cursor = Math.max(first, Math.min(first + span - 1, cursor));
	draw();
}
function zoom(factor: number, at = 0.5) {
	const previous = span;
	span = Math.max(128, Math.min(size, span * factor));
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
type Tool = "pan" | "cursor" | "range" | "start" | "end";
function tool(e: PointerEvent): Tool {
	if (e.shiftKey || pan) return "pan";
	const { width } = geometry();
	const position = fraction(e) * span + first;
	const tolerance = ((e.pointerType === "mouse" ? 8 : 22) * span) / width;
	const cursorDistance = Math.abs(cursor - position);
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
	action: Tool;
	previous: Region | undefined;
	cursor: number;
	moved: boolean;
};
let drag: Gesture | undefined;
function updatePointer(e: PointerEvent) {
	if (!drag || drag.id !== e.pointerId) return;
	const delta = e.clientX - drag.x;
	if (!drag.moved && Math.abs(delta) < (e.pointerType === "mouse" ? 3 : 6))
		return;
	drag.moved = true;
	if (drag.action === "pan") {
		move(drag.origin - (delta * span) / geometry().width);
		return;
	}
	const index = first + Math.round(fraction(e) * span);
	if (drag.action === "cursor") cursor = Math.min(first + span - 1, index);
	else {
		const a = drag.anchor;
		if (index === a) return;
		region = { start: Math.min(a, index), end: Math.max(a, index) };
	}
	draw();
}
trace.onpointerdown = (e) => {
	if (drag || !e.isPrimary || e.button !== 0) return;
	const action = tool(e);
	let anchor = first + Math.round(fraction(e) * span);
	if (region && action === "start") anchor = region.end;
	if (region && action === "end") anchor = region.start;
	trace.setPointerCapture(e.pointerId);
	drag = {
		id: e.pointerId,
		x: e.clientX,
		origin: first,
		anchor,
		action,
		previous: region,
		cursor,
		moved: false,
	};
	trace.dataset.tool = action === "pan" ? "moving" : "resize";
};
trace.onpointermove = (e) => {
	if (drag) {
		updatePointer(e);
		return;
	}
	const action = tool(e);
	trace.dataset.tool =
		action === "pan" ? "pan" : action === "range" ? "select" : "resize";
};
trace.onpointerup = (e) => {
	if (!drag || drag.id !== e.pointerId) return;
	updatePointer(e);
	if (!drag.moved) {
		cursor = first + Math.min(span - 1, Math.round(fraction(e) * span));
		draw();
	}
	drag = undefined;
	trace.dataset.tool = pan ? "pan" : "select";
};
trace.onpointercancel = trace.onlostpointercapture = (e) => {
	if (drag?.id !== e.pointerId) return;
	region = drag.previous;
	cursor = drag.cursor;
	first = drag.origin;
	drag = undefined;
	trace.dataset.tool = pan ? "pan" : "select";
	draw();
};
function setPan(value: boolean) {
	pan = value;
	panButton.setAttribute("aria-pressed", String(pan));
	selectButton.setAttribute("aria-pressed", String(!pan));
	trace.dataset.tool = pan ? "pan" : "select";
	draw();
}
selectButton.onclick = () => setPan(false);
panButton.onclick = () => setPan(true);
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
less.onclick = () => zoom(2);
more.onclick = () => zoom(0.5);
node("#fit").onclick = () => zoom(size);
for (const mode of modes)
	mode.onclick = () => {
		document.body.dataset.mode = mode.dataset.mode;
		for (const m of modes) m.setAttribute("aria-pressed", String(m === mode));
		draw();
	};
window.onkeydown = (e) => {
	if (e.altKey || e.ctrlKey || e.metaKey || drag) return;
	if (e.key === "Escape") {
		clearButton.click();
		return;
	}
	const mode = modes[Number(e.key) - 1];
	if (mode) {
		mode.click();
		return;
	}
	if (!data.length) return;
	if (e.key === "+" || e.key === "=") zoom(0.5);
	else if (e.key === "-") zoom(2);
	else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
		e.preventDefault();
		cursor += e.key === "ArrowRight" ? 1 : -1;
		move(first);
	}
};
node("#open").onclick = () => file.click();
file.onchange = async () => {
	const csv = file.files?.[0];
	if (!csv) return;
	file.value = "";
	try {
		if (csv.size > 512 * 1024)
			throw new Error("Choose a loopback CSV below 512 KiB.");
		data = parse(await csv.text());
		for (let c = 0; c < 2; c++) {
			if (data[c].some((v) => v < limits[c][0] || v > limits[c][1]))
				throw new Error(
					"This study requires the 1 Vpp sine and 2 Vpp square-wave profile.",
				);
		}
		node("#name").textContent = csv.name;
		node("#metadata").textContent = "4,096 samples · 1.25 MS/s";
		message.hidden = true;
		main.hidden = false;
		first = 0;
		span = size;
		cursor = size / 2;
		region = undefined;
		setPan(false);
	} catch (err) {
		data = [];
		main.hidden = true;
		message.hidden = false;
		message.textContent = String(err);
	}
};
new ResizeObserver(draw).observe(trace);
document.fonts.ready.then(draw);
