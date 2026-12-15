import "./sweep-panel.css";
import { frequencies, type SweepPlan, type SweepPoint } from "./sweep.ts";
import { loadSweep, saveSweep } from "./sweep-file.ts";

const channels = `<option value="1">CH1</option><option value="2">CH2</option><option value="3">CH3</option><option value="4">CH4</option>`;
const template = `<details class="sweep-panel">
	<summary>Stepped frequency sweep</summary>
	<fieldset class="sweep-settings">
		<legend>Sweep settings</legend>
		<div class="sweep-fields">
			<label>Start (Hz)<input id="sweep-start-hz" type="number" step="1" value="1000" required></label>
			<label>End (Hz)<input id="sweep-end-hz" type="number" step="1" value="10000" required></label>
			<label>Points<input id="sweep-count" type="number" min="2" max="128" step="1" value="21" required></label>
			<label>Spacing<select id="sweep-spacing"><option value="linear">Linear</option><option value="log">Logarithmic</option></select></label>
			<label>Dwell per point (ms)<input id="sweep-dwell" type="number" min="10" max="10000" step="any" value="100" required></label>
			<label>Measurement<select id="sweep-measurement"><option value="output">Output only</option><option value="response">Gain and phase</option></select></label>
		</div>
		<div class="sweep-fields" id="sweep-channels" hidden>
			<label>Reference input<select id="sweep-reference">${channels}</select></label>
			<label>Response input<select id="sweep-response">${channels}</select></label>
		</div>
	</fieldset>
	<p id="sweep-limits"></p>
	<p>Dwell excludes configuration and capture time. For a descending sweep, set Start above End.</p>
	<p id="sweep-warning"><strong>Starting a sweep turns on output.</strong> It uses the sine draft’s Vpp and DC offset shown above. Actual peaks can exceed the draft. Check the connected device’s limits. Use <strong>Stop output</strong> in the app header to stop the sweep.</p>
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
		<div class="sweep-chart"><strong>Gain (dB)</strong><canvas id="sweep-gain" role="img" aria-label="Gain in decibels versus frequency in Hz. Values are in the results table."></canvas></div>
		<div class="sweep-chart"><strong>Phase (°)</strong><canvas id="sweep-phase" role="img" aria-label="Phase in degrees versus frequency in Hz. Values are in the results table."></canvas></div>
	</figure>
	<div class="sweep-results" hidden>
		<div class="sweep-actions"><strong>Point results</strong><button type="button" id="sweep-save">Save sweep</button><button type="button" id="sweep-export">Export CSV</button></div>
		<div class="sweep-table" role="region" aria-label="Sweep point results" tabindex="0">
			<table aria-label="Sweep point results in sweep order">
				<thead><tr><th scope="col">Frequency (Hz)</th><th scope="col">Point time (ms)</th><th scope="col">Gain (dB)</th><th scope="col">Phase (°)</th><th scope="col">Reference (Vpp)</th><th scope="col">Response (Vpp)</th><th scope="col">Issue</th></tr></thead>
				<tbody></tbody>
			</table>
		</div>
	</div>
</details>`;

type Metric = "gainDb" | "phaseDeg";
const finite = (value: number | undefined): value is number =>
	value !== undefined && Number.isFinite(value);
const compact = (value: number) => Number(value.toPrecision(4)).toString();
const frequencyTick = (hz: number) => {
	if (hz >= 1e6) return `${compact(hz / 1e6)}M`;
	if (hz >= 1000) return `${compact(hz / 1000)}k`;
	return compact(hz);
};

function draw(
	canvas: HTMLCanvasElement,
	points: SweepPoint[],
	plan: SweepPlan,
	metric: Metric,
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
	const left = 44;
	const right = width - 10;
	const top = 9;
	const bottom = height - 23;
	const plotWidth = right - left;
	const plotHeight = bottom - top;
	const firstHz = Math.min(plan.start, plan.end);
	const lastHz = Math.max(plan.start, plan.end);
	const low = plan.log ? Math.log10(firstHz) : firstHz;
	const high = plan.log ? Math.log10(lastHz) : lastHz;
	const x = (hz: number) =>
		left +
		(((plan.log ? Math.log10(hz) : hz) - low) / (high - low)) * plotWidth;
	let min = Infinity;
	let max = -Infinity;
	for (const point of points) {
		const value = point[metric];
		if (!finite(value)) continue;
		min = Math.min(min, value);
		max = Math.max(max, value);
	}
	const hasValues = min <= max;
	if (phase) {
		min = -180;
		max = 180;
	} else if (hasValues) {
		min = Math.floor(min);
		max = Math.ceil(max);
		if (min === max) {
			min -= 1;
			max += 1;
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
	if (hasValues || phase) {
		for (let i = 0; i <= 2; ++i) {
			const value = min + ((max - min) * i) / 2;
			const row = y(value);
			ctx.moveTo(left, row);
			ctx.lineTo(right, row);
			ctx.fillText(compact(value), left - 6, row);
		}
	}
	ctx.textBaseline = "top";
	const span = lastHz - firstHz;
	const exactTicks = span / lastHz < 0.01;
	const divisions = Math.min(span, width >= 480 ? 4 : width >= 220 ? 2 : 1);
	for (let i = 0; i <= divisions; ++i) {
		const scaled = low + ((high - low) * i) / divisions;
		const hz = plan.log ? 10 ** scaled : scaled;
		const tick = x(exactTicks ? Math.round(hz) : hz);
		ctx.moveTo(tick, top);
		ctx.lineTo(tick, bottom);
		ctx.textAlign = i === 0 ? "left" : i === divisions ? "right" : "center";
		const label = exactTicks ? String(Math.round(hz)) : frequencyTick(hz);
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
}

const values = (point: SweepPoint) => [
	point.hz,
	point.elapsedMs,
	point.gainDb,
	point.phaseDeg,
	point.referenceVpp,
	point.responseVpp,
];

function exportCsv(points: SweepPoint[]) {
	const lines = [
		"frequency_hz,point_elapsed_ms,gain_db,phase_deg,reference_vpp,response_vpp,issue",
	];
	for (const point of points) {
		const cells = values(point).map((value) =>
			finite(value) ? String(value) : "",
		);
		cells.push(point.issue ? `"${point.issue.replaceAll('"', '""')}"` : "");
		lines.push(cells.join(","));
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
	start: (plan: SweepPlan) => void,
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
	const spacing = element<HTMLSelectElement>("#sweep-spacing");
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
	const points: SweepPoint[] = [];
	let enabled = false;
	let running = false;
	let draft: SweepPlan | undefined;
	let run: SweepPlan | undefined;
	let issues = 0;
	let levels = { vpp: 0, offset: 0 };
	const open = element<HTMLButtonElement>("#sweep-open");
	const file = element<HTMLInputElement>("#sweep-file");
	open.onclick = () => file.click();
	file.onchange = async () => {
		const input = file.files?.[0];
		file.value = "";
		if (!input || running) return;
		open.disabled = startButton.disabled = true;
		try {
			if (input.size > 256 * 1024)
				throw new Error("Sweep file exceeds 256 KiB.");
			const record = loadSweep(await input.text());
			if (running) return;
			panel.begin(record, record.plan);
			for (const point of record.points) panel.append(point);
			panel.finish(undefined, true);
		} catch (error) {
			status.textContent =
				error instanceof Error ? error.message : String(error);
			status.dataset.error = "";
		} finally {
			syncControls();
		}
	};
	element<HTMLButtonElement>("#sweep-save").onclick = () => {
		if (run)
			download(
				saveSweep({ plan: run, points, ...levels }),
				"json",
				"application/json",
			);
	};

	function syncControls() {
		fields.disabled = running;
		open.disabled = running;
		startButton.disabled = running || !enabled || !draft;
		availability.hidden = enabled || running;
	}
	function validate() {
		const measured = measurement.value === "response";
		channelFields.hidden = !measured;
		limits.textContent = measured
			? "32 Hz–12 MHz in whole Hz. Connect the drive signal to Reference and the return to Response. Capture uses the selected inputs’ ranges from Inputs & trigger."
			: "1 Hz–25 MHz in whole Hz. No scope inputs are required.";
		const plan: SweepPlan = {
			start: startHz.valueAsNumber,
			end: endHz.valueAsNumber,
			count: count.valueAsNumber,
			log: spacing.value === "log",
			dwellMs: dwell.valueAsNumber,
			reference: measured ? Number(reference.value) : null,
			response: measured ? Number(response.value) : null,
		};
		try {
			frequencies(plan);
			draft = plan;
			validation.textContent = "";
		} catch (error) {
			draft = undefined;
			validation.textContent =
				error instanceof Error ? error.message : String(error);
		}
		syncControls();
	}
	function repaint() {
		if (!run || charts.hidden) return;
		draw(gain, points, run, "gainDb");
		draw(phase, points, run, "phaseDeg");
	}
	const resize = new ResizeObserver(repaint);
	resize.observe(charts);
	fields.oninput = validate;
	startButton.onclick = () => {
		if (enabled && !running && draft) start(draft);
	};
	element<HTMLButtonElement>("#sweep-export").onclick = () => exportCsv(points);
	validate();

	const panel = {
		update(available: boolean) {
			enabled = available;
			syncControls();
		},
		begin(wave: { vpp: number; offset: number }, plan = draft) {
			run = plan;
			levels = { vpp: wave.vpp, offset: wave.offset };
			running = true;
			issues = 0;
			points.length = 0;
			rows.replaceChildren();
			results.hidden = true;
			charts.hidden = true;
			chartNote.textContent = `${run?.log ? "Logarithmic" : "Linear"} frequency in Hz. Lines break at missing values and phase wraps.`;
			progress.max = run?.count ?? 1;
			progress.value = 0;
			progressRow.hidden = false;
			current.textContent = `0 / ${progress.max} points`;
			status.textContent = "Starting sweep…";
			delete status.dataset.error;
			syncControls();
		},
		append(point: SweepPoint) {
			points.push(point);
			if (point.issue) ++issues;
			if (points.length === 1) status.textContent = "Sweep in progress.";
			progress.value = points.length;
			current.textContent = `${points.length} / ${progress.max} points · Last: ${point.hz} Hz`;
			const row = rows.insertRow();
			let exact = true;
			for (const value of values(point)) {
				let display = "—";
				if (finite(value)) display = exact ? String(value) : compact(value);
				row.insertCell().textContent = display;
				exact = false;
			}
			row.insertCell().textContent = point.issue ?? "—";
			results.hidden = false;
			charts.hidden = !run || run.reference === null;
			repaint();
		},
		finish(error?: string, replay = false) {
			running = false;
			progressRow.hidden = true;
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
