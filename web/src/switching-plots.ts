import { frequencyScale, plotLeft, plotRight } from "./response.ts";
import type { SweepPlan, SweepPoint } from "./sweep.ts";
import type { SwitchingResult, SwitchingSpec } from "./switching.ts";

type Numeric = Exclude<keyof SwitchingResult, "logic" | "reason">;
const cols = [
	["delayUs", "Delay (µs)", "delay_us"],
	["oppositeDelayUs", "Opposite (µs)", "opposite_delay_us"],
	["riseUs", "Rise (µs)", "rise_us"],
	["fallUs", "Fall (µs)", "fall_us"],
	["duty", "High (%)", "high_pct"],
	["minV", "Min (V)", "min_v"],
	["maxV", "Max (V)", "max_v"],
	["driveMid", "Drive (V)", "drive_mid_v"],
	["outputMid", "Output (V)", "output_mid_v"],
	["pairs", "Pairs", "pairs"],
] as const;
export const switchingHeadings = [
	"Point time (ms)",
	...cols.map((c) => c[1]),
	"Logic",
	"Reason",
];
const fmt = (n: number) => String(Number(n.toPrecision(4)));
export function switchingCells(p: SweepPoint) {
	const r = p.switching;
	return [
		p.elapsedMs,
		...cols.map(([key]) => r?.[key]),
		r?.logic ?? "incomplete",
		r?.reason ?? p.issue ?? "No capture",
	];
}
export function switchingCsv(points: SweepPoint[], plan: SweepPlan) {
	const setup = plan.switching;
	if (!setup) throw Error("Missing switching settings.");
	const { spec, duty, phase } = setup;
	const headers = [
		"frequency_hz",
		"point_elapsed_ms",
		...cols.map((c) => c[2]),
		"logic",
		"reason",
		"drive_ch",
		"output_ch",
		"requested_duty_pct",
		"phase_deg",
		"drive_edge",
		"output_edge",
		"inverted",
		"vil_v",
		"vih_v",
	];
	const settings: (string | number | boolean | null)[] = [
		plan.reference,
		plan.response,
		duty,
		phase,
		spec.driveEdge,
		spec.outputEdge,
		spec.inverted,
		spec.vil,
		spec.vih,
	];
	for (const name of ["drive", "output"] as const) {
		const t = spec[name];
		headers.push(`${name}_mode`, `${name}_low`, `${name}_mid`, `${name}_high`);
		settings.push(t.mode, t.low, t.mid, t.high);
	}
	return [
		headers.join(","),
		...points.map((p) =>
			[p.hz, ...switchingCells(p), ...settings]
				.map((v) =>
					typeof v === "string" ? `"${v.replaceAll('"', '""')}"` : v,
				)
				.join(","),
		),
		"",
	].join("\r\n");
}
function edgeNames(spec: SwitchingSpec) {
	return [spec.driveEdge, spec.outputEdge]
		.map((e) => (e === "rising" ? "↑" : "↓"))
		.join(" → ");
}
const charts: [string, Numeric, Numeric?][] = [
	["Delay (µs) · selected / opposite", "delayUs", "oppositeDelayUs"],
	["Output transition (µs) · rise / fall", "riseUs", "fallUs"],
	["Output high time (%)", "duty"],
	["Output levels (V) · max / min", "maxV", "minV"],
];
export const switchingTemplate = `<figure class="switch-plots" hidden><figcaption></figcaption><div>${charts.map(([title]) => `<div class="sweep-chart"><strong>${title}</strong><canvas role="img" aria-label="${title} versus frequency in Hz. See point results for values."></canvas></div>`).join("")}</div></figure>`;

export function switchingPlots(host: HTMLElement, select: (i: number) => void) {
	const canvases = Array.from(host.querySelectorAll("canvas"));
	const caption = host.querySelector("figcaption");
	let active: SweepPlan | undefined,
		series: SweepPoint[] = [];
	let marker = -1;
	function paint() {
		if (!active?.switching || host.hidden) return;
		const { spec } = active.switching;
		const scale = frequencyScale(active);
		const style = getComputedStyle(host);
		const ink = style.getPropertyValue("--muted"),
			grid = style.getPropertyValue("--edge");
		for (const [index, canvas] of canvases.entries()) {
			const [, primary, secondary] = charts[index];
			const w = canvas.clientWidth,
				h = canvas.clientHeight,
				ctx = canvas.getContext("2d");
			if (!ctx || w < 128 || h < 64) continue;
			const dpr = devicePixelRatio;
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			const left = plotLeft,
				right = w - plotRight,
				top = 10,
				bottom = h - 23;
			const x = (hz: number) => left + scale(hz) * (right - left);
			const keys = secondary ? [primary, secondary] : [primary];
			let lo = 0,
				hi = primary === "duty" ? 100 : 0;
			if (primary === "maxV") {
				lo = Math.min(0, spec.vil);
				hi = Math.max(0, spec.vih);
			}
			for (const p of series)
				for (const k of keys) {
					const v = p.switching?.[k];
					if (v !== undefined) {
						lo = Math.min(lo, v);
						hi = Math.max(hi, v);
					}
				}
			if (hi === lo) hi = lo + 1;
			const y = (n: number) => bottom - ((n - lo) / (hi - lo)) * (bottom - top);
			ctx.font = `11px ${style.getPropertyValue("--mono")}`;
			ctx.textBaseline = "middle";
			ctx.fillStyle = ink;
			ctx.strokeStyle = grid;
			ctx.textAlign = "right";
			ctx.beginPath();
			for (const n of [lo, (hi + lo) / 2, hi]) {
				ctx.fillText(fmt(n), left - 5, y(n), left - 6);
				ctx.moveTo(left, y(n));
				ctx.lineTo(right, y(n));
			}
			const start = Math.min(active.start, active.end),
				end = Math.max(active.start, active.end);
			const ticks = w < 350 ? 1 : 2;
			for (let j = 0; j <= ticks; j++) {
				const f = j / ticks,
					hz = active.log
						? start * (end / start) ** f
						: start + (end - start) * f;
				ctx.textAlign = j === 0 ? "left" : j === ticks ? "right" : "center";
				ctx.fillText(
					`${fmt(hz)} Hz`,
					x(hz),
					h - 9,
					(right - left) / (ticks + 1),
				);
				ctx.moveTo(x(hz), top);
				ctx.lineTo(x(hz), bottom);
			}
			ctx.stroke();
			if (primary === "maxV") {
				ctx.fillStyle = style.getPropertyValue("--c4");
				ctx.globalAlpha = 0.12;
				ctx.fillRect(
					left,
					y(spec.vih),
					right - left,
					y(spec.vil) - y(spec.vih),
				);
				ctx.globalAlpha = 1;
			}
			if (marker >= 0) {
				const px = x(series[marker].hz);
				ctx.strokeStyle = ink;
				ctx.beginPath();
				ctx.moveTo(px, top);
				ctx.lineTo(px, bottom);
				ctx.stroke();
			}
			for (const [i, key] of keys.entries()) {
				ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(
					i ? "--c4" : "--c3",
				);
				ctx.lineWidth = 1.5;
				ctx.setLineDash(i ? [5, 3] : []);
				ctx.beginPath();
				let line = false;
				for (const p of series) {
					const n = p.switching?.[key];
					if (n === undefined) {
						line = false;
						continue;
					}
					const px = x(p.hz),
						py = y(n);
					if (line) ctx.lineTo(px, py);
					else ctx.moveTo(px, py);
					line = true;
					ctx.fillRect(px - 2, py - 2, 4, 4);
				}
				ctx.stroke();
			}
		}
	}
	for (const canvas of canvases)
		canvas.onclick = (e) => {
			if (!active || !series.length) return;
			const scale = frequencyScale(active),
				pos =
					(e.offsetX - plotLeft) / (canvas.clientWidth - plotLeft - plotRight);
			let nearest = 0;
			for (let i = 1; i < series.length; i++)
				if (
					Math.abs(scale(series[i].hz) - pos) <
					Math.abs(scale(series[nearest].hz) - pos)
				)
					nearest = i;
			select(nearest);
		};
	new ResizeObserver(paint).observe(host);
	return {
		begin(plan: SweepPlan, points: SweepPoint[]) {
			active = plan;
			series = points;
			marker = -1;
			host.hidden = true;
		},
		mark(i: number) {
			marker = i;
			paint();
		},
		update() {
			if (!active?.switching || !caption) return;
			const { spec, duty } = active.switching;
			host.hidden = false;
			let passes = 0,
				failed = 0;
			for (const p of series) {
				if (p.switching?.logic === "pass") passes++;
				else if (p.switching?.logic === "fail") failed++;
			}
			const levels = ({ mode, low, mid, high }: SwitchingSpec["drive"]) =>
				`${low} / ${mid} / ${high} ${mode === "volts" ? "V" : "%"}`;
			caption.textContent = `Square ${duty}% · ${active.switching.phase}° · CH${active.reference} → CH${active.response} · ${edgeNames(spec)} · ${spec.inverted ? "inverting" : "non-inverting"} · ${passes} pass, ${failed} fail, ${series.length - passes - failed} incomplete. Drive ${levels(spec.drive)} · output ${levels(spec.output)}. Solid / dashed in label order. Shading: ${spec.vil}–${spec.vih} V undefined. Select a point to inspect.`;
			paint();
		},
	};
}
