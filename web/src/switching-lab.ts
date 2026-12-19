import type { Frame } from "./record.ts";
import { captureLayout, captureWindow, voltsPerCode } from "./settings.ts";
import {
	defaultSwitching,
	displaySwitching,
	type SwitchingResult,
} from "./switching.ts";
import { switchingFields } from "./switching-fields.ts";
import { quantity } from "./units.ts";
import "./switching-lab.css";

const readouts = [
	["delayUs", "Selected delay", "µs"],
	["oppositeDelayUs", "Opposite delay", "µs"],
	["pairs", "Selected delay pairs", ""],
	["riseUs", "Output rise", "µs"],
	["fallUs", "Output fall", "µs"],
	["duty", "Output duty (high)", "%"],
	["minV", "Output min", "V"],
	["maxV", "Output max", "V"],
	["driveMid", "Drive mid threshold", "V"],
	["outputMid", "Output mid threshold", "V"],
	["drivePeriodUs", "Measured drive period", "µs"],
] as const;

const logicLabels = { pass: "Pass", fail: "Fail", incomplete: "Incomplete" };

export function switchingLab(root: HTMLDetailsElement) {
	root.classList.add("switching-lab");
	root.innerHTML = `
		<summary>Switching measurements</summary>
		<div class="lab-toolbar switching-lab-channels">
			<label>Drive input <select data-switching-lab="drive" disabled></select></label>
			<label>Output input <select data-switching-lab="output" disabled></select></label>
		</div>
		<div data-switching-lab="fields"></div>
		<p class="lab-note switching-lab-error" data-switching-lab="error" role="status"></p>
		<p class="lab-note switching-lab-status"><strong data-switching-lab="verdict">Verdict: Not measured</strong>
			<span data-switching-lab="assessment"></span></p>
		<p class="lab-note switching-lab-status"><strong data-switching-lab="logic">Logic: Not measured</strong>
			<span data-switching-lab="reason"></span></p>
		<p class="lab-note switching-lab-warning" data-switching-lab="warning" hidden></p>
		<dl class="lab-readings switching-lab-readings" aria-label="Current gate switching measurements">
			${readouts.map(([key, title]) => `<div><dt>${title}</dt><dd data-switching-reading="${key}">—</dd></div>`).join("")}
		</dl>
		<details class="switching-lab-help">
			<summary>How switching is measured</summary>
			<p class="lab-note">Drag a waveform selection to set the gate. Without a selection, the lab measures the visible range. Live and replay use the original captured voltages.</p>
			<p class="lab-note">Enter low, mid and high thresholds for each input. Percent mode uses the swing between that input’s estimated low and high levels in the gate.</p>
			<p class="lab-note">Delay measures from the drive mid crossing to the matching output mid crossing. The lab rejects pairs with more than one matching output edge before the next drive edge of the same direction. Opposite delay reverses both selected edges.</p>
			<p class="lab-note">Delay, rise and fall show median times. Rise and fall use the output low and high thresholds. Duty shows the share of measured time above the output mid threshold.</p>
			<p class="lab-note">The output must reach VIL max or lower for logic low, and VIH min or higher for logic high. Inverting expects output high when drive is low. The check looks for the expected level before the next drive edge. Logic polarity does not change the selected delay edges.</p>
			<p class="lab-note">With optional limits, the verdict checks logic and each limit. Delay checks need at least two unambiguous pairs. Rise and fall checks need at least two sample intervals between thresholds on each measured edge. Warnings can still apply to measurements without limits.</p>
		</details>`;

	const node = <T extends HTMLElement = HTMLElement>(key: string) =>
		root.querySelector<T>(`[data-switching-lab="${key}"]`) as T;
	const drive = node<HTMLSelectElement>("drive");
	const output = node<HTMLSelectElement>("output");
	const error = node("error");
	const logic = node("logic");
	const reason = node("reason");
	const verdict = node("verdict");
	const assessment = node("assessment");
	const warning = node("warning");
	const cells = readouts.map(
		([key]) =>
			root.querySelector<HTMLElement>(
				`[data-switching-reading="${key}"]`,
			) as HTMLElement,
	);
	let view: { frame: Frame; start: number; end: number } | undefined;
	let activeChannels: number[] = [];
	let driveId: number | undefined;
	let outputId: number | undefined;
	let spec = defaultSwitching;
	let validation = "";
	const fields = switchingFields(node("fields"), () => {
		try {
			spec = fields.read();
			validation = "";
		} catch (err) {
			if (!(err instanceof Error)) throw err;
			validation = err.message;
		}
		render();
	});

	function syncChannels(ids: number[]) {
		if (
			ids.length === activeChannels.length &&
			ids.every((id, i) => id === activeChannels[i])
		)
			return;
		activeChannels = ids;
		const selectedDrive =
			driveId !== undefined && ids.includes(driveId) ? driveId : ids[0];
		const selectedOutput =
			outputId !== undefined &&
			outputId !== selectedDrive &&
			ids.includes(outputId)
				? outputId
				: ids.find((id) => id !== selectedDrive);
		if (ids.length >= 2) {
			driveId = selectedDrive;
			outputId = selectedOutput;
		}
		const setOptions = (select: HTMLSelectElement, id?: number) => {
			select.replaceChildren(
				...ids.map((channel) => new Option(`CH${channel}`, String(channel))),
			);
			select.value = id === undefined ? "" : String(id);
			select.disabled = ids.length < 2;
		};
		setOptions(drive, selectedDrive);
		setOptions(output, selectedOutput);
	}

	function text(node: HTMLElement, value: string) {
		if (node.textContent !== value) node.textContent = value;
	}

	function show(result: SwitchingResult | undefined, note: string) {
		for (const [node, title, state] of [
			[verdict, "Verdict", result?.verdict],
			[logic, "Logic", result?.logic],
		] as const) {
			text(node, `${title}: ${state ? logicLabels[state] : "Not measured"}`);
			if (node.dataset.state !== (state ?? ""))
				node.dataset.state = state ?? "";
		}
		text(
			assessment,
			result
				? spec.limits
					? result.assessment
					: "No optional limits set."
				: "",
		);
		text(reason, note);
		text(warning, result?.warning ? `Uncertainty: ${result.warning}` : "");
		warning.hidden = !result?.warning;
		const frame = view?.frame;
		const settings = result && frame?.acquisition?.settings;
		const driveStep =
			settings && spec.drive.mode === "percent"
				? voltsPerCode(settings, Number(drive.value) - 1)
				: undefined;
		const outputStep =
			settings && voltsPerCode(settings, Number(output.value) - 1);
		for (const [i, [key, , unit]] of readouts.entries()) {
			const value = result?.[key];
			if (value === undefined || !unit) {
				text(cells[i], value === undefined ? "—" : String(value));
				continue;
			}
			let resolution: number | undefined;
			if (unit === "µs") resolution = frame?.us;
			else if (unit === "V") {
				if (key === "driveMid") resolution = driveStep;
				else if (key !== "outputMid" || spec.output.mode === "percent")
					resolution = outputStep;
			}
			text(
				cells[i],
				quantity(value, unit, { digits: unit === "%" ? 3 : 4, resolution }),
			);
		}
	}

	function render() {
		if (!root.open) return;
		text(error, validation);
		if (validation) return show(undefined, "");
		if (!view) return show(undefined, "Open a capture with two inputs.");
		if (activeChannels.length < 2)
			return show(
				undefined,
				"This capture needs two inputs to measure switching.",
			);
		const { frame, start, end } = view;
		const settings = frame.acquisition?.settings;
		const valid =
			settings &&
			captureWindow(
				settings.samples,
				captureLayout(settings).stride,
				frame.triggered === true,
				settings.roll,
			);
		const result = displaySwitching(
			frame.values[activeChannels.indexOf(Number(drive.value))],
			frame.values[activeChannels.indexOf(Number(output.value))],
			frame.us,
			spec,
			valid ? Math.max(start, valid.firstSample) : start,
			valid ? Math.min(end, valid.endSample) : end,
		);
		show(result, result.reason);
	}

	function selectChannels(
		changed: HTMLSelectElement,
		other: HTMLSelectElement,
		previous?: number,
	) {
		if (changed.value === other.value) other.value = String(previous);
		driveId = Number(drive.value);
		outputId = Number(output.value);
		render();
	}

	drive.onchange = () => selectChannels(drive, output, driveId);
	output.onchange = () => selectChannels(output, drive, outputId);
	root.ontoggle = render;
	return {
		update(frame: Frame, start: number, end: number) {
			view = { frame, start, end };
			syncChannels(frame.channels);
			render();
		},
		reset() {
			view = undefined;
			syncChannels([]);
			render();
		},
	};
}
