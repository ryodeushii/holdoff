import "./arb-editor.css";
import { points, prepareWave, resample, type WaveTable } from "./arb.ts";
import editor from "./arb-editor.html?raw";
import { pulsePattern, uartPattern } from "./digital-pattern.ts";
import { measure } from "./measure.ts";
import { chirp, formula, modulation, multitone, noise } from "./recipes.ts";
import { type Frame, load } from "./record.ts";

type Selection = { frame: Frame; start: number; end: number };
type CsvSource = { samples: Float64Array; name: string } | { frame: Frame };
type Source = {
	name: string;
	samples: Float64Array;
	stepUs?: number;
};

const maxCsvBytes = 4 * 1024 * 1024;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const format = (value: number) => String(Number(value.toPrecision(6)));
const count = (value: number) => value.toLocaleString("en-US");
const errorText = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

function hzText(hz: number) {
	if (hz >= 1e6) return `${format(hz / 1e6)} MHz`;
	if (hz >= 1e3) return `${format(hz / 1e3)} kHz`;
	return `${format(hz)} Hz`;
}

function csvSource(text: string, fileName: string): CsvSource {
	text = text.trim();
	if (text.startsWith("time_ns,")) return { frame: load(text, fileName).frame };
	const lines = text.split(/\r\n?|\n/);
	if (lines.length > 65536)
		throw new Error("Use at most 65,536 samples per table.");
	const samples = new Float64Array(lines.length);
	for (const [i, line] of lines.entries()) {
		const field = line
			.trim()
			.replace(/^"(.*)"$/, "$1")
			.trim();
		const value = Number(field);
		if (!decimal.test(field) || !Number.isFinite(value))
			throw new Error(`Expected one finite number on line ${i + 1}.`);
		samples[i] = value;
	}
	return { name: fileName.replace(/\.csv$/i, "") || "CSV", samples };
}

function setChannels(select: HTMLSelectElement, frame?: Frame) {
	const previous = select.value;
	select.replaceChildren();
	for (const ch of frame?.channels ?? [])
		select.add(new Option(`CH${ch}`, String(ch)));
	if (frame?.channels.includes(Number(previous))) select.value = previous;
}

function channelSource(
	frame: Frame,
	select: HTMLSelectElement,
	start?: number,
	end?: number,
): Source {
	const ch = Number(select.value);
	const values = frame.values[frame.channels.indexOf(ch)];
	return {
		name: `CH${ch} · ${frame.name}`,
		samples: start === undefined ? values : values.subarray(start, end),
		stepUs: frame.us,
	};
}

export function arbEditor(
	root: HTMLElement,
	capture: () => Selection | undefined,
	accept: (wave: WaveTable) => void,
): () => void {
	root.innerHTML = editor;
	const field = <T extends HTMLElement = HTMLElement>(name: string) => {
		const element = root.querySelector<T>(`[data-field="${name}"]`);
		if (!element) throw new Error(`Missing arbitrary waveform field: ${name}`);
		return element;
	};
	const source = field<HTMLSelectElement>("source");
	const mode = field<HTMLSelectElement>("mode");
	const depth = field("depth-field"),
		deviation = field("deviation-field");
	const csvFile = field<HTMLInputElement>("file"),
		csvChannel = field<HTMLSelectElement>("csv-channel"),
		csvChannelField = field("csv-channel-field");
	const captureChannel = field<HTMLSelectElement>("capture-channel"),
		captureChannelField = field("capture-channel-field");
	const stats = field("stats"),
		sampleCount = field("count"),
		levels = field("levels"),
		resampling = field("resampling"),
		wrap = field("wrap"),
		timing = field("timing"),
		sourcePeriod = field("source-period"),
		original = field("original"),
		originalHz = field("original-hz"),
		replay = field("replay-hz"),
		replayed = field("replayed"),
		signalHz = field("signal-hz"),
		status = field("status");
	const use = field<HTMLButtonElement>("use");
	const panels = root.querySelectorAll<HTMLElement>("[data-source]");
	const input = (name: string) => field<HTMLInputElement>(name);
	const numeric = (name: string) => input(name).valueAsNumber;
	let csv: CsvSource | undefined;
	let csvMessage = "Choose a CSV file to inspect its samples.";
	let csvError = false;
	let fileRequest = 0;
	let selected: Selection | undefined;
	let candidate: Source | undefined;
	let originalCycles: number | undefined;

	function statusText(message = "", error = false) {
		status.textContent = message;
		status.toggleAttribute("data-error", error);
	}

	function updateReplay() {
		const hz = Number(root.dataset.replayHz);
		const known = Number.isFinite(hz) && hz > 0;
		replay.textContent = known ? hzText(hz) : "Set Generator frequency";
		if (candidate && source.value === "uart")
			field("uart-rate").textContent = known
				? `${count(hz * numeric("uart-bits"))} baud · table rate × bit times. Spare bits stay idle.`
				: "Set Generator frequency to calculate baud.";
		if (candidate && source.value === "pulse") {
			const rate = hz * numeric("slots");
			field("pulse-rate").textContent = known
				? `${hzText(rate)} slot rate · ${format(1e6 / rate)} µs per slot. Pulse numbering starts at 1.`
				: "Set Generator frequency to calculate slot width.";
		}
		replayed.hidden = !known || originalCycles === undefined;
		if (known && originalCycles !== undefined)
			signalHz.textContent = hzText(hz * originalCycles);
	}

	function inspect(wave: Source) {
		const { samples, stepUs } = wave;
		if (samples.length < 2)
			throw new Error("At least two samples are required.");
		let low = Infinity;
		let high = -Infinity;
		let estimatedHz: number | undefined;
		if (stepUs !== undefined) {
			const reading = measure(samples, 0, samples.length, stepUs);
			if (!("min" in reading))
				throw new Error(
					"The selected input has missing or non-finite samples.",
				);
			low = reading.min;
			high = reading.max;
			estimatedHz = reading.frequency;
		} else {
			for (const value of samples) {
				if (!Number.isFinite(value))
					throw new Error("All samples must be finite.");
				low = Math.min(low, value);
				high = Math.max(high, value);
			}
		}
		const unit = stepUs === undefined ? "" : " V";
		sampleCount.textContent = count(samples.length);
		levels.textContent = `${format(low)} / ${format(high)}${unit}`;
		resampling.textContent =
			samples.length === points
				? `${count(points)} · no resampling`
				: `${count(points)} · linear resampling`;
		if (samples.length !== points) {
			const table = resample(samples);
			resampling.textContent += ` · ${format(table.low)} / ${format(table.high)}${unit}`;
			if (table.low === table.high && low !== high)
				throw new Error(
					"Resampling lost all signal variation. Select a shorter region.",
				);
		}
		wrap.textContent = `${format(samples[samples.length - 1])} → ${format(samples[0])}${unit}`;
		timing.hidden = stepUs === undefined;
		original.hidden = stepUs === undefined;
		originalCycles = undefined;
		if (stepUs !== undefined) {
			const repeatHz = 1e6 / (samples.length * stepUs);
			sourcePeriod.textContent = hzText(repeatHz);
			if (estimatedHz === undefined) {
				originalHz.textContent = "Not resolved";
			} else {
				originalCycles = estimatedHz / repeatHz;
				originalHz.textContent = `${hzText(estimatedHz)} · ${format(originalCycles)} cycles/table`;
			}
		}
		stats.hidden = false;
		if (low === high) {
			updateReplay();
			statusText(
				"A constant source cannot be normalized. Choose a varying signal.",
				true,
			);
			return;
		}
		statusText("Source only. Normalize to replace the draft waveform.");
		candidate = wave;
		updateReplay();
		use.disabled = false;
	}

	function readSource(): Source | undefined {
		switch (source.value) {
			case "formula":
				return {
					name: "Formula",
					samples: formula(input("expression").value),
				};
			case "noise": {
				const seed = numeric("seed");
				return { name: `Noise · seed ${seed}`, samples: noise(seed) };
			}
			case "multitone":
				return {
					name: "Multitone",
					samples: multitone(field<HTMLTextAreaElement>("tones").value),
				};
			case "modulation": {
				const am = mode.value === "AM";
				const name = am ? "AM" : "FM";
				return {
					name,
					samples: modulation(
						name,
						numeric("carrier"),
						numeric("mod-cycles"),
						numeric(am ? "depth" : "deviation"),
					),
				};
			}
			case "chirp": {
				const log = field<HTMLSelectElement>("sweep").value === "log";
				return {
					name: log ? "Logarithmic chirp" : "Linear chirp",
					samples: chirp(numeric("chirp-start"), numeric("chirp-end"), log),
				};
			}
			case "pulse":
				return pulsePattern(
					numeric("slots"),
					numeric("pulse-index"),
					field<HTMLSelectElement>("fault").value,
				);
			case "uart":
				return uartPattern(
					input("uart-bytes").value,
					numeric("uart-bits"),
					field<HTMLSelectElement>("uart-stop").value === "low",
				);
			case "csv":
				if (csv)
					return "frame" in csv ? channelSource(csv.frame, csvChannel) : csv;
				statusText(csvMessage, csvError);
				break;
			case "capture":
				if (selected)
					return channelSource(
						selected.frame,
						captureChannel,
						selected.start,
						selected.end,
					);
				statusText("Read the current selection to inspect its samples.");
				break;
		}
	}

	function refresh() {
		candidate = undefined;
		use.disabled = true;
		stats.hidden = true;
		field("uart-rate").textContent = "";
		field("pulse-rate").textContent = "";
		statusText();
		for (const panel of panels)
			panel.hidden = source.value !== panel.dataset.source;
		depth.hidden = mode.value !== "AM";
		deviation.hidden = !depth.hidden;
		try {
			const wave = readSource();
			if (wave) inspect(wave);
		} catch (error) {
			statusText(errorText(error), true);
		}
	}

	csvFile.onchange = async () => {
		const request = ++fileRequest;
		const file = csvFile.files?.[0];
		csv = undefined;
		csvError = false;
		csvMessage = file
			? "Reading CSV…"
			: "Choose a CSV file to inspect its samples.";
		csvChannelField.hidden = true;
		if (source.value === "csv") refresh();
		if (!file) return;
		try {
			if (file.size > maxCsvBytes)
				throw new Error("Choose a CSV file no larger than 4 MiB.");
			const text = await file.text();
			if (request !== fileRequest) return;
			csv = csvSource(text, file.name);
			const frame = "frame" in csv ? csv.frame : undefined;
			setChannels(csvChannel, frame);
			csvChannelField.hidden = !frame;
		} catch (error) {
			if (request !== fileRequest) return;
			csvMessage = errorText(error);
			csvError = true;
		}
		if (source.value === "csv") refresh();
	};

	field<HTMLButtonElement>("read-capture").onclick = () => {
		selected = capture();
		setChannels(captureChannel, selected?.frame);
		captureChannelField.hidden = !selected;
		refresh();
		if (!selected)
			statusText(
				"Stop acquisition and select a region before reading it.",
				true,
			);
	};

	use.onclick = () => {
		if (!candidate) return;
		if (selected && source.value === "capture") {
			const current = capture();
			if (
				!current ||
				current.frame !== selected.frame ||
				current.start !== selected.start ||
				current.end !== selected.end
			) {
				selected = undefined;
				captureChannelField.hidden = true;
				refresh();
				statusText(
					"The stopped selection changed. Read the current selection again.",
					true,
				);
				return;
			}
		}
		let wave: WaveTable;
		try {
			wave = prepareWave(candidate.name, candidate.samples);
		} catch (error) {
			statusText(errorText(error), true);
			return;
		}
		accept(wave);
		statusText(
			"The Generator draft now uses this table. Output has not changed.",
		);
	};

	root.addEventListener("input", (event) => {
		if (event.target !== csvFile) refresh();
	});
	refresh();
	return updateReplay;
}
