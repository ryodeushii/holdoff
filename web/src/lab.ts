import {
	captureContext,
	FrameStats,
	histogram,
	type LabReadings,
	type Mask,
	type MaskResult,
	measureLab,
	metrics,
	testMask,
} from "./lab-data.ts";
import type { Frame } from "./record.ts";
import "./lab.css";

const method = [
	"The gate includes A and excludes B. Times are relative to the record start. Only captured inputs are measured.",
	"Levels use approximate 5th and 95th percentiles. Crossings are linear between samples. Very narrow duty cycles, noise, and clipping can make estimates unreliable.",
	"Means use complete events within contiguous data. Rise and fall need at least one sample interval; pulse widths need two. Period uses complete rising-to-rising cycles. Slew divides the 10–90% swing by mean transition time. Overshoot is the largest peak above a settled upper level, as a percentage of the swing. A high pulse needs three consecutive samples within 2% of the upper level (relative to swing).",
	"Delay is input minus reference at the rising 50% points. One isolated pair can give delay only. For periodic signals, matching uses the nearest edges on the shared timebase with similar, stable periods. Phase is negative for a lag and wrapped to ±180°. Delay is ambiguous beyond half a cycle; neither estimate corrects probe or channel skew.",
	"The forbidden mask includes its boundary. A pass requires coverage of the entire rectangle in the gate with finite samples. Mask tests use straight lines between samples and cannot establish what happened between those samples or between frames.",
	"Statistics use one estimate per displayed frame, not every acquired frame. Missing estimates are excluded from summaries and the histogram. Trend points are not connected across frames.",
];

const fmt = (n: number) => String(Number(n.toPrecision(4)));
const x0 = 76;
const x1 = 292;
const y0 = 12;
const y1 = 96;

function axes(
	x: [number, number],
	y: [number, number],
	xlabel: string,
	ylabel: string,
) {
	const center = (x0 + x1) / 2;
	const xticks =
		x[0] === x[1]
			? `<text x="${center}" y="113" text-anchor="middle">${fmt(x[0])}</text>`
			: `<text x="${x0}" y="113">${fmt(x[0])}</text><text x="${x1}" y="113" text-anchor="end">${fmt(x[1])}</text>`;
	const yticks =
		y[0] === y[1]
			? [[y[0], (y0 + y1) / 2]]
			: [
					[y[0], y1],
					[y[1], y0],
				];
	return `<path class="lab-axis" d="M${x0} ${y0}V${y1}H${x1}"/>
		<text x="${center}" y="130" text-anchor="middle">${xlabel}</text>
		<text x="12" y="54" text-anchor="middle" transform="rotate(-90 12 54)">${ylabel}</text>
		${xticks}
		${yticks.map(([v, py]) => `<text x="${x0 - 6}" y="${py + 4}" text-anchor="end">${fmt(v)}</text>`).join("")}`;
}

function chart(host: HTMLElement, label: string, content: string) {
	host.innerHTML = `<svg viewBox="0 0 302 136" role="img" aria-label="${label}">${content}</svg>`;
}

function plotStats(
	trend: HTMLElement,
	distribution: HTMLElement,
	stats: FrameStats,
	unit: string,
) {
	const known = stats.points.flatMap((p) =>
		p.value === undefined ? [] : [{ ...p, value: p.value }],
	);
	const bins = histogram(known.map((p) => p.value));
	if (!bins) {
		trend.textContent = distribution.textContent = "No resolved estimates yet.";
		return;
	}
	const timed = stats.points.every((p) => p.time !== undefined);
	const domain = stats.points.map((p) => (timed ? (p.time ?? 0) : p.ordinal));
	const first = Math.min(...domain);
	const last = Math.max(...domain);
	const horizontal = (v: number) =>
		first === last
			? (x0 + x1) / 2
			: x0 + ((v - first) / (last - first)) * (x1 - x0);
	const vertical = (v: number) =>
		bins.min === bins.max
			? (y0 + y1) / 2
			: y1 - ((v - bins.min) / (bins.max - bins.min)) * (y1 - y0);
	const timeAxis = timed ? "Capture time since first (s)" : "Observed frame";
	chart(
		trend,
		`${known.length} observations; range ${fmt(bins.min)} to ${fmt(bins.max)} ${unit}. Horizontal axis: ${timeAxis}.`,
		axes(
			timed ? [0, (last - first) / 1000] : [first, last],
			[bins.min, bins.max],
			timeAxis,
			unit,
		) +
			known
				.map(
					(p) =>
						`<circle class="lab-mark" cx="${horizontal(timed ? (p.time ?? 0) : p.ordinal)}" cy="${vertical(p.value)}" r="2.5"/>`,
				)
				.join(""),
	);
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
		`${known.length} observations in ${bins.counts.length} bins; range ${fmt(bins.min)} to ${fmt(bins.max)} ${unit}. Counts: ${bins.counts.join(", ")}.`,
		axes([bins.min, bins.max], [0, peak], `Value (${unit})`, "Frames") + bars,
	);
}

function download(text: string, kind: "txt" | "csv") {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(
		new Blob([text], {
			type:
				kind === "csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8",
		}),
	);
	a.download = `hantek-measurements.${kind}`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function csvField(value: string | number | undefined) {
	if (typeof value !== "string") return value ?? "";
	const safe = /^\s*[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
	return `"${safe.replaceAll('"', '""')}"`;
}

type View = {
	frame: Frame;
	start: number;
	end: number;
	channel: number;
	reference?: number;
	readings: LabReadings;
};

export function lab(
	root: HTMLElement,
	select: (start: number, end: number) => void,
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
				([key, title, unit]) =>
					`<div><dt>${title} <span>(${unit})</span></dt><dd data-reading="${key}">—</dd></div>`,
			)
			.join("")}</dl>
		<details data-lab="statistics">
			<summary>Frame statistics</summary>
			<div class="lab-toolbar">
				<label>Metric <select data-lab="metric">${metrics.map(([key, title, unit]) => `<option value="${key}"${key === "period" ? " selected" : ""}>${title} (${unit})</option>`).join("")}</select></label>
				<button type="button" data-lab="clear" disabled>Clear statistics</button>
			</div>
			<p class="lab-note" data-lab="stats-note">No frames observed.</p>
			<div class="lab-plots">
				<figure><figcaption>Trend</figcaption><div data-lab="trend"></div></figure>
				<figure><figcaption>Histogram</figcaption><div data-lab="histogram"></div></figure>
			</div>
		</details>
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
	const statisticPanel = node<HTMLDetailsElement>("statistics");
	const statsNote = node("stats-note");
	const trend = node("trend");
	const distribution = node("histogram");
	const gate = node("gate");
	const clear = node<HTMLButtonElement>("clear");
	const report = node<HTMLButtonElement>("report");
	const csv = node<HTMLButtonElement>("csv");
	const readings = metrics.map(
		([key]) =>
			root.querySelector<HTMLElement>(`[data-reading="${key}"]`) as HTMLElement,
	);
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

	function renderStats() {
		clear.disabled = !stats.points.length;
		if (!statisticPanel.open) return;
		const unit = metrics[statistic.selectedIndex][2];
		const s = stats.summary();
		const seen = stats.points.length;
		const samples = `${s?.count ?? 0}/${seen} resolved · rolling ${stats.capacity} displayed frames`;
		// Linear mean and deviation are misleading across the phase wrap.
		statsNote.textContent = !s
			? samples
			: statistic.value === "phase"
				? `${samples} · ${fmt(s.min)} to ${fmt(s.max)} ${unit} (wrapped)`
				: `${samples} · Mean ${fmt(s.mean)} ${unit} · σ ${fmt(s.deviation)} ${unit} · ${fmt(s.min)} to ${fmt(s.max)} ${unit}`;
		plotStats(trend, distribution, stats, unit);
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
							note = `First contact near ${fmt(verdict.hit * view.frame.us)} µs.`;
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

	function update(frame: Frame, start: number, end: number, force = false) {
		if (
			!force &&
			view?.frame === frame &&
			view.start === start &&
			view.end === end
		)
			return;
		const ids = frame.channels.join(",");
		if (ids !== channels) {
			channels = ids;
			options(frame.channels);
		}
		const channel = Number(input.value);
		const ref = Number(reference.value) || undefined;
		const current = measureLab(frame, start, end, channel, ref);
		view = { frame, start, end, channel, reference: ref, readings: current };
		const { setup, time } = captureContext(frame);
		const scope = JSON.stringify([
			setup,
			ids,
			frame.ranges,
			frame.us,
			frame.values[0]?.length,
			Boolean(frame.raw),
			start,
			end,
			channel,
			ref,
			statistic.value,
		]);
		const observed = stats.add(
			frame,
			scope,
			current[metrics[statistic.selectedIndex][0]]?.value,
			time,
		);
		gate.textContent = `${fmt(start * frame.us)}–${fmt(end * frame.us)} µs · ${end - start} samples · ${fmt(frame.us)} µs/sample`;
		for (const [i, [key]] of metrics.entries()) {
			const r = current[key];
			readings[i].textContent = r ? `${fmt(r.value)} · n=${r.count}` : "—";
		}
		report.disabled = csv.disabled = false;
		if (observed) renderStats();
		if (maskOn.checked) renderMask();
	}

	function refresh() {
		if (view) update(view.frame, view.start, view.end, true);
	}

	input.onchange = () => {
		if (view) refOptions(view.frame.channels);
		refresh();
	};
	reference.onchange = statistic.onchange = refresh;
	maskPanel.oninput = renderMask;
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
		const { frame, start, end, channel, reference, readings: current } = view;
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
		for (const [key, label, units] of metrics)
			rows.push([
				"estimate",
				label,
				current[key]?.value,
				units,
				current[key]?.count,
			]);
		for (const p of stats.points)
			rows.push([
				"trend",
				metric,
				p.value,
				unit,
				undefined,
				p.ordinal,
				p.name,
				p.time === undefined ? undefined : new Date(p.time).toISOString(),
			]);
		if (kind === "csv") {
			download(
				`section,field,value,unit,event_count,observed_frame,record,capture_utc\r\n${rows.map((row) => Array.from({ length: 8 }, (_, i) => csvField(row[i])).join(",")).join("\r\n")}\r\n`,
				kind,
			);
			return;
		}
		const s = stats.summary();
		const summary = !s
			? "No resolved frame estimates."
			: `${s.count}/${stats.points.length} resolved; min ${s.min} ${unit}; max ${s.max} ${unit}${metric === "phase" ? " (wrapped)" : `; mean ${s.mean} ${unit}; population σ ${s.deviation} ${unit}`}.`;
		download(
			[
				"Hantek measurement report",
				"",
				...metadata.map(([key, value]) => `${key}: ${value ?? "Unavailable"}`),
				"",
				"Current gate",
				...metrics.map(
					([key, label, units]) =>
						`${label}: ${current[key] ? `${current[key].value} ${units} (n=${current[key].count})` : "Unavailable"}`,
				),
				"",
				`Frame statistics — ${title}`,
				summary,
				"",
				"Methods and limitations",
				...method,
			].join("\n"),
			kind,
		);
	}

	report.onclick = () => exportLab("txt");
	csv.onclick = () => exportLab("csv");

	return {
		update(frame: Frame, start: number, end: number) {
			update(frame, start, end);
		},
		reset() {
			view = undefined;
			stats.clear();
			options([]);
			channels = "";
			gate.textContent = "No capture";
			for (const cell of readings) cell.textContent = "—";
			report.disabled = csv.disabled = true;
			renderStats();
			renderMask();
		},
	};
}
