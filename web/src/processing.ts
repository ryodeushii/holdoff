import {
	channelIds,
	type DisplayFrame,
	displayProcessing,
	filterLabels,
	limits,
	validUnit,
} from "./processing-data.ts";
import "./processing.css";

export type { DisplayFrame, DisplayResult } from "./processing-data.ts";

/** Mounts display-only controls. Only user edits invoke `changed`. */
export function processing(root: HTMLElement, changed: () => void) {
	root.innerHTML = `
		<form class="processing-editor" aria-label="Display processing">
			<fieldset>
				<legend>Trace</legend>
				<div class="processing-fields">
					<label>Mode
						<select name="mode">
							<option value="raw">Raw</option>
							<option value="average">Averaging</option>
							<option value="envelope">Envelope</option>
						</select>
					</label>
					<label>Window (frames)<input name="depth" type="number" step="1" required></label>
					<label>Persistence trails<input name="persistence" type="number" step="1" required></label>
					<label>Layout
						<select name="layout"><option value="stacked">Stacked</option><option value="overlay">Overlay</option></select>
					</label>
				</div>
				<p>Averaging and envelope need consecutive triggered captures. Persistence fades prior rendered frames (0 turns it off).</p>
			</fieldset>
			<fieldset>
				<legend>Display filter</legend>
				<div class="processing-fields">
					<label>Filter type
						<select name="filterType" aria-describedby="processing-filter-help">
							${Object.entries(filterLabels)
								.map(
									([type, label]) =>
										`<option value="${type}">${label}</option>`,
								)
								.join("")}
						</select>
					</label>
					<label>Cutoff (Hz)<input name="cutoffHz" type="number" step="any" required></label>
					<label>Lower edge (Hz)<input name="lowerHz" type="number" step="any" required></label>
					<label>Upper edge (Hz)<input name="upperHz" type="number" step="any" required></label>
				</div>
				<p id="processing-filter-help">The cutoff and both band edges are digital −3 dB points. Keep them below half the sample rate. Filters can shift phase and restart at each capture and after a gap. They do not change hardware bandwidth or recorded samples.</p>
			</fieldset>
			<fieldset>
				<legend>Channel transform</legend>
				<div class="processing-fields">
					<label>Channel<select name="channel"></select></label>
					<label>Deskew (ns)<input name="deskewNs" type="number" step="any" required></label>
					<label>Y gain (×)<input name="gain" type="number" step="any" required></label>
					<label class="processing-check"><input name="invert" type="checkbox"> Invert voltage</label>
					<label>Transducer factor (unit/V)<input name="factor" type="number" step="any" required></label>
					<label>Transducer offset (unit)<input name="offset" type="number" step="any" required></label>
					<label>Display unit<input name="unit" type="text" spellcheck="false" required></label>
				</div>
				<p>Positive deskew advances a late trace by linear interpolation. Display value = signed voltage × factor + offset.</p>
			</fieldset>
			<p class="processing-status"></p>
		</form>`;
	const model = displayProcessing();
	const form = root.querySelector("form") as HTMLFormElement;
	const status = form.querySelector(".processing-status") as HTMLElement;
	const control = <T extends HTMLElement>(name: string) =>
		form.elements.namedItem(name) as T;
	const input = (name: string) => control<HTMLInputElement>(name);
	const mode = control<HTMLSelectElement>("mode");
	const layout = control<HTMLSelectElement>("layout");
	const channel = control<HTMLSelectElement>("channel");
	const numbers = {
		depth: input("depth"),
		persistence: input("persistence"),
		cutoffHz: input("cutoffHz"),
		lowerHz: input("lowerHz"),
		upperHz: input("upperHz"),
		deskewNs: input("deskewNs"),
		gain: input("gain"),
		factor: input("factor"),
		offset: input("offset"),
	};
	const filter = control<HTMLSelectElement>("filterType");
	const invert = input("invert");
	const unit = input("unit");
	const filterNumbers = ["cutoffHz", "lowerHz", "upperHz"] as const;
	const globalNumbers = ["depth", "persistence", ...filterNumbers] as const;
	const channelNumbers = ["deskewNs", "gain", "factor", "offset"] as const;
	unit.maxLength = limits.unitLength;
	for (const name of Object.keys(numbers) as (keyof typeof numbers)[]) {
		numbers[name].min = String(limits[name].min);
		numbers[name].max = String(limits[name].max);
	}
	for (const id of channelIds) channel.add(new Option(`CH${id}`, String(id)));

	function sync() {
		const settings = model.save();
		mode.value = settings.mode;
		layout.value = settings.overlay ? "overlay" : "stacked";
		filter.value = settings.filterType;
		numbers.depth.disabled = settings.mode === "raw";
		const pair =
			settings.filterType === "bandpass" || settings.filterType === "notch";
		numbers.cutoffHz.disabled = pair || settings.filterType === "off";
		numbers.lowerHz.disabled = !pair;
		numbers.upperHz.disabled = !pair;
		for (const name of filterNumbers) {
			const label = numbers[name].closest("label") as HTMLLabelElement;
			label.hidden = numbers[name].disabled;
		}
		const selected = settings.channels[channelIds[channel.selectedIndex]];
		for (const name of globalNumbers)
			numbers[name].value = settings[name]?.toString() ?? "";
		for (const name of channelNumbers)
			numbers[name].value = String(selected[name]);
		numbers.factor.setCustomValidity("");
		invert.checked = selected.invert;
		unit.setCustomValidity("");
		unit.value = selected.unit;
	}
	form.addEventListener("submit", (event) => event.preventDefault());
	form.addEventListener("input", ({ target }) => {
		if (target instanceof HTMLInputElement) target.setCustomValidity("");
	});
	form.addEventListener("change", ({ target }) => {
		if (target === channel) {
			sync();
			return;
		}
		if (
			!(
				target instanceof HTMLInputElement ||
				target instanceof HTMLSelectElement
			)
		)
			return;
		const settings = model.save();
		const selected = settings.channels[channelIds[channel.selectedIndex]];
		if (
			target === numbers.factor &&
			Math.abs(numbers.factor.valueAsNumber) < 1e-12
		)
			numbers.factor.setCustomValidity(
				"Enter a factor with magnitude of at least 1e−12.",
			);
		if (target === unit && !validUnit.test(unit.value.trim()))
			unit.setCustomValidity("Enter a unit such as V, kPa or m/s².");
		if (!target.reportValidity()) return;
		switch (target.name) {
			case "mode":
				settings.mode =
					mode.value === "average" || mode.value === "envelope"
						? mode.value
						: "raw";
				break;
			case "layout":
				settings.overlay = layout.value === "overlay";
				break;
			case "depth":
			case "persistence":
			case "cutoffHz":
			case "lowerHz":
			case "upperHz":
				settings[target.name] = numbers[target.name].valueAsNumber;
				break;
			case "filterType":
				settings.filterType = filter.value as keyof typeof filterLabels;
				break;
			case "deskewNs":
			case "gain":
			case "factor":
			case "offset":
				selected[target.name] = numbers[target.name].valueAsNumber;
				break;
			case "invert":
				selected.invert = invert.checked;
				break;
			case "unit":
				selected.unit = unit.value.trim();
				break;
			default:
				return;
		}
		model.restore(settings);
		sync();
		changed();
	});
	sync();

	return {
		update(frame: DisplayFrame) {
			const result = model.update(frame);
			if (status.textContent !== result.summary)
				status.textContent = result.summary;
			return result;
		},
		save(): unknown {
			return model.save();
		},
		restore(value: unknown) {
			model.restore(value);
			sync();
			status.textContent = "";
		},
		reset() {
			model.reset();
			status.textContent = "";
		},
	};
}
