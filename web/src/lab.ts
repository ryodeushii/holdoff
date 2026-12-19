import {
	type ChannelQuality,
	channelQuality,
	displayQualityLine,
	qualityLine,
	qualityWarnings,
} from "./capture-quality.ts";
import { labUnavailable, qualityAdvice, qualityMethod } from "./help-lab.ts";
import {
	captureContext,
	captureUtc,
	FrameStats,
	histogram,
	type LabReadings,
	type LabUnavailable,
	type Mask,
	type MaskResult,
	measureLab,
	measurementCsv,
	metrics,
	type TrendAxis,
	type TrendFrameIdentity,
	type TrendPoint,
	type TrendSummary,
	testMask,
	trendAxis,
	trendLabel,
	trendRows,
} from "./lab-data.ts";
import type { Frame } from "./record.ts";
import "./lab.css";
import { auditPanel } from "./audit-panel.ts";
import type { GateTraces } from "./gate-data.ts";
import { gatePanel } from "./gate-panel.ts";
import { switchingLab } from "./switching-lab.ts";
import { quantity } from "./units.ts";

const method = [
	"The gate includes A and excludes B. Times are relative to the record start. Only captured inputs are measured.",
	"Levels use approximate 5th and 95th percentiles. Crossings are linear between samples. Very narrow duty cycles, noise, and clipping can make estimates unreliable.",
	"Amplitude is the estimated high level minus the low level. Overshoot and undershoot are the largest excursions past a settled level as a percentage of amplitude. Settling requires three consecutive samples within 2% of the swing.",
	"Rise and fall need at least one sample interval; pulse widths need two. Slew divides the 10–90% swing by mean transition time. Frequency is 1 / mean period. Positive duty averages the high fraction of complete rising-to-rising cycles. Period jitter is population σ across periods in this gate. Cycle-to-cycle jitter is the largest absolute change between adjacent periods. A gap breaks adjacency.",
	"Delay is input minus reference at the rising 50% points. One isolated pair can give delay only. For periodic signals, matching uses the nearest edges on the shared timebase with similar, stable periods. Phase is negative for a lag and wrapped to ±180°. Delay is ambiguous beyond half a cycle; neither estimate corrects probe or channel skew.",
	"The forbidden mask includes its boundary. A pass requires coverage of the entire rectangle in the gate with finite samples. Mask tests use straight lines between samples and cannot establish what happened between those samples or between frames.",
	"Statistics use one estimate per displayed frame, not every acquired frame. Missing estimates are excluded from summaries and plots. Separate frames are not connected. Observed frame numbers count first sightings since the statistics started; they are not recording indices.",
	"Extremes identify the first observed frame at each limit. With at least four resolved estimates, outliers are values strictly beyond either quartile by more than 1.5 times the interquartile range. Quartiles are linearly interpolated. This is a screening rule, not a pass/fail limit; it does not apply to wrapped phase.",
	"P05, median and P95 interpolate between ranked frame estimates. They describe the observed distribution, not confidence bounds. σ is population standard deviation. Phase uses the direction of the mean unit vector and circular σ. Opposing directions can cancel; phase percentiles and IQR flags are not reported.",
];

const noCaptureHelp = "Open a capture or start the demo, then set the gate.";
const phaseSummaryHelp =
	"The resolved phase angles cancel out. No preferred angle or finite circular spread can be reported. Inspect the trend or gate a more consistent interval.";

function setLabHelp(target: HTMLElement, text: string) {
	if (target.dataset.labUnavailable === text) return;
	target.dataset.labUnavailable = text;
	if (text) target.setAttribute("aria-description", text);
	else target.removeAttribute("aria-description");
}

function putText(target: HTMLElement, text: string) {
	if (target.textContent !== text) target.textContent = text;
}

function displayReading(value: number, unit: string, resolution?: number) {
	return quantity(value, unit, { digits: unit === "%" ? 3 : 4, resolution });
}
const x0 = 90;
const x1 = 292;
const y0 = 12;
const y1 = 96;

function axes(
	x: [number, number],
	y: [number, number],
	xlabel: string,
	ylabel: string,
	formatX: (value: number) => string,
	formatY: (value: number) => string,
) {
	const center = (x0 + x1) / 2;
	const xticks =
		x[0] === x[1]
			? `<text x="${center}" y="113" text-anchor="middle">${formatX(x[0])}</text>`
			: `<text x="${x0}" y="113">${formatX(x[0])}</text><text x="${x1}" y="113" text-anchor="end">${formatX(x[1])}</text>`;
	const centerY = (y0 + y1) / 2;
	const yticks =
		y[0] === y[1]
			? [[y[0], centerY]]
			: [
					[y[0], y1],
					[(y[0] + y[1]) / 2, centerY],
					[y[1], y0],
				];
	return `<path class="lab-gridline" d="M${x0} ${centerY}H${x1}"/>
		<path class="lab-axis" d="M${x0} ${y0}V${y1}H${x1}"/>
		<text x="${center}" y="130" text-anchor="middle">${xlabel}</text>
		<text x="12" y="54" text-anchor="middle" transform="rotate(-90 12 54)">${ylabel}</text>
		${xticks}
		${yticks.map(([v, py]) => `<text x="${x0 - 6}" y="${py + 4}" text-anchor="end">${formatY(v)}</text>`).join("")}`;
}

function chart(host: HTMLElement, label: string, content: string) {
	host.innerHTML = `<svg viewBox="0 0 302 136" role="img" aria-label="${label}">${content}</svg>`;
}

function plotStats(
	trend: HTMLElement,
	distribution: HTMLElement,
	points: readonly TrendPoint[],
	summary: TrendSummary,
	format: (value: number) => string,
	axis: TrendAxis,
) {
	const { first, last, origin } = axis;
	const min = summary.min.value;
	const max = summary.max.value;
	const values: number[] = [];
	let dots = "";
	let marks = "";
	for (const point of points) {
		if (point.value === undefined) continue;
		values.push(point.value);
		const position =
			origin !== undefined && point.time !== undefined
				? (point.time - origin) / 1000
				: point.ordinal;
		const x =
			first === last
				? (x0 + x1) / 2
				: x0 + ((position - first) / (last - first)) * (x1 - x0);
		const y =
			min === max
				? (y0 + y1) / 2
				: y1 - ((point.value - min) / (max - min)) * (y1 - y0);
		dots += `<circle class="lab-mark" cx="${x}" cy="${y}" r="2.25"/>`;
		if (summary.outliers.has(point))
			marks += `<path class="lab-outlier-mark" d="M${x} ${y - 5}l5 5 -5 5 -5 -5Z"/>`;
		if (point === summary.min || point === summary.max)
			marks += `<rect class="lab-extreme-mark" x="${x - 6}" y="${y - 6}" width="12" height="12"/>`;
	}
	const timeAxis =
		origin !== undefined ? "Elapsed capture time" : "Observed frame";
	chart(
		trend,
		`${summary.count} resolved frames; ${points.length - summary.count} unresolved. Range ${format(min)} to ${format(max)}. Horizontal axis: ${timeAxis}.`,
		axes(
			[first, last],
			[min, max],
			timeAxis,
			"Estimate",
			origin === undefined ? String : (value) => quantity(value, "s"),
			format,
		) +
			dots +
			marks,
	);
	plotDistribution(distribution, values, format, "Frames");
}

function plotDistribution(
	distribution: HTMLElement,
	values: number[],
	format: (value: number) => string,
	population: "Frames" | "Cycles",
) {
	const bins = histogram(values);
	if (!bins) return;
	const peak = Math.max(...bins.counts);
	const width = bins.min === bins.max ? 16 : (x1 - x0) / bins.counts.length;
	const left = bins.min === bins.max ? (x0 + x1 - width) / 2 : x0;
	const bars = bins.counts
		.map((n, i) => {
			const height = (n / peak) * (y1 - y0);
			return `<rect class="lab-mark" x="${left + width * i + 1}" y="${y1 - height}" width="${width - 2}" height="${height}"/>`;
		})
		.join("");
	chart(
		distribution,
		`${population}: ${values.length} observations in ${bins.counts.length} bins; range ${format(bins.min)} to ${format(bins.max)}. Counts: ${bins.counts.join(", ")}.`,
		axes([bins.min, bins.max], [0, peak], "Value", population, format, String) +
			bars,
	);
}

function download(text: string, kind: "txt" | "csv", name = "measurements") {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(
		new Blob([text], {
			type:
				kind === "csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8",
		}),
	);
	a.download = `hantek-${name}.${kind}`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

type OpenTrendFrame = (frame: TrendFrameIdentity & { time: number }) => void;

function frameEvidence(
	points: FrameStats["points"],
	summary: TrendSummary | undefined,
	filter = "findings",
) {
	return points.flatMap((point) => {
		const evidence = trendLabel(point, summary);
		if (filter === "findings" && (!evidence || point.value === undefined))
			return [];
		if (filter === "missing" && point.value !== undefined) return [];
		if (filter === "outliers" && !summary?.outliers.has(point)) return [];
		return [{ point, evidence: evidence ?? "Resolved" }];
	});
}

function summaryValues(
	s: TrendSummary,
	phase: boolean,
): [string, number | undefined][] {
	const values: [string, number | undefined][] = [
		[phase ? "Circular mean" : "Mean", s.mean],
		[phase ? "Circular σ" : "Population σ", s.deviation],
	];
	if (s.percentiles)
		values.push(
			["P05", s.percentiles.p05],
			["Median", s.percentiles.median],
			["P95", s.percentiles.p95],
		);
	return values;
}

type View = {
	frame: Frame;
	start: number;
	end: number;
	channel: number;
	reference?: number;
	readings: LabReadings;
	missing: LabUnavailable;
	quality: ChannelQuality[];
};

export function lab(
	root: HTMLElement,
	select: (start: number, end: number) => void,
	openTrendFrame?: OpenTrendFrame,
) {
	root.classList.add("measurement-lab");
	root.innerHTML = `
		<div class="lab-toolbar">
			<label>Input <select data-lab="input" disabled></select></label>
			<label>Phase/delay reference <select data-lab="reference" disabled><option value="">None</option></select></label>
			<p data-lab="gate">No capture</p>
		</div>
		<dl class="lab-readings" aria-label="Current gate measurements">${metrics
			.map(
				([key, title]) =>
					`<div><dt><button type="button" data-trend="${key}" data-lab-unavailable="${noCaptureHelp}" aria-description="${noCaptureHelp}">${title}</button></dt><dd data-reading="${key}"><span>—</span><small>Unavailable</small></dd></div>`,
			)
			.join("")}</dl>
		<details data-lab="quality">
			<summary>Capture quality <span data-lab="quality-state">No capture</span></summary>
			<p class="lab-note" data-lab="quality-empty">${noCaptureHelp}</p>
			${["input", "reference"]
				.map(
					(
						role,
					) => `<div data-lab="quality-${role}" class="lab-quality-reading" hidden>
				<p data-lab="quality-${role}-line"></p>
				<p class="lab-note" data-lab="quality-${role}-advice"></p>
			</div>`,
				)
				.join("")}
			<details class="lab-quality-method">
				<summary>What these checks can tell you</summary>
				${qualityMethod.map((note) => `<p class="lab-note">${note}</p>`).join("")}
			</details>
		</details>
		<details data-lab="statistics">
			<summary>Frame statistics</summary>
			<div class="lab-toolbar">
				<label>Metric <select data-lab="metric">${metrics.map(([key, title]) => `<option value="${key}"${key === "period" ? " selected" : ""}>${title}</option>`).join("")}</select></label>
				<button type="button" data-lab="clear" disabled>Clear statistics</button>
			</div>
			<p class="lab-note" data-lab="current-reason" hidden></p>
			<p class="lab-note" data-lab="stats-note" data-lab-unavailable="" tabindex="0">No frames observed.</p>
			<dl class="lab-distribution" data-lab="summary"></dl>
			<div class="lab-plots">
				<figure>
					<figcaption>Trend</figcaption>
					<div data-lab="trend"></div>
					<p class="lab-note" data-lab="trend-key" hidden><span></span> Extreme <span class="lab-outlier-key" data-lab="outlier-key"></span> <span data-lab="outlier-text">IQR outlier</span></p>
					<p class="lab-note" data-lab="trend-origin" hidden></p>
				</figure>
				<figure><figcaption>Histogram</figcaption><div data-lab="histogram"></div></figure>
			</div>
			<div class="lab-evidence" data-lab="evidence" hidden>
				<label>Frame evidence <select data-lab="filter">
					<option value="findings">Extremes and outliers</option>
					<option value="outliers">IQR outliers</option>
					<option value="missing">Unresolved</option>
					<option value="all">All observed frames</option>
				</select></label>
				<div class="lab-evidence-scroll">
				<table aria-label="Frame evidence">
					<thead><tr><th scope="col">Finding</th><th scope="col">Estimate</th><th scope="col">Source frame</th></tr></thead>
					<tbody data-lab="evidence-rows"></tbody>
				</table>
				<p class="lab-note" data-lab="empty-evidence" hidden>No matching frames. Change the frame evidence filter to see other observations.</p>
				</div>
			</div>
		</details>
		<details data-lab="gates"></details>
		<details data-lab="switching"></details>
		<details data-lab="mask">
			<summary>Pass/fail mask <span data-lab="mask-state">Off</span></summary>
			<p class="lab-note">A trace must avoid this rectangle on the selected input. Time is relative to the record start.</p>
			<div class="lab-mask-bounds">
				<label>Start (µs)<input type="number" step="any" min="0" data-lab="mask-start"></label>
				<label>End (µs)<input type="number" step="any" min="0" data-lab="mask-end"></label>
				<label>Min (V)<input type="number" step="any" data-lab="mask-min"></label>
				<label>Max (V)<input type="number" step="any" data-lab="mask-max"></label>
			</div>
			<div class="lab-toolbar">
				<label><input type="checkbox" data-lab="mask-on"> Enable mask</label>
				<button type="button" data-lab="hit" hidden>Show first hit</button>
				<span class="lab-note" data-lab="mask-note"></span>
			</div>
		</details>
		<details data-lab="audit"><summary>Check history against limits · Automated tests</summary></details>
		<div class="lab-toolbar lab-export">
			<button type="button" data-lab="report" disabled>Export report</button>
			<button type="button" data-lab="csv" disabled>Export measurements CSV</button>
		</div>
		<details class="lab-method">
			<summary>How estimates are made</summary>
			${method.map((note) => `<p class="lab-note">${note}</p>`).join("")}
		</details>`;

	const node = <T extends HTMLElement = HTMLElement>(key: string) =>
		root.querySelector<T>(`[data-lab="${key}"]`) as T;
	const input = node<HTMLSelectElement>("input");
	const reference = node<HTMLSelectElement>("reference");
	const statistic = node<HTMLSelectElement>("metric");
	const stats = new FrameStats();
	const gates = gatePanel(
		node<HTMLDetailsElement>("gates"),
		select,
		(host, values, unit) =>
			plotDistribution(
				host,
				values,
				(value) => displayReading(value, unit, metricResolution(unit)),
				"Cycles",
			),
		(text) => download(text, "csv", "gates"),
	);
	const switching = switchingLab(node<HTMLDetailsElement>("switching"));
	const statisticPanel = node<HTMLDetailsElement>("statistics");
	const statsNote = node("stats-note");
	const currentReason = node("current-reason");
	const qualityPanel = node<HTMLDetailsElement>("quality");
	const qualityState = node("quality-state");
	const qualityEmpty = node("quality-empty");
	const qualityElements = ["input", "reference"].map((role) => ({
		row: node(`quality-${role}`),
		line: node(`quality-${role}-line`),
		advice: node(`quality-${role}-advice`),
	}));
	const distributionSummary = node("summary");
	const filter = node<HTMLSelectElement>("filter");
	const metricButtons =
		root.querySelectorAll<HTMLButtonElement>("[data-trend]");
	const trend = node("trend");
	const trendKey = node("trend-key");
	const outlierKey = node("outlier-key");
	const outlierText = node("outlier-text");
	const trendOrigin = node("trend-origin");
	const distribution = node("histogram");
	const evidencePanel = node("evidence");
	const evidenceRows = node<HTMLTableSectionElement>("evidence-rows");
	const gate = node("gate");
	const clear = node<HTMLButtonElement>("clear");
	const report = node<HTMLButtonElement>("report");
	const csv = node<HTMLButtonElement>("csv");
	const readings = metrics.map(([key, , unit], i) => {
		const value = nodeReading(key, "span");
		const count = nodeReading(key, "small");
		const button = metricButtons[i];
		return (r: LabReadings[typeof key], help: string) => {
			const number = r
				? displayReading(r.value, unit, metricResolution(unit))
				: "—";
			putText(value, number);
			putText(count, r ? `n=${r.count}` : "Unavailable");
			setLabHelp(button, help);
		};
	});
	function nodeReading(key: string, tag: string) {
		return root.querySelector(`[data-reading="${key}"] ${tag}`) as HTMLElement;
	}
	const maskPanel = node<HTMLDetailsElement>("mask");
	const maskStatus = node("mask-state");
	const maskNote = node("mask-note");
	const maskOn = node<HTMLInputElement>("mask-on");
	const bounds = ["mask-start", "mask-end", "mask-min", "mask-max"].map((key) =>
		node<HTMLInputElement>(key),
	);
	const hit = node<HTMLButtonElement>("hit");
	let view: View | undefined;
	let channels = "";
	let mask: Mask | undefined;
	let verdict: MaskResult | undefined;
	function metricResolution(unit: string) {
		if (unit === "µs") return view?.frame.us;
		if (unit === "V") return view?.quality[0]?.step;
	}
	const audit = auditPanel(
		node("audit"),
		(validateMask) => {
			if (!view) throw Error("Open a capture to set the gate.");
			if (validateMask && maskOn.checked && !mask)
				throw Error("Correct the rectangular mask or disable it.");
			return {
				channel: view.channel,
				reference: view.reference,
				startUs: view.start * view.frame.us,
				endUs: view.end * view.frame.us,
				mask,
			};
		},
		(text) => download(text, "csv"),
	);
	const displayedEvidence = new Map<
		FrameStats["points"][number],
		HTMLTableRowElement
	>();

	function options(ids: number[]) {
		const previous = input.value;
		input.replaceChildren(
			...ids.map((id) => new Option(`CH${id}`, String(id))),
		);
		if (ids.includes(Number(previous))) input.value = previous;
		input.disabled = !ids.length;
		refOptions(ids);
	}

	function refOptions(ids: number[]) {
		const previous = reference.value;
		const choices = ids.filter((id) => id !== Number(input.value));
		reference.replaceChildren(
			new Option("None", ""),
			...choices.map((id) => new Option(`CH${id}`, String(id))),
		);
		if (choices.includes(Number(previous))) reference.value = previous;
		reference.disabled = !choices.length;
	}

	function renderQuality() {
		const rows = view?.quality;
		qualityEmpty.hidden = Boolean(rows?.length);
		let warned = false;
		const summary = [];
		for (const [i, { row, line, advice }] of qualityElements.entries()) {
			const quality = rows?.[i];
			row.hidden = !quality;
			if (!quality) continue;
			const warnings = qualityWarnings(quality);
			if (!quality.valid) warnings.push("No valid samples");
			else if (quality.missing) warnings.push("Sample gaps");
			warned ||= warnings.length > 0;
			let status = "No warnings";
			if (warnings.length) status = warnings.join(", ");
			else if (quality.rails === undefined) status = "No ADC codes";
			else if (!quality.noise) status = "Noise not checked";
			summary.push(`CH${quality.channel}: ${status}`);
			if (qualityPanel.open) {
				putText(line, displayQualityLine(quality));
				putText(advice, qualityAdvice(quality));
			}
		}
		putText(qualityState, summary.join(" · ") || "No capture");
		qualityState.dataset.warning = String(warned);
	}

	function renderCurrentReason() {
		const [metric, title] = metrics[statistic.selectedIndex];
		const reason = view?.missing[metric];
		const note = reason
			? `${title} unavailable in this gate. ${labUnavailable[reason]}`
			: view
				? ""
				: noCaptureHelp;
		currentReason.hidden = !note;
		putText(currentReason, note);
	}

	function renderStats() {
		clear.disabled = !stats.points.length;
		for (const button of metricButtons) {
			const selected =
				statisticPanel.open && statistic.value === button.dataset.trend;
			if (selected !== button.hasAttribute("aria-current")) {
				if (selected) button.setAttribute("aria-current", "true");
				else button.removeAttribute("aria-current");
			}
		}
		if (!statisticPanel.open) return;
		renderCurrentReason();
		const [metric, , unit] = metrics[statistic.selectedIndex];
		const resolution = metricResolution(unit);
		const format = (value: number) => displayReading(value, unit, resolution);
		const s = stats.summary();
		const seen = stats.points.length;
		const samples = `${s?.count ?? 0}/${seen} resolved · rolling ${stats.capacity} displayed frames`;
		let note = seen ? samples : "No frames observed.";
		if (s && metric === "phase")
			note +=
				s.mean === undefined
					? " · No preferred phase direction."
					: " · Wrapped phase; no IQR screening.";
		else if (s)
			note += ` · ${s.count < 4 ? "Outlier screening needs four estimates" : `${s.outliers.size} IQR outliers`}`;
		if (statsNote.textContent !== note) statsNote.textContent = note;

		let help =
			"Statistics use one estimate per displayed frame. Unresolved estimates do not enter the summaries.";
		if (!seen)
			help =
				"Display a new frame or change the gate to start collecting estimates.";
		else if (!s) {
			const reason = stats.points[0]?.missing?.[metric];
			help =
				reason && stats.points.every((p) => p.missing?.[metric] === reason)
					? `No displayed frame resolved this metric. ${labUnavailable[reason]}`
					: "No displayed frame resolved this metric. Choose Unresolved in Frame evidence to inspect each frame.";
		} else if (metric === "phase" && s.mean === undefined)
			help = phaseSummaryHelp;
		else if (s.count < seen)
			help +=
				" Choose Unresolved in Frame evidence to see why a frame was excluded.";
		setLabHelp(statsNote, help);
		const values = s ? summaryValues(s, metric === "phase") : [];
		if (distributionSummary.childElementCount !== values.length) {
			distributionSummary.replaceChildren(
				...values.map(([key]) => {
					const field = document.createElement("div");
					const label = document.createElement("dt");
					label.textContent = key;
					field.append(label, document.createElement("dd"));
					return field;
				}),
			);
		}
		for (const [i, [, value]] of values.entries()) {
			const cell = distributionSummary.children[i].lastElementChild;
			if (cell) cell.textContent = value === undefined ? "—" : format(value);
		}
		const axis = trendAxis(stats.points);
		if (s) plotStats(trend, distribution, stats.points, s, format, axis);
		else {
			if (trend.textContent !== help) trend.textContent = help;
			const empty = "No resolved estimates yet.";
			if (distribution.textContent !== empty) distribution.textContent = empty;
		}
		trendKey.hidden = !s;
		outlierKey.hidden = outlierText.hidden = !s?.outliers.size;
		trendOrigin.hidden = !s || axis.origin === undefined;
		trendOrigin.textContent =
			axis.origin === undefined
				? ""
				: `0 s = ${new Date(axis.origin).toISOString()}`;
		evidencePanel.hidden = !seen;
		const findings = frameEvidence(stats.points, s, filter.value);
		node("empty-evidence").hidden = !!findings.length;
		const retained = new Set(findings.map(({ point }) => point));
		for (const [point, row] of displayedEvidence) {
			if (retained.has(point)) continue;
			row.remove();
			displayedEvidence.delete(point);
		}
		let next = evidenceRows.firstElementChild;
		for (const { point, evidence } of findings) {
			const existing = displayedEvidence.get(point);
			if (existing) {
				if (existing.cells[0].textContent !== evidence)
					existing.cells[0].textContent = evidence;
				next = existing.nextElementSibling;
				continue;
			}
			const row = document.createElement("tr");
			evidenceRows.insertBefore(row, next);
			displayedEvidence.set(point, row);
			row.insertCell().textContent = evidence;
			const estimate = row.insertCell();
			const reason = point.missing?.[metric];
			if (point.value === undefined) {
				estimate.textContent = "—";
				if (reason) {
					estimate.tabIndex = 0;
					setLabHelp(estimate, labUnavailable[reason]);
				}
			} else estimate.textContent = `${format(point.value)} · n=${point.count}`;
			const source = row.insertCell();
			const { ordinal, name, time } = point;
			const label = `${name || "Unnamed record"} · observed #${ordinal}`;
			if (time !== undefined && openTrendFrame) {
				const button = document.createElement("button");
				button.type = "button";
				button.textContent = label;
				button.setAttribute("aria-label", `Open ${label}`);
				button.onclick = () => openTrendFrame({ ordinal, name, time });
				source.append(button);
			} else source.append(label);
			const utc = captureUtc(point);
			if (utc) {
				const stamp = document.createElement("time");
				stamp.dateTime = stamp.textContent = utc;
				source.append(stamp);
			}
		}
	}

	function renderMask() {
		mask = verdict = undefined;
		let state = "Off";
		let note = "";
		if (maskOn.checked) {
			const [startUs, endUs, minV, maxV] = bounds.map((el) => el.valueAsNumber);
			if (
				!bounds.every(
					(el) => el.validity.valid && Number.isFinite(el.valueAsNumber),
				) ||
				startUs >= endUs ||
				minV >= maxV
			) {
				state = "Not ready";
				note =
					"Enter all bounds. Start must precede end, and min must be below max.";
			} else {
				mask = { startUs, endUs, minV, maxV };
				if (view) {
					verdict = testMask(
						view.frame,
						view.start,
						view.end,
						view.channel,
						mask,
					);
					switch (verdict.state) {
						case "pass":
							state = "Pass";
							note = "No contact with the rectangle.";
							break;
						case "fail":
							state = "Fail";
							note = `First contact near ${quantity(verdict.hit * view.frame.us, "µs", { resolution: view.frame.us })}.`;
							break;
						case "incomplete":
							state = "Incomplete";
							note = "The gate or valid samples do not cover the whole mask.";
							break;
					}
				} else {
					state = "No capture";
				}
			}
		}
		if (maskStatus.textContent !== state) maskStatus.textContent = state;
		if (maskNote.textContent !== note) maskNote.textContent = note;
		maskStatus.dataset.state = verdict?.state ?? "";
		hit.hidden = verdict?.state !== "fail";
	}

	let traces: GateTraces | undefined;
	function update(
		frame: Frame,
		start: number,
		end: number,
		force = false,
		next = traces,
	) {
		const changed = next !== traces;
		traces = next;
		if (
			!force &&
			view?.frame === frame &&
			view.start === start &&
			view.end === end
		) {
			if (changed) gates.update(view, traces);
			return;
		}
		const ids = frame.channels.join(",");
		if (ids !== channels) {
			channels = ids;
			options(frame.channels);
		}
		const channel = Number(input.value);
		const ref = Number(reference.value) || undefined;
		if (view?.frame !== frame) audit.frameChanged();
		else if (
			view.channel !== channel ||
			view.reference !== ref ||
			view.start !== start ||
			view.end !== end
		)
			audit.reset();
		const missing: LabUnavailable = {};
		const current = measureLab(frame, start, end, channel, ref, missing);
		const quality = [channelQuality(frame, channel, start, end)];
		if (ref) quality.push(channelQuality(frame, ref, start, end));
		view = {
			frame,
			start,
			end,
			channel,
			reference: ref,
			readings: current,
			missing,
			quality,
		};
		renderQuality();
		gates.update(view, traces);
		if (!force) switching.update(frame, start, end);
		const { setup, time } = captureContext(frame);
		const scope = JSON.stringify([
			setup,
			ids,
			frame.ranges,
			frame.us,
			frame.values[0]?.length,
			Boolean(frame.raw),
			frame.acquisition &&
				quality.map(({ step, calibration }) => [step, calibration]),
			start,
			end,
			channel,
			ref,
		]);
		const observed = stats.add(frame, scope, current, time, missing);
		const gateTime = (sample: number) =>
			quantity(sample * frame.us, "µs", { resolution: frame.us });
		const gateText = `Gate ${gateTime(start)} to ${gateTime(end)} · ${end - start} samples · ${quantity(frame.us, "µs/sample")}`;
		if (gate.textContent !== gateText) gate.textContent = gateText;
		for (const [i, [key]] of metrics.entries()) {
			const reason = missing[key];
			readings[i](current[key], reason ? labUnavailable[reason] : "");
		}
		report.disabled = csv.disabled = false;
		if (observed) renderStats();
		else if (statisticPanel.open) renderCurrentReason();
		if (maskOn.checked) renderMask();
	}

	function refresh() {
		if (view) update(view.frame, view.start, view.end, true);
	}

	input.onchange = () => {
		if (view) refOptions(view.frame.channels);
		refresh();
	};
	reference.onchange = refresh;
	filter.onchange = renderStats;
	function chooseMetric() {
		filter.value = "findings";
		stats.select(metrics[statistic.selectedIndex][0]);
		displayedEvidence.clear();
		evidenceRows.replaceChildren();
		renderStats();
	}
	statistic.onchange = chooseMetric;
	for (const button of metricButtons)
		button.onclick = () => {
			const key = button.dataset.trend;
			if (key && statistic.value !== key) {
				statistic.value = key;
				chooseMetric();
			}
			statisticPanel.open = true;
			statistic.focus({ preventScroll: true });
			statisticPanel.scrollIntoView({ block: "start" });
		};
	maskPanel.oninput = () => {
		audit.reset();
		renderMask();
	};
	qualityPanel.ontoggle = renderQuality;
	statisticPanel.ontoggle = renderStats;
	clear.onclick = () => {
		stats.clear();
		renderStats();
	};
	hit.onclick = () => {
		if (view && verdict?.state === "fail")
			select(
				Math.max(view.start, verdict.hit - 4),
				Math.min(view.end, verdict.hit + 5),
			);
	};

	function exportLab(kind: "txt" | "csv") {
		if (!view) return;
		const {
			frame,
			start,
			end,
			channel,
			reference,
			readings: current,
			missing,
			quality,
		} = view;
		const [metric, title, unit] = metrics[statistic.selectedIndex];
		const rows: (string | number | undefined)[][] = [];
		const metadata = [
			["Record", frame.name],
			["Acquisition", frame.setup],
			["Input", `CH${channel}`],
			["Reference", reference ? `CH${reference}` : "None"],
			["A (µs)", start * frame.us],
			["B exclusive (µs)", end * frame.us],
			["Sample interval (µs)", frame.us],
			["Samples in gate", end - start],
			["Mask", maskStatus.textContent ?? "Off"],
		] as [string, string | number | undefined][];
		if (mask)
			metadata.push(
				["Mask start (µs)", mask.startUs],
				["Mask end (µs)", mask.endUs],
				["Mask min (V)", mask.minV],
				["Mask max (V)", mask.maxV],
			);
		if (verdict?.state === "fail")
			metadata.push(["First contact near (µs)", verdict.hit * frame.us]);
		for (const [key, value] of metadata) rows.push(["context", key, value]);
		const qualityLines = quality.map(qualityLine);
		for (const line of qualityLines)
			rows.push(["quality", "Gate quality", line]);
		for (const [key, label, units] of metrics) {
			const reading = current[key];
			const row = ["estimate", label, reading?.value, units, reading?.count];
			const reason = missing[key];
			if (reason) row[8] = labUnavailable[reason];
			rows.push(row);
		}
		const s = stats.summary();
		const summaries = s ? summaryValues(s, metric === "phase") : [];
		if (kind === "csv") {
			for (const [key, value] of summaries)
				rows.push(["summary", `${title}: ${key}`, value, unit]);
			rows.push(...trendRows(stats.points, metric, unit, s));
			download(measurementCsv(rows), kind);
			return;
		}
		const summary = !s
			? `${stats.points.length} observed; no resolved frame estimates.`
			: `${s.count}/${stats.points.length} resolved${metric === "phase" ? "; wrapped phase" : s.count < 4 ? "; insufficient estimates for IQR screening" : `; ${s.outliers.size} IQR outliers`}.`;
		download(
			[
				"Hantek measurement report",
				"",
				...metadata.map(([key, value]) => `${key}: ${value ?? "Unavailable"}`),
				"",
				"Capture quality",
				...qualityLines,
				"",
				"Current gate",
				...metrics.map(([key, label, units]) => {
					const reading = current[key];
					const reason = missing[key];
					const value = reading
						? `${reading.value} ${units} (n=${reading.count})`
						: reason
							? `Unavailable. ${labUnavailable[reason]}`
							: "Unavailable";
					return `${label}: ${value}`;
				}),
				"",
				`Frame statistics — ${title}`,
				summary,
				...summaries.map(
					([key, value]) =>
						`${key}: ${value === undefined ? "Unavailable" : `${value} ${unit}`}`,
				),
				...frameEvidence(stats.points, s).map(({ point, evidence }) => {
					const utc = captureUtc(point);
					return `${evidence}: ${point.value} ${unit} (n=${point.count}) · ${point.name || "Unnamed record"} · observed #${point.ordinal}${utc ? ` · ${utc}` : ""}`;
				}),
				"",
				"Methods and limitations",
				...method,
				...qualityMethod,
			].join("\n"),
			kind,
		);
	}

	report.onclick = () => exportLab("txt");
	csv.onclick = () => exportLab("csv");

	return {
		bindAudit: audit.bind,
		gates,
		testDraft: ({ limitsOnly = false } = {}) => ({
			spec: audit.draft({ validateMask: !limitsOnly }),
			settings: view?.frame.acquisition?.settings,
		}),
		update(frame: Frame, start: number, end: number, next: GateTraces) {
			update(frame, start, end, false, next);
		},
		reset() {
			traces = undefined;
			audit.frameChanged();
			switching.reset();
			view = undefined;
			stats.clear();
			options([]);
			channels = "";
			gate.textContent = "No capture";
			renderQuality();
			for (const setReading of readings) setReading(undefined, noCaptureHelp);
			report.disabled = csv.disabled = true;
			renderStats();
			renderMask();
		},
	};
}
