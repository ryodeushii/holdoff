import { axisZoom } from "./axis-zoom.ts";
import type { Frame } from "./record.ts";
import { voltsPerCode } from "./settings.ts";
import {
	duration,
	type Transient,
	type TransientSpec,
	transitionLabel,
	verdict,
} from "./transient.ts";
import { quantity } from "./units.ts";

export function evidencePlot(
	root: HTMLElement,
	frame: Frame,
	c: TransientSpec,
	t: Transient,
) {
	const values = frame.values[frame.channels.indexOf(c.channel)];
	const canvas = document.createElement("canvas");
	const text = document.createElement("div");
	const elapsed = duration(t, frame.us);
	const formatTime = (us: number) =>
		quantity(us, "µs", { resolution: frame.us });
	const time = (sample: number) => formatTime(sample * frame.us);
	const settings = frame.acquisition?.settings;
	const step = settings && voltsPerCode(settings, c.channel - 1);
	const voltage = (value: number) => quantity(value, "V", { resolution: step });
	const facts = [
		`${transitionLabel(c, t.rising)} · ${t.reason ?? verdict(t, c, frame.us)}`,
		`Start ${time(t.start)}`,
	];
	if (t.settled !== undefined && elapsed !== undefined)
		facts.push(`Settled ${time(t.settled)} (Δ ${formatTime(elapsed)})`);
	if (t.confirmed !== undefined) facts.push(`Confirmed ${time(t.confirmed)}`);
	if (t.reversals !== undefined) facts.push(`${t.reversals} reversals`);
	if (t.longestUs !== undefined)
		facts.push(`Longest break ${formatTime(t.longestUs)}`);
	if (t.shortestUs !== undefined)
		facts.push(`Shortest pulse ${formatTime(t.shortestUs)}`);
	if (t.excluded) facts.push(`${t.excluded} filtered`);
	if (t.target !== undefined && t.band !== undefined)
		facts.push(`Target ${voltage(t.target)} ±${quantity(t.band, "V")}`);
	if (t.overshoot !== undefined && t.undershoot !== undefined)
		facts.push(
			`Overshoot ${voltage(t.overshoot)} · undershoot ${voltage(t.undershoot)}`,
		);
	if (t.ringCount !== undefined)
		facts.push(`Ringing ${t.ringCount} · late excursions ${t.late ?? 0}`);
	if (
		t.noiseStart !== undefined &&
		t.noiseEnd !== undefined &&
		t.rms !== undefined &&
		t.pkpk !== undefined
	)
		facts.push(
			`Noise [${time(t.noiseStart)}, ${time(t.noiseEnd)}) · AC RMS ${voltage(t.rms)} · p-p ${voltage(t.pkpk)}`,
		);
	facts.push(`CH${c.channel} · ${quantity(frame.us, "µs/sample")}`);
	canvas.tabIndex = 0;
	root.replaceChildren(text, canvas);
	const height = 112,
		margin = 8;
	const start = Math.max(
		0,
		t.start - Math.max(2, Math.ceil((t.end - t.start) * 0.08)),
	);
	const last = t.end - 1;
	const low = c.kind === "bounce" ? c.low : (t.target ?? NaN) - (t.band ?? 0);
	const high = c.kind === "bounce" ? c.high : (t.target ?? NaN) + (t.band ?? 0);
	// The vertical scale covers the whole transition, so it holds still while the view pans.
	let min = Number.isFinite(low) ? low : Infinity,
		max = Number.isFinite(high) ? high : -Infinity;
	for (let i = start; i <= last; i++)
		if (Number.isFinite(values[i])) {
			min = Math.min(min, values[i]);
			max = Math.max(max, values[i]);
		}
	const y = (v: number) =>
		max === min ? 63 : height - 10 - ((v - min) * (height - 40)) / (max - min);
	const markers = new Map<number, string>([[t.start, "Start"]]);
	if (t.settled !== undefined)
		markers.set(
			t.settled,
			t.settled === t.start ? "Start = settled" : "Settled",
		);
	if (t.confirmed !== undefined) markers.set(t.confirmed, "Confirmed");
	// The time axis is counted in sample intervals from `start`. Zoom changes the plot only.
	const zoom = axisZoom(canvas, {
		active: () => last > start,
		area() {
			const { left, top, width } = canvas.getBoundingClientRect();
			return {
				left: left + margin,
				top,
				width: width - 2 * margin,
				height,
			};
		},
		changed: paint,
	});
	zoom.fit(Math.max(1, last - start));
	paint();

	function paint() {
		const from = start + zoom.view.first,
			to = Math.min(last, from + zoom.view.span);
		// The plot has no time axis, so a zoomed view says which part it shows.
		text.textContent = (
			zoom.full() ? facts : [...facts, `Showing ${time(from)} to ${time(to)}`]
		).join("  ·  ");
		canvas.setAttribute("aria-label", `Raw signal. ${text.textContent}`);
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		const width = Math.max(300, canvas.clientWidth);
		const scale = devicePixelRatio;
		canvas.width = width * scale;
		canvas.height = height * scale;
		ctx.scale(scale, scale);
		const x = (i: number) =>
			margin + ((width - 2 * margin) * (i - from)) / zoom.view.span;
		const style = getComputedStyle(root);
		const color = (key: string) => style.getPropertyValue(key);
		if (Number.isFinite(low) && Number.isFinite(high)) {
			ctx.fillStyle = color("--muted");
			ctx.globalAlpha = 0.16;
			ctx.fillRect(0, y(high), width, Math.max(1, y(low) - y(high)));
			ctx.globalAlpha = 1;
		}
		ctx.strokeStyle = color("--c3");
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		let connected = false;
		for (let i = from; i <= to; i++) {
			if (!Number.isFinite(values[i])) {
				connected = false;
				continue;
			}
			if (connected) ctx.lineTo(x(i), y(values[i]));
			else ctx.moveTo(x(i), y(values[i]));
			connected = true;
		}
		ctx.stroke();
		ctx.lineWidth = 1;
		let right = 0;
		for (const [sample, label] of markers) {
			if (sample < from || sample > to) continue;
			ctx.fillStyle = ctx.strokeStyle = color("--muted");
			ctx.beginPath();
			ctx.moveTo(x(sample), 22);
			ctx.lineTo(x(sample), height);
			ctx.stroke();
			const w = ctx.measureText(label).width;
			const left = Math.max(right, Math.min(x(sample), width - w - 4));
			if (left + w <= width) ctx.fillText(label, left, 14);
			right = left + w + 8;
		}
	}
}
