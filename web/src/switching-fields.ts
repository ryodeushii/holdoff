import "./switching-fields.css";
import {
	defaultSwitching,
	type SwitchingLimits,
	type SwitchingSpec,
	switchingLimitFields,
	type Thresholds,
	validateSwitching,
} from "./switching.ts";

const levels = ["low", "mid", "high"] as const;
const edges =
	'<option value="rising">Rising</option><option value="falling">Falling</option>';

function fieldNumber(field: HTMLInputElement, label: string) {
	const number = field.valueAsNumber;
	if (!Number.isFinite(number)) throw Error(`Enter a number for ${label}.`);
	return number;
}

function thresholdFields(side: "drive" | "output", label: string) {
	return `<fieldset class="switching-thresholds" data-switching-thresholds="${side}">
		<legend>${label} thresholds</legend>
		<label class="switching-mode">${label} units <select data-switching-field="${side}-mode">
			<option value="volts">Volts (V)</option><option value="percent">Percent of swing (%)</option>
		</select></label>
		${levels
			.map(
				(
					level,
				) => `<label><span>${label} ${level} <span data-switching-unit>(V)</span></span>
			<input type="number" step="any" required data-switching-field="${side}-${level}">
		</label>`,
			)
			.join("")}
	</fieldset>`;
}

export function switchingFields(
	root: HTMLElement,
	changed: () => void,
): {
	read(): SwitchingSpec;
	restore(spec: SwitchingSpec): void;
} {
	root.classList.add("switching-fields");
	root.innerHTML = `
		<div class="switching-threshold-groups">
			${thresholdFields("drive", "Drive")}
			${thresholdFields("output", "Output")}
		</div>
		<div class="switching-options">
			<label>Drive edge <select data-switching-field="drive-edge">${edges}</select></label>
			<label>Output edge <select data-switching-field="output-edge">${edges}</select></label>
			<label>VIL max (V) <input type="number" step="any" required data-switching-field="vil"></label>
			<label>VIH min (V) <input type="number" step="any" required data-switching-field="vih"></label>
			<label>Logic polarity <select data-switching-field="polarity">
				<option value="noninverted">Non-inverting</option><option value="inverted">Inverting</option>
			</select></label>
		</div>
		<fieldset class="switching-limits">
			<legend>Optional pass limits</legend>
			<p>Limits apply to the reported medians and high duty. Leave a field blank to skip that check.</p>
			${switchingLimitFields
				.map(
					([key, , label, unit]) => `<label>${label} (${unit})
				<input type="number" step="any" min="0" ${unit === "%" ? 'max="100"' : ""} data-switching-field="${key}">
			</label>`,
				)
				.join("")}
		</fieldset>`;

	const node = <T extends HTMLElement>(key: string) =>
		root.querySelector<T>(`[data-switching-field="${key}"]`) as T;
	const driveEdge = node<HTMLSelectElement>("drive-edge");
	const outputEdge = node<HTMLSelectElement>("output-edge");
	const vil = node<HTMLInputElement>("vil");
	const vih = node<HTMLInputElement>("vih");
	const polarity = node<HTMLSelectElement>("polarity");
	const limitInputs = switchingLimitFields.map(([key, , label]) => ({
		key,
		label,
		field: node<HTMLInputElement>(key),
	}));

	function thresholds(side: "drive" | "output") {
		const modeInput = node<HTMLSelectElement>(`${side}-mode`);
		const numbers = levels.map((level) =>
			node<HTMLInputElement>(`${side}-${level}`),
		);
		const units = root.querySelectorAll<HTMLElement>(
			`[data-switching-thresholds="${side}"] [data-switching-unit]`,
		);
		let mode: Thresholds["mode"];
		const drafts: Record<Thresholds["mode"], string[]> = {
			volts: [],
			percent: [],
		};

		function show(next: Thresholds["mode"]) {
			mode = next;
			modeInput.value = mode;
			for (const [i, field] of numbers.entries()) field.value = drafts[mode][i];
			for (const unit of units)
				unit.textContent = mode === "volts" ? "(V)" : "(%)";
		}

		modeInput.addEventListener("input", () => {
			drafts[mode] = numbers.map((field) => field.value);
			show(modeInput.value as Thresholds["mode"]);
		});

		return {
			read(): Thresholds {
				const [low, mid, high] = numbers.map((field, i) =>
					fieldNumber(field, `${side} ${levels[i]}`),
				);
				return { mode, low, mid, high };
			},
			restore(spec: Thresholds) {
				drafts.volts = levels.map((key) =>
					String((spec.mode === "volts" ? spec : defaultSwitching[side])[key]),
				);
				drafts.percent =
					spec.mode === "percent"
						? levels.map((key) => String(spec[key]))
						: ["10", "50", "90"];
				show(spec.mode);
			},
		};
	}

	const drive = thresholds("drive");
	const output = thresholds("output");
	function restore(spec: SwitchingSpec) {
		drive.restore(spec.drive);
		output.restore(spec.output);
		driveEdge.value = spec.driveEdge;
		outputEdge.value = spec.outputEdge;
		vil.value = String(spec.vil);
		vih.value = String(spec.vih);
		polarity.value = spec.inverted ? "inverted" : "noninverted";
		for (const { key, field } of limitInputs) {
			const limit = spec.limits?.[key];
			field.value = limit === undefined ? "" : String(limit);
		}
	}

	restore(defaultSwitching);
	root.addEventListener("input", changed);
	return {
		read() {
			const spec: SwitchingSpec = {
				drive: drive.read(),
				output: output.read(),
				driveEdge: driveEdge.value as SwitchingSpec["driveEdge"],
				outputEdge: outputEdge.value as SwitchingSpec["outputEdge"],
				vil: fieldNumber(vil, "VIL max"),
				vih: fieldNumber(vih, "VIH min"),
				inverted: polarity.value === "inverted",
			};
			let limits: SwitchingLimits | undefined;
			for (const { key, label, field } of limitInputs) {
				if (!field.value && !field.validity.badInput) continue;
				limits ??= {};
				limits[key] = fieldNumber(field, label);
			}
			if (limits) spec.limits = limits;
			validateSwitching(spec);
			return spec;
		},
		restore,
	};
}
