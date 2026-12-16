import type { Settings } from "./settings.ts";
import { describeMode } from "./trigger.ts";
import { triggerLevels } from "./trigger-wait.ts";

function volts(value: number) {
	return `${Number(value.toPrecision(6))} V`;
}

function previewRow(
	settings: Settings,
	edge: Pick<Settings, "source" | "falling" | "level">,
	phase?: string,
) {
	const { code, center, comparator, video, minCode, maxCode, minV, maxV } =
		triggerLevels(settings, edge);
	const row = document.createElement("div");
	row.className = "trigger-preview-row";
	const heading = document.createElement("strong");
	heading.textContent = `${phase ? `${phase} · ` : ""}CH${edge.source + 1} ${describeMode(settings.mode, edge.falling)}`;
	const readout = document.createElement("p");
	readout.className = "trigger-preview-readout";
	readout.textContent = `Level ${volts(edge.level)} · Programmed ${volts(center)} (code ${code})`;
	const plot = document.createElement("div");
	plot.className = "trigger-preview-plot";
	plot.setAttribute("aria-hidden", "true");
	const axisMax = Math.max(maxCode, video?.high ?? maxCode);
	const position = (value: number) => `${(100 * value) / axisMax}%`;
	const track = document.createElement("span");
	track.className = "trigger-preview-track";
	track.style.left = position(minCode);
	track.style.right = position(axisMax - maxCode);
	plot.append(track);
	const marker = document.createElement("span");
	marker.className = "trigger-preview-marker";
	marker.style.left = position(code);
	for (const band of video ? [comparator, video] : [comparator]) {
		const bar = document.createElement("span");
		bar.className = `trigger-preview-band${band === video ? " is-video" : ""}`;
		bar.style.left = position(band.low);
		bar.style.right = position(axisMax - band.high);
		plot.append(bar);
	}
	plot.append(marker);
	const limits = document.createElement("p");
	limits.className = "trigger-preview-axis";
	for (const [value, side] of [
		[minV, "Min level"],
		[maxV, "Max level"],
	] as const) {
		const label = document.createElement("span");
		label.textContent = `${side} ${volts(value)}`;
		limits.append(label);
	}
	const bands = document.createElement("p");
	bands.className = "trigger-preview-readout";
	const clipped = code - comparator.low !== comparator.high - code;
	bands.textContent = `Comparator hysteresis ${volts(comparator.minV)} to ${volts(comparator.maxV)}${clipped ? " (clipped at hardware limit)" : ""}${video ? ` · Video sync ${volts(video.minV)} to ${volts(video.maxV)}` : ""}`;
	row.append(heading, readout, plot, limits, bands);
	return row;
}

export function mountTriggerPreview(root: HTMLElement) {
	root.className = "trigger-preview";
	root.setAttribute("role", "group");
	root.setAttribute("aria-label", "Hardware trigger preview");
	const heading = document.createElement("strong");
	heading.textContent = "Hardware trigger preview";
	const rows = document.createElement("div");
	rows.className = "trigger-preview-rows";
	const hint = document.createElement("p");
	hint.className = "trigger-preview-hint";
	root.replaceChildren(heading, rows, hint);
	return (settings: Settings, valid: boolean) => {
		if (settings.roll || !valid) {
			rows.replaceChildren();
			hint.textContent = settings.roll
				? "Roll streams without a hardware trigger."
				: "Correct the input or trigger settings to preview the programmed levels.";
			return;
		}
		const alternate = settings.alternate;
		rows.replaceChildren(
			previewRow(settings, settings, alternate ? "First arm" : undefined),
		);
		if (alternate) rows.append(previewRow(settings, alternate, "Next arm"));
		const sweep = settings.auto
			? "Auto can return a frame without a match."
			: "Normal waits for a match or Stop.";
		let mode =
			"Choose a level inside the expected signal swing and the edge direction you want.";
		if (settings.mode?.kind === "video")
			mode =
				"Check sync standard, line and polarity; video triggering is not bench-verified.";
		else if (settings.mode?.kind === "pulse")
			mode = "The pulse must also satisfy the width and polarity settings.";
		else if (alternate) mode = "Only one source is armed per record.";
		hint.textContent = `${mode} ${sweep} Voltages are estimates. This preview shows settings, not live samples.`;
	};
}
