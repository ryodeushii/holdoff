import "./sweep-panel.css";
import { axisZoom, tickDigits } from "./axis-zoom.ts";
import type { Generator } from "./burst.ts";
import type { ExperimentSweep } from "./experiment-file.ts";
import { defaults as channelColors } from "./layout-data.ts";
import {
	FREQUENCY_STEPS,
	frequencyView,
	plotLeft,
	plotRight,
} from "./response.ts";
import { responseControls, responseTemplate } from "./response-controls.ts";
import { timing } from "./settings.ts";
import {
	defaultMinimumCycles,
	frequencies,
	maxSweepCycles,
	maxSweepPoints,
	type SweepPlan,
	type SweepPoint,
} from "./sweep.ts";
import {
	loadSweep,
	maxSweepFileBytes,
	maxSweepRepeats,
	type SweepTrial,
	saveSweep,
} from "./sweep-file.ts";
import { trialSummary, trialsCsv } from "./sweep-trials.ts";
import {
	drawSweepEvidence,
	evidenceArea,
	evidenceSamples,
} from "./sweep-view.ts";
import { switchingFields } from "./switching-fields.ts";
import {
	switchingCells,
	switchingCsv,
	switchingHeadings,
	switchingPlots,
	switchingTemplate,
} from "./switching-plots.ts";

const channels = `<option value="1">CH1</option><option value="2">CH2</option><option value="3">CH3</option><option value="4">CH4</option>`;
const template = `<details class="sweep-panel">
	<summary>Stepped frequency sweep</summary>
	<fieldset class="sweep-settings">
		<legend>Sweep settings</legend>
		<div class="sweep-fields">
			<label>Start (Hz)<input id="sweep-start-hz" type="number" step="1" value="1000" required></label>
			<label>End (Hz)<input id="sweep-end-hz" type="number" step="1" value="10000" required></label>
			<label>Points<input id="sweep-count" type="number" min="2" max="${maxSweepPoints}" step="1" value="21" required></label>
			<label>Spacing<select id="sweep-spacing"><option value="linear">Linear</option><option value="log">Logarithmic</option><option value="list">List · linear axis</option><option value="list-log">List · log axis</option></select></label>
			<label>Settling dwell (ms)<input id="sweep-dwell" type="number" min="10" max="10000" step="any" value="100" required></label>
			<label>Measurement<select id="sweep-measurement"><option value="output">Output only</option><option value="response">Gain and phase</option><option value="switching">Square switching</option></select></label>
		</div>
		<div class="sweep-fields" id="sweep-list" hidden>
			<label>Frequencies (whole Hz, ascending or descending)
				<input id="sweep-steps" type="text" autocomplete="off" maxlength="2048" placeholder="1000, 2000, 5000, 10000" spellcheck="false">
			</label>
		</div>
		<output id="sweep-preview"></output>
		<div class="sweep-fields" id="sweep-channels" hidden>
			<label>Reference input<select id="sweep-reference">${channels}</select></label>
			<label>Response input<select id="sweep-response">${channels}</select></label>
			<label>Minimum measured cycles<input id="sweep-cycles" type="number" min="${defaultMinimumCycles}" max="${maxSweepCycles}" step="1" value="${defaultMinimumCycles}" required></label>
		</div>
		<div id="sweep-switching" hidden></div>
	</fieldset>
	<p id="sweep-limits"></p>
	<p>Dwell is the wait after output starts. Measured cycles set the minimum span of the capture after dwell. Both exclude USB overhead. For a descending sweep, set Start above End.</p>
	<p id="sweep-warning"><strong>Starting a sweep turns on output.</strong> It uses the draft’s Vpp, offset, phase and, for square waves, duty. Actual peaks can exceed the draft. Check the connected device’s limits. Use <strong>Stop output</strong> in the app header to stop the sweep.</p>
	<p id="sweep-validation" role="status"></p>
	<p id="sweep-availability">Select a valid continuous sine draft while output is off and the scope is idle.</p>
	<div class="sweep-actions">
		<button type="button" class="primary" id="sweep-start" aria-describedby="sweep-warning sweep-validation" disabled>Start sweep</button>
		<input hidden type="file" id="sweep-file" accept=".json,application/json">
		<button type="button" id="sweep-open">Open sweep</button>
		<span id="sweep-status" role="status"></span>
	</div>
	<div class="sweep-progress" hidden>
		<progress id="sweep-progress" aria-label="Sweep points completed"></progress>
		<span id="sweep-current"></span>
	</div>
	<figure class="sweep-charts" hidden>
		<figcaption>Frequency response <span id="sweep-chart-note"></span></figcaption>
		${responseTemplate}
		<div class="sweep-chart"><strong>Gain (dB)</strong><canvas id="sweep-gain" role="img" tabindex="0" aria-label="Gain in decibels versus frequency in Hz. Values are in the results table."></canvas></div>
		<div class="sweep-chart"><strong>Phase (°)</strong><canvas id="sweep-phase" role="img" tabindex="0" aria-label="Phase in degrees versus frequency in Hz. Values are in the results table."></canvas></div>
	</figure>
	${switchingTemplate}
	<div class="sweep-results" hidden>
		<div class="sweep-actions"><strong>Point results</strong><button type="button" id="sweep-save">Save sweep</button><button type="button" id="sweep-export">Export CSV</button><button type="button" id="sweep-trials-export" hidden>Trials CSV</button></div>
		<p id="sweep-inspect-hint" hidden>Select a frequency to inspect both inputs. +N shows the number of repeats.</p>
		<div class="sweep-table" role="region" aria-label="Sweep point results" tabindex="0">
			<table aria-label="Sweep point results in sweep order">
				<thead><tr></tr></thead>
				<tbody></tbody>
			</table>
		</div>
		<section class="sweep-evidence" aria-labelledby="sweep-evidence-title" hidden>
			<div class="sweep-actions">
				<h3 id="sweep-evidence-title" tabindex="-1"></h3>
				<button type="button" id="sweep-repeat" aria-describedby="sweep-warning">Repeat this point…</button>
			</div>
			<div id="sweep-evidence-versions" hidden>
				<div class="sweep-actions">
					<label>Capture <select id="sweep-trial"></select></label>
					<span id="sweep-trial-count"></span>
				</div>
				<div id="sweep-trial-stats" hidden>
					<strong>Raw response</strong><span>Mean</span><span>Population σ</span>
					<span>Gain (dB)</span><output aria-label="Mean gain in dB"></output><output aria-label="Gain standard deviation in dB"></output>
					<span>Phase (°) · circular</span><output aria-label="Circular mean phase in degrees"></output><output aria-label="Circular standard deviation in degrees"></output>
				</div>
				<p id="sweep-trial-note"></p>
			</div>
			<p id="sweep-evidence-summary"></p>
			<p id="sweep-evidence-issue" hidden></p>
			<div class="sweep-evidence-plot" hidden>
				<div class="sweep-actions">
					<strong>Raw ADC codes</strong>
					<label><input type="checkbox" id="sweep-fit-window" checked> Fit window only</label>
				</div>
				<p id="sweep-evidence-window"></p>
				<div class="sweep-evidence-inputs">
					<span id="sweep-evidence-reference"></span>
					<span id="sweep-evidence-response"></span>
				</div>
				<canvas id="sweep-traces" role="img" tabindex="0" aria-label="Simultaneous reference and response ADC codes versus nominal time from the first usable sample."></canvas>
			</div>
		</section>
	</div>
</details>`;

type Metric = "gainDb" | "phaseDeg";
const finite = (value: number | undefined): value is number =>
	value !== undefined && Number.isFinite(value);
const compact = (value: number, digits = 4) =>
	Number(value.toPrecision(digits)).toString();
const frequencyTick = (hz: number, digits: number) => {
	if (hz >= 1e6) return `${compact(hz / 1e6, digits)}M`;
	if (hz >= 1000) return `${compact(hz / 1000, digits)}k`;
	return compact(hz, digits);
};

function draw(
	canvas: HTMLCanvasElement,
	points: SweepPoint[],
	plan: SweepPlan,
	metric: Metric,
	markers: number[],
	/** The part of the frequency axis to draw, in `FREQUENCY_STEPS` across the plan. */
	view: { first: number; span: number },
) {
	const width = canvas.clientWidth;
	const height = canvas.clientHeight;
	if (width < 128 || !height) return;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const dpr = devicePixelRatio;
	const pixelWidth = Math.round(width * dpr);
	const pixelHeight = Math.round(height * dpr);
	if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
	if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, width, height);
	const style = getComputedStyle(canvas);
	const ink = style.getPropertyValue("--muted");
	const phase = metric === "phaseDeg";
	const trace = style.getPropertyValue(phase ? "--c4" : "--c3");
	const left = plotLeft;
	const right = width - plotRight;
	const top = 9;
	const bottom = height - 23;
	const plotWidth = right - left;
	const plotHeight = bottom - top;
	const shown = frequencyView(plan, view);
	const zoomed = view.span < FREQUENCY_STEPS;
	const x = (hz: number) => left + shown.across(hz) * plotWidth;
	// The vertical scale follows the points in view, so zooming into a passband
	// shows its ripple. A view between two points falls back to every point.
	let min = Infinity;
	let max = -Infinity;
	for (const inView of [true, false]) {
		for (const point of points) {
			const value = point[metric];
			const across = shown.across(point.hz);
			if (!finite(value) || (inView && (across < 0 || across > 1))) continue;
			min = Math.min(min, value);
			max = Math.max(max, value);
		}
		if (min <= max) break;
	}
	const hasValues = min <= max;
	if (phase && hasValues) {
		const extent = Math.min(
			180,
			Math.max(1, Math.ceil(Math.max(Math.abs(min), Math.abs(max)))),
		);
		min = -extent;
		max = extent;
	} else if (hasValues) {
		// Keep small passband variations visible without magnifying numerical noise.
		const step = Math.max(0.05, 10 ** Math.floor(Math.log10(max - min)));
		min = Math.floor(min / step) * step;
		max = Math.ceil(max / step) * step;
		if (min === max) {
			min -= step;
			max += step;
		}
	}
	const y = (value: number) =>
		bottom - ((value - min) / (max - min)) * plotHeight;
	ctx.font = `11px ${style.getPropertyValue("--mono")}`;
	ctx.fillStyle = ink;
	ctx.strokeStyle = style.getPropertyValue("--edge");
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.textAlign = "right";
	ctx.textBaseline = "middle";
	if (hasValues) {
		for (let i = 0; i <= 2; ++i) {
			const value = min + ((max - min) * i) / 2;
			const row = y(value);
			ctx.moveTo(left, row);
			ctx.lineTo(right, row);
			ctx.fillText(compact(value), left - 6, row);
		}
	}
	ctx.textBaseline = "top";
	const lastHz = shown.at(1);
	const span = lastHz - shown.at(0);
	// Whole-hertz labels fit only the unzoomed plan, whose ends are whole hertz.
	const exactTicks = !zoomed && span / lastHz < 0.01;
	const divisions = Math.max(
		1,
		Math.min(zoomed ? 4 : span, width >= 480 ? 4 : width >= 220 ? 2 : 1),
	);
	// The last pair of ticks is the closest in relative terms on a linear axis and typical on a log one.
	const digits = zoomed
		? tickDigits(shown.at(1 - 1 / divisions), lastHz, 1)
		: 4;
	for (let i = 0; i <= divisions; ++i) {
		if (!span && i) break;
		const hz = shown.at(i / divisions);
		const tick = x(exactTicks ? Math.round(hz) : hz);
		ctx.moveTo(tick, top);
		ctx.lineTo(tick, bottom);
		ctx.textAlign = i === 0 ? "left" : i === divisions ? "right" : "center";
		const label = exactTicks
			? String(Math.round(hz))
			: frequencyTick(hz, digits);
		ctx.fillText(label, tick, bottom + 7);
	}
	ctx.stroke();
	if (!hasValues) {
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(
			"No valid measurements",
			(left + right) / 2,
			(top + bottom) / 2,
			plotWidth,
		);
		return;
	}
	// Points and cursors outside a zoomed view stay out of the axis labels, and
	// so does a line to a point beyond the scale of the points in view.
	ctx.save();
	ctx.beginPath();
	ctx.rect(left - 3, top - 3, plotWidth + 6, plotHeight + 6);
	ctx.clip();
	ctx.strokeStyle = trace;
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	let previous: number | undefined;
	for (const point of points) {
		const value = point[metric];
		if (!finite(value)) {
			previous = undefined;
			continue;
		}
		const px = x(point.hz);
		const py = y(value);
		if (previous === undefined || (phase && Math.abs(value - previous) > 180)) {
			ctx.moveTo(px, py);
		} else {
			ctx.lineTo(px, py);
		}
		previous = value;
	}
	ctx.stroke();
	ctx.fillStyle = trace;
	ctx.beginPath();
	for (const point of points) {
		const value = point[metric];
		if (!finite(value)) continue;
		const px = x(point.hz);
		const py = y(value);
		ctx.moveTo(px + 2, py);
		ctx.arc(px, py, 2, 0, 2 * Math.PI);
	}
	ctx.fill();
	ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue("--muted");
	ctx.textBaseline = "top";
	ctx.lineWidth = 1;
	for (const [i, hz] of markers.entries()) {
		const px = x(hz);
		ctx.setLineDash(i ? [2, 3] : [6, 3]);
		ctx.beginPath();
		ctx.moveTo(px, top);
		ctx.lineTo(px, bottom);
		ctx.stroke();
		const align = px > right - 18 ? -1 : 1;
		ctx.textAlign = align < 0 ? "right" : "left";
		ctx.fillText(i ? "B" : "A", px + align * 4, top + 2 + i * 13);
	}
	ctx.restore();
}

const values = (point: SweepPoint) => [
	point.elapsedMs,
	point.gainDb,
	point.phaseDeg,
	point.referenceVpp,
	point.responseVpp,
];

function exportCsv(points: SweepPoint[], raw: SweepPoint[]) {
	const corrected = points !== raw;
	const lines = [
		`frequency_hz,point_elapsed_ms,${corrected ? "corrected_gain_db,corrected_phase_deg,raw_gain_db,raw_phase_deg" : "gain_db,phase_deg"},reference_vpp,response_vpp,issue`,
	];
	for (const [i, point] of points.entries()) {
		const cells = values(point).map((value) =>
			finite(value) ? String(value) : "",
		);
		if (corrected)
			cells.splice(
				3,
				0,
				String(raw[i].gainDb ?? ""),
				String(raw[i].phaseDeg ?? ""),
			);
		cells.push(point.issue ? `"${point.issue.replaceAll('"', '""')}"` : "");
		lines.push(`${point.hz},${cells.join(",")}`);
	}
	download(`${lines.join("\r\n")}\r\n`, "csv", "text/csv");
}
function download(text: string, extension: string, type: string) {
	const link = document.createElement("a");
	link.href = URL.createObjectURL(new Blob([text], { type }));
	link.download = `hantek-sweep-${Date.now()}.${extension}`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function sweepPanel(
	root: HTMLElement,
	start: (plan: SweepPlan, repeat?: boolean) => void,
) {
	root.innerHTML = template;
	function element<T extends HTMLElement = HTMLElement>(selector: string) {
		const match = root.querySelector<T>(selector);
		if (!match) throw new Error(`Missing sweep element: ${selector}`);
		return match;
	}
	const fields = element<HTMLFieldSetElement>(".sweep-settings");
	const startHz = element<HTMLInputElement>("#sweep-start-hz");
	const endHz = element<HTMLInputElement>("#sweep-end-hz");
	const count = element<HTMLInputElement>("#sweep-count");
	const dwell = element<HTMLInputElement>("#sweep-dwell");
	const minimumCycles = element<HTMLInputElement>("#sweep-cycles");
	const spacing = element<HTMLSelectElement>("#sweep-spacing");
	const list = element("#sweep-list");
	const steps = element<HTMLInputElement>("#sweep-steps");
	const preview = element("#sweep-preview");
	const measurement = element<HTMLSelectElement>("#sweep-measurement");
	const reference = element<HTMLSelectElement>("#sweep-reference");
	const response = element<HTMLSelectElement>("#sweep-response");
	response.value = "2";
	const channelFields = element("#sweep-channels");
	const limits = element("#sweep-limits");
	const validation = element("#sweep-validation");
	const availability = element("#sweep-availability");
	const startButton = element<HTMLButtonElement>("#sweep-start");
	const status = element("#sweep-status");
	const progress = element<HTMLProgressElement>("#sweep-progress");
	const progressRow = element(".sweep-progress");
	const current = element("#sweep-current");
	const charts = element(".sweep-charts");
	const chartNote = element("#sweep-chart-note");
	const gain = element<HTMLCanvasElement>("#sweep-gain");
	const phase = element<HTMLCanvasElement>("#sweep-phase");
	const results = element(".sweep-results");
	const rows = element<HTMLTableSectionElement>("tbody");
	const inspectHint = element("#sweep-inspect-hint");
	const evidencePanel = element(".sweep-evidence");
	const evidenceTitle = element("#sweep-evidence-title");
	const evidenceSummary = element("#sweep-evidence-summary");
	const evidenceIssue = element("#sweep-evidence-issue");
	const evidencePlot = element(".sweep-evidence-plot");
	const evidenceWindow = element("#sweep-evidence-window");
	const evidenceReference = element("#sweep-evidence-reference");
	const evidenceResponse = element("#sweep-evidence-response");
	const evidenceVersions = element("#sweep-evidence-versions");
	const trialSelect = element<HTMLSelectElement>("#sweep-trial");
	const trialCount = element("#sweep-trial-count");
	const trialStats = element("#sweep-trial-stats");
	const trialValues = trialStats.querySelectorAll("output");
	const trialNote = element("#sweep-trial-note");
	const trialExport = element<HTMLButtonElement>("#sweep-trials-export");
	const fitWindow = element<HTMLInputElement>("#sweep-fit-window");
	const traces = element<HTMLCanvasElement>("#sweep-traces");
	const repeatButton = element<HTMLButtonElement>("#sweep-repeat");
	const points: SweepPoint[] = [];
	const switchRoot = element("#sweep-switching");
	const thresholds = switchingFields(switchRoot, validate);
	const switchingView = switchingPlots(element(".switch-plots"), (i) =>
		rows.rows[i]?.querySelector("button")?.click(),
	);
	let wave: Generator | undefined;
	let enabled = false;
	let running = false;
	let opening = false;
	let offline = false;
	let draft: SweepPlan | undefined;
	let run: SweepPlan | undefined;
	let issues = 0;
	let levels = { vpp: 0, offset: 0 };
	let selected: { point: SweepPoint; button: HTMLButtonElement } | undefined;
	let repeats: SweepTrial[] = [];
	const repeatCounts = new Map<number, HTMLElement>();
	let versions: (SweepTrial & { excluded?: string })[] = [];
	let repeatRun:
		| { vpp: number; offset: number; point?: SweepPoint }
		| undefined;
	const open = element<HTMLButtonElement>("#sweep-open");
	const file = element<HTMLInputElement>("#sweep-file");
	open.onclick = () => file.click();
	file.onchange = async () => {
		const input = file.files?.[0];
		file.value = "";
		if (!input || running) return;
		opening = true;
		syncControls();
		try {
			if (input.size > maxSweepFileBytes)
				throw new Error("Sweep file exceeds the evidence size limit.");
			const record = loadSweep(await input.text());
			if (running) return;
			panel.begin(record, record.plan);
			repeats = record.repeats ?? [];
			for (const point of record.points) panel.append(point);
			panel.finish(undefined, true);
			repaint();
		} catch (error) {
			status.textContent =
				error instanceof Error ? error.message : String(error);
			status.dataset.error = "";
		} finally {
			opening = false;
			syncControls();
		}
	};
	element<HTMLButtonElement>("#sweep-save").onclick = () => {
		if (run)
			download(
				saveSweep({ plan: run, points, ...levels, repeats }),
				"json",
				"application/json",
			);
	};

	trialExport.onclick = () => {
		if (run)
			download(
				trialsCsv({ plan: run, points, ...levels, repeats }),
				"trials.csv",
				"text/csv",
			);
	};
	function syncControls() {
		fields.disabled = running;
		open.disabled = running || opening;
		const square = measurement.value === "switching";
		const ready = enabled && wave?.shape === (square ? "Square" : "Sine");
		startButton.disabled = running || opening || !ready || !draft;
		repeatButton.hidden = offline;
		const full = !run?.switching && repeats.length >= maxSweepRepeats;
		repeatButton.textContent = full
			? "Repeat limit reached"
			: "Repeat this point…";
		trialExport.hidden = !repeats.length || !!run?.switching;
		repeatButton.disabled =
			running ||
			opening ||
			offline ||
			!enabled ||
			!selected ||
			full ||
			wave?.shape !== (run?.switching ? "Square" : "Sine") ||
			!!(
				run?.switching &&
				(wave?.duty !== run.switching.duty ||
					wave?.phase !== run.switching.phase)
			);
		availability.hidden = ready || running;
		availability.textContent = `Select a valid continuous ${square ? "square" : "sine"} draft while output is off and the scope is idle.`;
	}
	function validate() {
		const measured = measurement.value !== "output";
		const square = measurement.value === "switching";
		const custom = spacing.value.startsWith("list");
		list.hidden = !custom;
		for (const input of [startHz, endHz, count]) input.disabled = custom;
		switchRoot.hidden = !square;
		channelFields.hidden = !measured;
		limits.textContent = square
			? "Reference is the drive. Response is the output. Use DC coupling for logic levels. Each point uses 32,768 slots per input and the fastest timebase covering the requested cycles."
			: measured
				? "32 Hz–12 MHz in whole Hz. Connect the drive signal to Reference and the return to Response. Capture uses the selected inputs’ ranges from the strip above the plot."
				: "1 Hz–25 MHz in whole Hz. No scope inputs are required.";
		const plan: SweepPlan = {
			start: startHz.valueAsNumber,
			end: endHz.valueAsNumber,
			count: count.valueAsNumber,
			log: spacing.value.endsWith("log"),
			dwellMs: dwell.valueAsNumber,
			minimumCycles: measured
				? minimumCycles.valueAsNumber
				: defaultMinimumCycles,
			reference: measured ? Number(reference.value) : null,
			response: measured ? Number(response.value) : null,
		};
		try {
			if (custom) {
				const text = steps.value.trim();
				if (!/^\d+(?:(?:\s*,\s*|\s+)\d+)*$/.test(text))
					throw Error(
						"Separate whole Hz with commas or spaces. Do not group thousands.",
					);
				const values = text.split(/[\s,]+/).map(Number);
				plan.stepsHz = values;
				plan.start = values[0];
				plan.end = values[values.length - 1];
				plan.count = values.length;
			}
			if (plan.count < 2)
				throw new Error(`Use 2–${maxSweepPoints} whole points.`);
			if (square)
				plan.switching = {
					spec: thresholds.read(),
					duty: wave?.duty ?? 50,
					phase: wave?.phase ?? 0,
				};
			frequencies(plan);
			preview.textContent = `${plan.start} → ${plan.end} Hz · ${plan.count} points · ${compact((plan.count * plan.dwellMs) / 1000)} s total dwell, plus transfers${measured ? " and capture" : ""}`;
			draft = plan;
			validation.textContent = "";
		} catch (error) {
			draft = undefined;
			preview.textContent = "";
			validation.textContent =
				error instanceof Error ? error.message : String(error);
		}
		syncControls();
	}
	let shown = points;
	const responseView = responseControls(
		root,
		[gain, phase],
		(data, corrected) => {
			shown = data;
			const prefix = corrected ? "Corrected " : "";
			element("thead th:nth-child(3)").textContent = `${prefix}Gain (dB)`;
			element("thead th:nth-child(4)").textContent = `${prefix}Phase (°)`;
			for (const [i, p] of data.entries()) {
				const cells = rows.rows[i].cells;
				cells[2].textContent = finite(p.gainDb) ? compact(p.gainDb) : "—";
				cells[3].textContent = finite(p.phaseDeg) ? compact(p.phaseDeg) : "—";
				cells[6].textContent = p.issue ?? "—";
			}
		},
		repaint,
	);
	function repaint() {
		if (run?.switching) {
			if (points.length) switchingView.update();
			return;
		}
		if (!run || charts.hidden) return;
		const markers = responseView.markers();
		draw(gain, shown, run, "gainDb", markers, responseView.view);
		draw(phase, shown, run, "phaseDeg", markers, responseView.view);
	}
	const resize = new ResizeObserver(repaint);
	resize.observe(charts);
	function updateTrials(latest = false) {
		if (!run || !selected) return;
		const original = { point: selected.point, ...levels };
		const stats = run.switching ? undefined : trialSummary(original, repeats);
		versions = stats?.trials ?? [
			original,
			...repeats.filter((t) => t.point.hz === original.point.hz),
		];
		evidenceVersions.hidden = versions.length < 2;
		trialSelect.replaceChildren(
			...versions.map(
				(trial, i) =>
					new Option(
						`Trial ${i + 1}${i ? "" : " · original"}${trial.excluded ? " · excluded" : trial.point.issue ? " · flagged" : ""}`,
						String(i),
					),
			),
		);
		trialSelect.selectedIndex = latest ? versions.length - 1 : 0;
		trialStats.hidden = !stats;
		trialCount.textContent = stats
			? `${stats.count} of ${versions.length} included · ${versions.length - stats.count} excluded`
			: "";
		if (stats) {
			const values = [
				stats.gainMean,
				stats.gainSigma,
				stats.phaseMean,
				stats.phaseSigma,
			];
			trialValues.forEach((out, i) => {
				const v = values[i];
				out.value = finite(v) ? String(Number(v.toPrecision(6))) : "—";
			});
		}
		inspect();
	}
	const shownEvidence = () =>
		versions[trialSelect.selectedIndex]?.point.evidence;
	// The time axis is counted in sample intervals. Zoom changes the plot only.
	const evidenceAxis = axisZoom(traces, {
		active: () => !evidencePlot.hidden && !!shownEvidence(),
		area: () => evidenceArea(traces),
		changed: drawEvidence,
	});
	function drawEvidence() {
		const evidence = shownEvidence();
		if (evidence)
			drawSweepEvidence(traces, evidence, fitWindow.checked, evidenceAxis.view);
	}
	/** A different capture or sample window is on show: start from all of it. */
	function showEvidence() {
		const evidence = shownEvidence();
		if (!evidence) return;
		evidenceAxis.fit(evidenceSamples(evidence, fitWindow.checked) - 1);
		drawEvidence();
	}
	const evidenceResize = new ResizeObserver(drawEvidence);
	evidenceResize.observe(traces);
	fitWindow.onchange = showEvidence;

	function inspect() {
		const stimulus = versions[trialSelect.selectedIndex];
		if (!stimulus || !run) return;
		const { point, excluded } = stimulus;
		trialNote.textContent = run.switching
			? ""
			: excluded
				? `Excluded: ${excluded}`
				: "Included · Spread needs two matching captures. Opposing phases can cancel.";
		trialNote.toggleAttribute("data-excluded", !!excluded);
		evidencePanel.hidden = false;
		evidenceTitle.textContent = `Raw point evidence · ${point.hz.toLocaleString("en-US")} Hz`;
		const metrics = [
			`${stimulus.vpp} Vpp · ${stimulus.offset} V DC requested`,
			`${run.dwellMs} ms dwell · ${run.minimumCycles} cycles minimum`,
		];
		if (point.switching) {
			const r = point.switching;
			metrics.push(
				`${r.verdict} · ${r.pairs} pairs`,
				`Drive ${r.driveMid ?? "—"} V · output ${r.outputMid ?? "—"} V`,
				`Delay ${r.delayUs === undefined ? "—" : compact(r.delayUs)} µs · opposite ${r.oppositeDelayUs === undefined ? "—" : compact(r.oppositeDelayUs)} µs`,
			);
		}
		if (point.switching?.warning) metrics.push(point.switching.warning);
		if (finite(point.gainDb)) metrics.push(`${compact(point.gainDb)} dB`);
		if (finite(point.phaseDeg)) metrics.push(`${compact(point.phaseDeg)}°`);
		if (finite(point.referenceVpp))
			metrics.push(`Reference ${compact(point.referenceVpp)} Vpp`);
		if (finite(point.responseVpp))
			metrics.push(`Response ${compact(point.responseVpp)} Vpp`);
		const evidence = point.evidence;
		if (!evidence) metrics.push("No raw capture was saved for this point.");
		evidenceSummary.textContent = metrics.join(" · ");
		evidenceIssue.hidden =
			!point.issue || (!evidenceVersions.hidden && excluded === point.issue);
		evidenceIssue.textContent = point.issue ?? "";
		evidencePlot.hidden = !evidence;
		if (!evidence) return;
		const { firstSample, endSample, fittedSamples, triggered, timeUs } =
			evidence;
		const intervalNs = timing(timeUs).intervalNs;
		const cycles = ((fittedSamples - 1) * intervalNs * point.hz) / 1e9;
		const fit = fittedSamples
			? `${fittedSamples.toLocaleString("en-US")} samples fitted · ${compact(cycles)} nominal cycles`
			: "Not fitted";
		fitWindow.disabled = !fittedSamples;
		if (fitWindow.parentElement)
			fitWindow.parentElement.hidden = !!run.switching;
		const tail =
			fittedSamples && fittedSamples < endSample - firstSample
				? " Unfitted samples are shaded in the full capture."
				: "";
		evidenceWindow.textContent = `${(endSample - firstSample).toLocaleString("en-US")} usable samples · ${run.switching ? `${compact(cycles)} nominal cycles` : fit} · ${intervalNs} ns nominal spacing · ${triggered ? "Triggered" : "Auto, no trigger"}.${tail}`;
		for (const [label, input, role] of [
			[evidenceReference, evidence.reference, "Reference"],
			[evidenceResponse, evidence.response, "Response"],
		] as const) {
			label.style.setProperty(
				"--sweep-trace",
				`var(--channel-${input.channel}, ${channelColors[input.channel - 1]})`,
			);
			label.textContent = `${role} CH${input.channel} · ${compact(input.volts * input.probe)} V/div · ${input.ac ? "AC" : "DC"} · ${input.probe}× probe`;
		}
		showEvidence();
	}
	trialSelect.onchange = inspect;
	repeatButton.onclick = () => {
		if (repeatButton.disabled || !selected || !run) return;
		const { hz } = selected.point;
		start({ ...run, stepsHz: undefined, start: hz, end: hz, count: 1 }, true);
	};
	fields.oninput = (event) => {
		if (!switchRoot.contains(event.target as Node)) validate();
	};
	startButton.onclick = () => {
		if (!startButton.disabled && draft) start(draft);
	};
	element<HTMLButtonElement>("#sweep-export").onclick = () => {
		if (run?.switching) download(switchingCsv(points, run), "csv", "text/csv");
		else exportCsv(shown, points);
	};
	validate();

	function showTrialCount(label: HTMLElement, hz: number) {
		const count = repeats.reduce((n, t) => n + Number(t.point.hz === hz), 0);
		label.textContent = count ? ` +${count}` : "";
	}
	const panel = {
		readSetup(): ExperimentSweep {
			if (!draft)
				throw new Error(
					`Correct the sweep draft before saving: ${validation.textContent}`,
				);
			const { switching, ...plan } = draft;
			return {
				...plan,
				switching: switching !== undefined,
				thresholds: switching?.spec ?? thresholds.read(),
			};
		},
		restoreSetup(next: ExperimentSweep) {
			startHz.valueAsNumber = next.start;
			endHz.valueAsNumber = next.end;
			count.valueAsNumber = next.count;
			dwell.valueAsNumber = next.dwellMs;
			minimumCycles.valueAsNumber = next.minimumCycles;
			spacing.value = next.stepsHz
				? next.log
					? "list-log"
					: "list"
				: next.log
					? "log"
					: "linear";
			steps.value = next.stepsHz?.join(", ") ?? "";
			measurement.value = next.switching
				? "switching"
				: next.reference === null
					? "output"
					: "response";
			reference.value = String(next.reference ?? 1);
			response.value = String(next.response ?? 2);
			thresholds.restore(next.thresholds);
			validate();
		},
		update(available: boolean, next: Generator) {
			enabled = available;
			const changed = wave !== next;
			wave = next;
			if (changed && measurement.value === "switching") validate();
			else syncControls();
		},
		begin(
			{ vpp, offset }: { vpp: number; offset: number },
			plan: SweepPlan,
			repeat = false,
		) {
			running = true;
			if (repeat) repeatRun = { vpp, offset };
			else {
				run = plan;
				levels = { vpp, offset };
				offline = false;
				issues = 0;
				points.length = 0;
				responseView.reset();
				shown = points;
				switchingView.begin(plan, points);
				results.classList.toggle("switching-results", !!plan.switching);
				const headings = plan.switching
					? switchingHeadings
					: [
							"Point time (ms)",
							"Gain (dB)",
							"Phase (°)",
							"Reference (Vpp)",
							"Response (Vpp)",
							"Issue",
						];
				element("thead tr").replaceChildren(
					...["Frequency (Hz)", ...headings].map((title) => {
						const th = document.createElement("th");
						th.scope = "col";
						th.textContent = title;
						return th;
					}),
				);
				selected = undefined;
				repeats = [];
				repeatCounts.clear();
				versions = [];
				trialSelect.replaceChildren();
				rows.replaceChildren();
				results.hidden = true;
				charts.hidden = true;
				evidencePanel.hidden = true;
				inspectHint.hidden = plan.reference === null;
				chartNote.textContent = `${plan.log ? "Logarithmic" : "Linear"} frequency in Hz. Lines break at missing values and phase wraps.`;
			}
			progress.max = plan.count;
			progress.value = 0;
			progressRow.hidden = false;
			current.textContent = `0 / ${progress.max} points`;
			status.textContent = repeat
				? `Repeating ${plan.start} Hz…`
				: "Starting sweep…";
			delete status.dataset.error;
			syncControls();
		},
		append(point: SweepPoint) {
			if (repeatRun) {
				repeatRun.point = point;
				progress.value = 1;
				current.textContent = `1 / 1 point · ${point.hz} Hz`;
				return;
			}
			points.push(point);
			if (point.issue) ++issues;
			if (points.length === 1) status.textContent = "Sweep in progress.";
			progress.value = points.length;
			current.textContent = `${points.length} / ${progress.max} points · Last: ${point.hz} Hz`;
			const row = rows.insertRow();
			const frequencyCell = row.insertCell();
			const hz = String(point.hz);
			if (run && run.reference !== null) {
				const button = document.createElement("button");
				button.type = "button";
				button.textContent = hz;
				button.setAttribute("aria-label", `Inspect point at ${point.hz} Hz`);
				button.setAttribute("aria-pressed", "false");
				button.onclick = () => {
					selected?.button.setAttribute("aria-pressed", "false");
					button.setAttribute("aria-pressed", "true");
					selected = { point, button };
					if (run?.switching) switchingView.mark(row.sectionRowIndex);
					fitWindow.checked = true;
					updateTrials();
					syncControls();
					evidenceTitle.focus();
				};
				frequencyCell.append(button);
				const trials = document.createElement("small");
				frequencyCell.append(trials);
				repeatCounts.set(point.hz, trials);
				showTrialCount(trials, point.hz);
			} else frequencyCell.textContent = hz;
			const cells = run?.switching
				? switchingCells(point)
				: [...values(point), point.issue];
			for (const value of cells)
				row.insertCell().textContent =
					typeof value === "string"
						? value
						: finite(value)
							? compact(value)
							: "—";
			results.hidden = false;
			charts.hidden = !run || run.reference === null || !!run.switching;
			if (!opening) repaint();
		},
		finish(error?: string, replay = false) {
			running = false;
			progressRow.hidden = true;
			if (repeatRun) {
				const { point, vpp, offset } = repeatRun;
				repeatRun = undefined;
				if (error || !point) {
					status.textContent = error ?? "Repeat returned no point.";
					status.dataset.error = "";
				} else {
					if (run?.switching) {
						const previous = repeatCounts.get(repeats[0]?.point.hz);
						if (previous) previous.textContent = "";
						repeats = [];
					}
					repeats.push({ point, vpp, offset });
					const label = repeatCounts.get(point.hz);
					if (label) showTrialCount(label, point.hz);
					status.textContent = point.issue
						? `Repeat at ${point.hz} Hz flagged.`
						: `Repeat at ${point.hz} Hz complete.`;
					updateTrials(selected?.point.hz === point.hz);
				}
				syncControls();
				return;
			}
			offline = replay;
			if (run && !run.switching)
				responseView.show({ plan: run, points, ...levels });
			const summary = `${points.length} of ${progress.max} points${issues ? `, ${issues} with issues` : ""}.`;
			status.textContent = error
				? `${error} (${summary})`
				: `${replay ? "Offline sweep · Draft unchanged" : "Sweep complete"} · ${levels.vpp} Vpp · ${levels.offset} V DC · ${run?.reference ? `CH${run.response} / CH${run.reference}` : "Output only"} · ${summary}`;
			if (error) status.dataset.error = "";
			syncControls();
		},
	};
	return panel;
}
