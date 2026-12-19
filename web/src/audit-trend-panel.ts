import type { AuditSpec } from "./audit.ts";
import type { RecordingTrend } from "./audit-trend.ts";
import { quantity } from "./units.ts";

const left = 96;
const right = 412;
const top = 14;
const bottom = 98;
const rail = 117;

export function showRecordingTrend(
	host: HTMLElement,
	report: RecordingTrend,
	spec: AuditSpec,
	inspect: (index: number) => void,
) {
	const { points, resolved, min, max, gaps, omitted, outliers } = report;
	const [key, title, unit] = spec.metric;
	const format = (value: number) =>
		quantity(value, unit, { digits: unit === "%" ? 3 : 4 });
	const scaleX = (right - left) / Math.max(1, points.length - 1);
	const x = (index: number) =>
		points.length === 1 ? (left + right) / 2 : left + index * scaleX;
	const low = min?.estimate.value ?? 0;
	const high = max?.estimate.value ?? 0;
	const y = (value: number) =>
		high === low
			? (top + bottom) / 2
			: bottom - ((value - low) / (high - low)) * (bottom - top);
	let dots = "";
	let unresolved = "";
	let breaks = "";
	let diamonds = "";
	for (const point of points) {
		const cx = x(point.index).toFixed(2);
		if (typeof point.estimate === "string")
			unresolved += `M${cx} ${rail - 3}v6`;
		else dots += `M${cx} ${y(point.estimate.value).toFixed(2)}h.01`;
		if (point.skipped) {
			const edge = point.index ? x(point.index) - scaleX / 2 : left;
			breaks += `M${edge.toFixed(2)} ${top}V${rail + 4}`;
		}
	}
	for (const point of outliers) {
		const cx = x(point.index).toFixed(2);
		const cy = (y(point.estimate.value) - 4).toFixed(2);
		diamonds += `M${cx} ${cy}l4 4-4 4-4-4Z`;
	}
	const screening =
		key === "phase"
			? "Wrapped phase: no IQR screening."
			: resolved < 4
				? "IQR screening needs four estimates."
				: `${outliers.length} IQR outliers (diamonds; 1.5× IQR).`;
	host.innerHTML = `
		<figure>
			<figcaption>${title} by retained frame</figcaption>
			<p class="lab-note">CH${spec.channel}${spec.reference ? ` · reference CH${spec.reference}` : ""} · ${quantity(spec.startUs, "µs")} to ${quantity(spec.endUs, "µs")} (end exclusive) · ${resolved} resolved · ${points.length - resolved} unresolved</p>
			<svg viewBox="0 0 424 156" role="img" aria-label="${title} against retained frame index. Unresolved frames are marked below the plot.">
				<path class="lab-axis" d="M${left} ${top}V${bottom}H${right}"/>
				${resolved ? `<text x="3" y="${y(high) + 3}">${format(high)}</text>${high !== low ? `<text x="3" y="${bottom + 3}">${format(low)}</text>` : ""}` : `<text x="${(left + right) / 2}" y="${(top + bottom) / 2}" text-anchor="middle">No resolved estimates</text>`}
				<path class="lab-gridline" d="M${left} ${rail}H${right}"/>
				<text x="3" y="${rail + 3}">Unresolved</text>
				<text x="${x(0)}" y="137" text-anchor="middle">1</text>
				${points.length > 1 ? `<text x="${right}" y="137" text-anchor="end">${points.length}</text>` : ""}
				<text x="${(left + right) / 2}" y="152" text-anchor="middle">Retained frame index</text>
				<line class="lab-audit-selection" y1="${top}" y2="${rail + 4}" />
				<path class="lab-audit-gap" d="${breaks}"/>
				<path class="lab-audit-dots" d="${dots}"/>
				<path class="lab-audit-missing" d="${unresolved}"/>
				<path class="lab-outlier-mark" d="${diamonds}"/>
			</svg>
			<p class="lab-note">Intervals between captures are unknown.${gaps ? ` ${omitted} omitted captures across ${gaps} recorded ${gaps === 1 ? "gap" : "gaps"} (dashed lines).` : ""} ${screening}</p>
		</figure>
		<div class="lab-toolbar lab-audit-findings">
			<button type="button" data-min${min ? "" : " hidden"}>Min${min ? ` ${format(low)} · #${min.index + 1}` : ""}</button>
			<button type="button" data-max${max ? "" : " hidden"}>Max${max ? ` ${format(high)} · #${max.index + 1}` : ""}</button>
			<button type="button" data-previous hidden>Previous outlier</button>
			<button type="button" data-next hidden>Next outlier</button>
		</div>
		<div class="lab-toolbar">
			<label>Frame <input type="range" min="1" max="${Math.max(1, points.length)}" value="1"${points.length < 2 ? " disabled" : ""} aria-label="Retained frame index"></label>
			<button type="button" data-open>Open frame</button>
		</div>
		<p class="lab-note" data-frame aria-live="polite"></p>
		<p class="lab-note">Click the plot or use the frame slider’s arrow keys and Open frame.</p>`;
	const plot = host.querySelector("svg") as SVGSVGElement;
	const cursor = plot.querySelector("line") as SVGLineElement;
	const range = host.querySelector("input") as HTMLInputElement;
	const details = host.querySelector("[data-frame]") as HTMLElement;
	const [first, last, previous, next, open] = host.querySelectorAll("button");
	let selected = 0;
	previous.hidden = next.hidden = !outliers.length;
	function select(index: number) {
		selected = index;
		const point = points[index];
		range.valueAsNumber = index + 1;
		cursor.setAttribute("x1", String(x(index)));
		cursor.setAttribute("x2", String(x(index)));
		const reading =
			typeof point.estimate === "string"
				? `Unresolved: ${point.estimate}`
				: `${format(point.estimate.value)} · n=${point.estimate.count}`;
		const omission = point.skipped
			? ` · ${point.skipped} omitted before this frame`
			: "";
		details.textContent = `Frame #${index + 1} · ${reading}${omission}`;
		range.setAttribute("aria-valuetext", details.textContent);
		previous.disabled = !outliers.length || outliers[0].index >= index;
		next.disabled =
			!outliers.length || outliers[outliers.length - 1].index <= index;
	}
	function openFrame(index: number) {
		select(index);
		inspect(index);
	}
	select(0);
	if (min) first.onclick = () => openFrame(min.index);
	if (max) last.onclick = () => openFrame(max.index);
	previous.onclick = () => {
		const point = outliers.findLast((p) => p.index < selected);
		if (point) openFrame(point.index);
	};
	next.onclick = () => {
		const point = outliers.find((p) => p.index > selected);
		if (point) openFrame(point.index);
	};
	range.oninput = () => select(range.valueAsNumber - 1);
	open.onclick = () => inspect(selected);
	plot.onclick = (event) => {
		const matrix = plot.getScreenCTM();
		if (!matrix) return;
		const target = new DOMPoint(event.clientX, event.clientY).matrixTransform(
			matrix.inverse(),
		);
		if (
			target.x < left - 5 ||
			target.x > right + 5 ||
			target.y < top - 5 ||
			target.y > rail + 5
		)
			return;
		let distance = 25;
		let index = Math.min(
			points.length - 1,
			Math.max(0, Math.round((target.x - left) / scaleX)),
		);
		for (const point of outliers) {
			const squared =
				(x(point.index) - target.x) ** 2 +
				(y(point.estimate.value) - target.y) ** 2;
			if (squared < distance) {
				index = point.index;
				distance = squared;
			}
		}
		openFrame(index);
	};
}
