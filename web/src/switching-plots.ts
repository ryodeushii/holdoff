import { linkedAxisZoom, tickDigits } from "./axis-zoom.ts";
import {
	FREQUENCY_MINIMUM,
	FREQUENCY_STEPS,
	frequencyScale,
	frequencyView,
	planFraction,
	plotRight,
} from "./response.ts";
import { frequencies, type SweepPlan, type SweepPoint } from "./sweep.ts";
import { type SwitchingSpec, switchingLimitFields } from "./switching.ts";
import { quantity } from "./units.ts";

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
	["drivePeriodUs", "Drive period (µs)", "drive_period_us"],
] as const;
export const switchingHeadings = [
	"Verdict",
	"Logic",
	...cols.map((c) => c[1]),
	"Point time (ms)",
	"Logic reason",
	"Assessment",
	"Uncertainty",
];
const plotLeft = 76;
export function switchingCells(p: SweepPoint) {
	const r = p.switching;
	return [
		r?.verdict ?? "incomplete",
		r?.logic ?? "incomplete",
		...cols.map(([key]) => r?.[key]),
		p.elapsedMs,
		r?.reason,
		r?.assessment ?? p.issue ?? "No capture.",
		r?.warning,
	];
}

export function summarizeSwitching(
	planned: readonly number[],
	points: readonly SweepPoint[],
) {
	const byHz = new Map<number, SweepPoint>();
	for (const point of points) byHz.set(point.hz, point);
	const counts = { pass: 0, fail: 0, incomplete: 0, untested: 0, warned: 0 };
	let passingHz: number | undefined;
	let firstBlockHz: number | undefined;
	let nonmonotonic = false;
	let passBeyondGap = false;
	// Traverse the planned grid from the low end even for descending sweeps
	// and keep testing for recovery after the contiguous pass run has ended.
	const ascending = planned[0] <= planned[planned.length - 1];
	for (let i = 0; i < planned.length; i++) {
		const hz = planned[ascending ? i : planned.length - i - 1];
		const point = byHz.get(hz);
		const verdict = point
			? (point.switching?.verdict ?? "incomplete")
			: "untested";
		if (verdict === "pass") {
			if (firstBlockHz === undefined) passingHz = hz;
			if (counts.fail) nonmonotonic = true;
			if (counts.incomplete || counts.untested) passBeyondGap = true;
		} else firstBlockHz ??= hz;
		counts[verdict]++;
		if (point?.switching?.warning) counts.warned++;
	}
	return { ...counts, passingHz, firstBlockHz, nonmonotonic, passBeyondGap };
}

export function switchingCsv(points: SweepPoint[], plan: SweepPlan) {
	const setup = plan.switching;
	if (!setup) throw Error("Missing switching settings.");
	const { spec, duty, phase } = setup;
	const headers = [
		"frequency_hz",
		"verdict",
		"logic",
		...cols.map((c) => c[2]),
		"point_elapsed_ms",
		"reason",
		"assessment",
		"warning",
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
	for (const [key, , , , header] of switchingLimitFields) {
		headers.push(header);
		settings.push(spec.limits?.[key] ?? null);
	}
	const summary = summarizeSwitching(frequencies(plan), points);
	headers.push(
		"contiguous_passing_hz",
		"first_nonpassing_or_untested_hz",
		"sweep_pass_count",
		"sweep_fail_count",
		"sweep_incomplete_count",
		"sweep_untested_count",
		"sweep_warning_count",
		"sweep_nonmonotonic",
		"sweep_pass_beyond_gap",
	);
	settings.push(
		summary.passingHz ?? null,
		summary.firstBlockHz ?? null,
		summary.pass,
		summary.fail,
		summary.incomplete,
		summary.untested,
		summary.warned,
		summary.nonmonotonic,
		summary.passBeyondGap,
	);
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
type Numeric = (typeof cols)[number][0];
const charts: [string, string, Numeric, Numeric?][] = [
	["Delay · selected / opposite", "µs", "delayUs", "oppositeDelayUs"],
	["Output transition · rise / fall", "µs", "riseUs", "fallUs"],
	["Output high time", "%", "duty"],
	["Output levels · max / min", "V", "maxV", "minV"],
];
export const switchingTemplate = `<figure class="switch-plots" hidden><figcaption><strong data-switching-summary></strong><br><span data-switching-plot-note></span></figcaption><div>${charts.map(([title]) => `<div class="sweep-chart"><strong>${title}</strong><canvas role="img" tabindex="0" aria-label="${title} versus frequency. See point results for values and verdicts."></canvas></div>`).join("")}</div></figure>`;

export function switchingPlots(host: HTMLElement, select: (i: number) => void) {
	const canvases = Array.from(host.querySelectorAll("canvas"));
	const summaryText = host.querySelector("[data-switching-summary]");
	const plotNote = host.querySelector("[data-switching-plot-note]");
	let active: SweepPlan | undefined,
		series: SweepPoint[] = [],
		planned: number[] = [];
	let plannedIndex = new Map<number, number>();
	let marker = -1;
	// The charts share one frequency axis. Zoom changes the plots only; the summary and CSV use every point.
	const zoom = linkedAxisZoom(
		canvases,
		{
			active: () =>
				!!active?.switching && !host.hidden && active.start !== active.end,
			area(canvas) {
				const { left, top, width, height } = canvas.getBoundingClientRect();
				return {
					left: left + plotLeft,
					top,
					width: width - plotLeft - plotRight,
					height,
				};
			},
			changed: paint,
			// The keys centre on the inspected point.
			focus: () =>
				active && marker >= 0
					? frequencyScale(active)(series[marker].hz) * FREQUENCY_STEPS
					: undefined,
		},
		{ minimum: FREQUENCY_MINIMUM },
	);
	zoom.fit(FREQUENCY_STEPS);
	function paint() {
		if (!active?.switching || host.hidden) return;
		const { spec } = active.switching;
		const shown = frequencyView(active, zoom.view);
		// The vertical scales follow the points in view. A view between two points falls back to every point.
		const inView = series.filter((p) => {
			const across = shown.across(p.hz);
			return across >= 0 && across <= 1;
		});
		const scaled = inView.length ? inView : series;
		const style = getComputedStyle(host);
		const ink = style.getPropertyValue("--muted"),
			grid = style.getPropertyValue("--edge");
		for (const [index, canvas] of canvases.entries()) {
			const [, unit, primary, secondary] = charts[index];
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
				top = index === 0 ? 23 : 10,
				bottom = h - 23;
			const x = (hz: number) => left + shown.across(hz) * (right - left);
			const keys = secondary ? [primary, secondary] : [primary];
			const guides: { limit: number; color: string }[] = [];
			let lo = 0,
				hi = primary === "duty" ? 100 : 0;
			if (primary === "maxV") {
				lo = Math.min(0, spec.vil);
				hi = Math.max(0, spec.vih);
			}
			for (const [key, metric] of switchingLimitFields) {
				const limit = spec.limits?.[key];
				if (limit === undefined || !keys.includes(metric)) continue;
				guides.push({ limit, color: metric === secondary ? "--c4" : "--c3" });
				lo = Math.min(lo, limit);
				hi = Math.max(hi, limit);
			}
			for (const p of scaled)
				for (const k of keys) {
					const v = p.switching?.[k];
					if (v !== undefined && Number.isFinite(v)) {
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
				ctx.fillText(quantity(n, unit), left - 5, y(n), left - 6);
				ctx.moveTo(left, y(n));
				ctx.lineTo(right, y(n));
			}
			const ticks = w < 350 ? 1 : 2;
			const tickHz = Array.from({ length: ticks + 1 }, (_, j) =>
				shown.at(j / ticks),
			);
			// The last pair is the closest in relative terms on a linear axis and typical on a log one.
			const digits = tickDigits(tickHz[ticks - 1], tickHz[ticks], 1);
			for (const [j, hz] of tickHz.entries()) {
				ctx.textAlign = j === 0 ? "left" : j === ticks ? "right" : "center";
				ctx.fillText(
					quantity(hz, "Hz", { digits }),
					x(hz),
					h - 9,
					(right - left) / (ticks + 1),
				);
				ctx.moveTo(x(hz), top);
				ctx.lineTo(x(hz), bottom);
			}
			ctx.stroke();
			// Points outside a zoomed view stay out of the axis labels.
			ctx.save();
			ctx.beginPath();
			ctx.rect(left - 3, 0, right - left + 6, h);
			ctx.clip();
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
			ctx.setLineDash([2, 3]);
			ctx.globalAlpha = 0.7;
			for (const { limit, color } of guides) {
				ctx.strokeStyle = style.getPropertyValue(color);
				ctx.beginPath();
				ctx.moveTo(left, y(limit));
				ctx.lineTo(right, y(limit));
				ctx.stroke();
			}
			ctx.globalAlpha = 1;
			ctx.setLineDash([]);
			if (index === 0) {
				for (const p of series) {
					const px = x(p.hz);
					const verdict = p.switching?.verdict ?? "incomplete";
					if (verdict === "pass") {
						ctx.fillStyle = style.getPropertyValue("--c3");
						ctx.beginPath();
						ctx.arc(px, 9, 3, 0, 2 * Math.PI);
						ctx.fill();
					} else if (verdict === "fail") {
						ctx.strokeStyle = "#ff9288";
						ctx.beginPath();
						ctx.moveTo(px - 3, 6);
						ctx.lineTo(px + 3, 12);
						ctx.moveTo(px + 3, 6);
						ctx.lineTo(px - 3, 12);
						ctx.stroke();
					} else {
						ctx.strokeStyle = style.getPropertyValue("--c4");
						ctx.strokeRect(px - 3, 6, 6, 6);
					}
				}
			}
			if (marker >= 0) {
				const px = x(series[marker].hz);
				ctx.strokeStyle = ink;
				ctx.beginPath();
				ctx.moveTo(px, top);
				ctx.lineTo(px, bottom);
				ctx.stroke();
			}
			// The scale covers the points in view, so a line to a point outside it can leave the plot.
			ctx.beginPath();
			ctx.rect(left - 3, top - 3, right - left + 6, bottom - top + 6);
			ctx.clip();
			for (const [i, key] of keys.entries()) {
				ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(
					i ? "--c4" : "--c3",
				);
				ctx.lineWidth = 1.5;
				ctx.setLineDash(i ? [5, 3] : []);
				ctx.beginPath();
				let previous: number | undefined;
				for (const p of series) {
					const step = plannedIndex.get(p.hz);
					const n = p.switching?.[key];
					if (n === undefined || !Number.isFinite(n)) {
						previous = undefined;
						continue;
					}
					const px = x(p.hz),
						py = y(n);
					if (
						step !== undefined &&
						previous !== undefined &&
						step - previous === 1
					)
						ctx.lineTo(px, py);
					else ctx.moveTo(px, py);
					previous = step;
					ctx.fillRect(px - 2, py - 2, 4, 4);
				}
				ctx.stroke();
			}
			ctx.restore();
		}
	}
	for (const canvas of canvases)
		canvas.onclick = (e) => {
			if (!active || !series.length || zoom.panned(canvas)) return;
			const scale = frequencyScale(active),
				pos = planFraction(
					zoom.view,
					(e.offsetX - plotLeft) / (canvas.clientWidth - plotLeft - plotRight),
				);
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
			planned = plan.switching ? frequencies(plan) : [];
			plannedIndex = new Map(planned.map((hz, index) => [hz, index]));
			marker = -1;
			zoom.fit(FREQUENCY_STEPS);
			host.hidden = true;
		},
		mark(i: number) {
			marker = i;
			paint();
		},
		update() {
			if (!active?.switching || !summaryText || !plotNote) return;
			const { spec, duty } = active.switching;
			host.hidden = false;
			const summary = summarizeSwitching(planned, series);
			const coverage =
				summary.passingHz === undefined
					? "No passing run from the lowest planned frequency."
					: `Highest tested passing frequency from the low end: ${quantity(summary.passingHz, "Hz")}.`;
			const caveats = [
				`${summary.pass} pass, ${summary.fail} fail, ${summary.incomplete} incomplete, ${summary.untested} untested.`,
				summary.firstBlockHz === undefined
					? ""
					: `First fail, incomplete or untested point from the low end: ${quantity(summary.firstBlockHz, "Hz")}.`,
				summary.untested ? "Partial sweep." : "",
				summary.nonmonotonic ? "Nonmonotonic: a pass follows a failure." : "",
				summary.passBeyondGap
					? "Passes beyond a gap do not extend the low-end run."
					: "",
				summary.warned ? `${summary.warned} with uncertainty warnings.` : "",
				"Only tested points establish a result, not a cutoff.",
			];
			summaryText.textContent = [coverage, ...caveats.filter(Boolean)].join(
				" ",
			);
			const levels = ({ mode, low, mid, high }: SwitchingSpec["drive"]) => {
				const unit = mode === "volts" ? "V" : "%";
				return `${quantity(low, unit)} / ${quantity(mid, unit)} / ${quantity(high, unit)}`;
			};
			const limitNote = switchingLimitFields.some(
				([key]) => spec.limits?.[key] !== undefined,
			)
				? " Dotted guides show optional limits."
				: " Verdict checks logic only.";
			plotNote.textContent = `Square ${quantity(duty, "%", { digits: 3 })} · ${quantity(active.switching.phase, "°")} · CH${active.reference} → CH${active.response} · ${edgeNames(spec)} · ${spec.inverted ? "inverting" : "non-inverting"}. Drive ${levels(spec.drive)} · output ${levels(spec.output)}. Solid / dashed traces in label order. Shading: ${quantity(spec.vil, "V")} to ${quantity(spec.vih, "V")} undefined.${limitNote} Delay chart symbols: circle pass, cross fail, square incomplete. Select a point to inspect.`;
			paint();
		},
	};
}
