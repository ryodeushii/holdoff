import { linkedAxisZoom } from "./axis-zoom.ts";
import {
	cutoff,
	FREQUENCY_MINIMUM,
	FREQUENCY_STEPS,
	frequencyScale,
	normalized,
	phaseDifference,
	planFraction,
	plotLeft,
	plotRight,
} from "./response.ts";
import type { SweepPoint } from "./sweep.ts";
import {
	loadSweep,
	maxSweepFileBytes,
	type SweepRecord,
} from "./sweep-file.ts";

export const responseTemplate = `<section class="response-controls" hidden>
<div class="sweep-actions"><button type="button" id="baseline-open">Load baseline</button><input id="baseline-file" type="file" accept=".json,application/json" hidden>
<button type="button" id="baseline-clear" hidden>Remove baseline</button>
<label>View <select id="response-view"><option value="raw">Raw</option><option value="corrected" disabled>Corrected</option></select></label></div>
<p id="baseline-status" role="status"></p>
<div class="response-cursors"><label>A · Passband <select id="cursor-a"></select></label><output id="reading-a"></output><label>B · Compare <select id="cursor-b"></select></label><output id="reading-b"></output></div>
<p id="response-delta"></p><p id="response-cutoff"></p></section>`;

const fmt = (n: number) => String(Number(n.toPrecision(5)));
export function responseControls(
	root: HTMLElement,
	canvases: HTMLCanvasElement[],
	update: (points: SweepPoint[], corrected: boolean) => void,
	paint: () => void,
) {
	function get<T extends HTMLElement = HTMLElement>(selector: string) {
		const el = root.querySelector<T>(selector);
		if (!el) throw Error(selector);
		return el;
	}
	const section = get(".response-controls"),
		file = get<HTMLInputElement>("#baseline-file"),
		clear = get("#baseline-clear"),
		status = get("#baseline-status"),
		mode = get<HTMLSelectElement>("#response-view");
	const inputs = ["a", "b"].map((id) =>
		get<HTMLSelectElement>(`#cursor-${id}`),
	);
	const readings = ["a", "b"].map((id) => get(`#reading-${id}`));
	const delta = get("#response-delta"),
		cut = get("#response-cutoff");
	let record: SweepRecord | undefined,
		baseline: SweepRecord | undefined,
		name = "",
		corrected: SweepPoint[] | undefined,
		points: SweepPoint[] = [],
		generation = 0;
	function markers() {
		return section.hidden ? [] : inputs.map((s) => points[s.selectedIndex].hz);
	}
	function read() {
		const [a, b] = inputs.map((input, i) => {
			const p = points[input.selectedIndex];
			readings[i].textContent =
				p.gainDb === undefined || p.phaseDeg === undefined
					? (p.issue ?? "Unavailable")
					: `${fmt(p.gainDb)} dB · ${fmt(p.phaseDeg)}°`;
			return p;
		});
		delta.textContent =
			`B − A: ${b.hz - a.hz} Hz` +
			(a.gainDb !== undefined &&
			b.gainDb !== undefined &&
			a.phaseDeg !== undefined &&
			b.phaseDeg !== undefined
				? ` · ${fmt(b.gainDb - a.gainDb)} dB · ${fmt(phaseDifference(b.phaseDeg, a.phaseDeg))}°`
				: " · unavailable");
		const result = cutoff(points, inputs[0].selectedIndex, !!record?.plan.log);
		const hits = result
			? [result.lower, result.upper].filter((v): v is number => v !== undefined)
			: [];
		cut.textContent = !result
			? "Select a valid passband point for A."
			: `−3 dB from A (${fmt(result.target)} dB): ` +
				(hits.length
					? `≈ ${hits.map(fmt).join(" and ")} Hz · interpolated between adjacent samples`
					: "no crossing bracketed in contiguous data");
		paint();
	}
	function display() {
		if (!record) return;
		const active = mode.value === "corrected" && !!corrected;
		points = active && corrected ? corrected : record.points;
		update(points, active);
		read();
	}
	function match() {
		if (!record) return;
		clear.hidden = !baseline;
		corrected = undefined;
		status.textContent =
			"Use Save sweep on a direct connection, then load it here. JSON always keeps raw results.";
		if (baseline) {
			try {
				const values = normalized(record, baseline);
				const count = values.filter((p) => p.gainDb !== undefined).length;
				if (count) corrected = values;
				const reason = values.find((p) => p.issue)?.issue;
				status.textContent = `${name} · ${count}/${values.length} matched${reason ? ` · ${reason}` : ""}. Only gain and phase change. Verify wiring and loading. JSON stays raw.`;
			} catch (error) {
				status.textContent = `${name} · ${String(error)}`;
			}
		}
		mode.options[1].disabled = !corrected;
		mode.value = corrected ? "corrected" : "raw";
		display();
	}
	get("#baseline-open").onclick = () => file.click();
	file.onchange = async () => {
		const source = file.files?.[0];
		file.value = "";
		if (!source) return;
		const token = ++generation;
		try {
			if (source.size > maxSweepFileBytes)
				throw Error("Sweep exceeds the evidence size limit.");
			const data = loadSweep(await source.text());
			if (token !== generation) return;
			if (!data.plan.reference || data.plan.switching)
				throw Error("Choose a two-input sine sweep.");
			baseline = data;
			name = source.name;
			match();
		} catch (error) {
			if (token === generation) {
				baseline = undefined;
				match();
				status.textContent = `Raw · ${String(error)}`;
			}
		}
	};
	clear.onclick = () => {
		generation++;
		baseline = undefined;
		match();
	};
	mode.onchange = display;
	for (const input of inputs) input.onchange = read;
	/** Where the pointer sits along the whole planned axis, as `frequencyScale` counts it. */
	function position(canvas: HTMLCanvasElement, e: MouseEvent) {
		return planFraction(
			zoom.view,
			(e.clientX - canvas.getBoundingClientRect().left - plotLeft) /
				(canvas.clientWidth - plotLeft - plotRight),
		);
	}
	/** The cursor nearest the pointer and how many pixels away its line is. */
	function nearest(
		canvas: HTMLCanvasElement,
		e: MouseEvent,
		plan: SweepRecord["plan"],
	) {
		const pos = position(canvas, e);
		const [a, b] = markers().map((hz) =>
			Math.abs(frequencyScale(plan)(hz) - pos),
		);
		const cursor = e.shiftKey || a < b ? 0 : 1;
		return {
			cursor,
			pixels:
				((cursor ? b : a) *
					FREQUENCY_STEPS *
					(canvas.clientWidth - plotLeft - plotRight)) /
				zoom.view.span,
		};
	}
	/** A zoomed chart pans unless the press lands on a cursor line; at full span every press moves the nearest cursor. */
	function grabs(canvas: HTMLCanvasElement, e: PointerEvent): boolean {
		if (!record || section.hidden) return false;
		return (
			zoom.full() ||
			e.shiftKey ||
			nearest(canvas, e, record.plan).pixels <=
				(e.pointerType === "touch" ? 22 : 8)
		);
	}
	// Both charts share the frequency axis. Zoom changes the plots only; cursors, cutoff and exports use every point.
	const zoom = linkedAxisZoom(
		canvases,
		{
			active: () =>
				!!record && !section.hidden && record.plan.start !== record.plan.end,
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
			claims: grabs,
		},
		{ minimum: FREQUENCY_MINIMUM },
	);
	zoom.fit(FREQUENCY_STEPS);
	for (const canvas of canvases) {
		let drag: { cursor: number; before: number } | undefined;
		function place(cursor: number, e: MouseEvent) {
			if (section.hidden || !record) return;
			const x = frequencyScale(record.plan);
			const pos = position(canvas, e);
			let best = 0;
			for (let i = 1; i < points.length; i++)
				if (
					Math.abs(x(points[i].hz) - pos) < Math.abs(x(points[best].hz) - pos)
				)
					best = i;
			if (inputs[cursor].selectedIndex !== best) {
				inputs[cursor].selectedIndex = best;
				read();
			}
		}
		canvas.onpointerdown = (e) => {
			if (!record || section.hidden) return;
			if (!e.isPrimary) {
				// A second finger starts a pinch: put back the cursor the first finger moved.
				if (drag && inputs[drag.cursor].selectedIndex !== drag.before) {
					inputs[drag.cursor].selectedIndex = drag.before;
					read();
				}
				drag = undefined;
				return;
			}
			if (e.button !== 0 || !grabs(canvas, e)) return;
			const { cursor } = nearest(canvas, e, record.plan);
			drag = { cursor, before: inputs[cursor].selectedIndex };
			canvas.setPointerCapture(e.pointerId);
			place(cursor, e);
		};
		canvas.onpointermove = (e) => {
			if (e.isPrimary && drag) place(drag.cursor, e);
		};
		canvas.onlostpointercapture = () => {
			drag = undefined;
		};
		// On a zoomed chart a press away from the cursors pans, so a tap there moves the nearest cursor instead.
		canvas.onclick = (e) => {
			if (!record || section.hidden || zoom.full() || zoom.panned(canvas))
				return;
			place(nearest(canvas, e, record.plan).cursor, e);
		};
	}
	return {
		markers,
		/** The part of the frequency axis both charts show, in `FREQUENCY_STEPS`. */
		view: zoom.view,
		reset() {
			generation++;
			section.hidden = true;
			record = undefined;
			corrected = undefined;
			points = [];
			zoom.fit(FREQUENCY_STEPS);
		},
		show(data: SweepRecord) {
			if (!data.plan.reference || !data.points.length) return;
			record = data;
			section.hidden = false;
			for (const [i, input] of inputs.entries()) {
				input.replaceChildren(
					...data.points.map(
						(p) =>
							new Option(`${p.hz.toLocaleString("en-US")} Hz`, String(p.hz)),
					),
				);
				input.selectedIndex =
					data.plan.start < data.plan.end === (i === 0)
						? 0
						: data.points.length - 1;
			}
			match();
		},
	};
}
