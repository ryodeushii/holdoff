import "./analysis.css";
import { axisZoom, tickDigits } from "./axis-zoom.ts";
import { decodedCsv, overlapsRegion } from "./decode.ts";
import { decodeChannel } from "./decode-channel.ts";
import { type TimelineRow, timeline, timelineCsv } from "./decode-timeline.ts";
import { decoderPair } from "./decoder-pair.ts";
import type { DecoderConfig, DecoderView } from "./decoder-view.ts";
import { NOISE_WINDOW } from "./noise.ts";
import { createNoisePanel } from "./noise-panel.ts";
import { spiClockEvidence, spiRoleGuidance } from "./protocol.ts";
import { spectrogram } from "./spectrogram.ts";
import {
	type FftWindow,
	fftWindows,
	type Spectrum,
	spectrum,
	spectrumBandPower,
	spectrumNoise,
} from "./spectrum.ts";
import {
	decibels,
	harmonicCsv,
	harmonicRows,
	readoutValues,
	type SpectrumGate,
	spectrumBinAt,
	spectrumCsv,
} from "./spectrum-report.ts";
import { quantity } from "./units.ts";
import { type Waterfall, waterfall, waterfallSizes } from "./waterfall.ts";

const MAX_ROWS = 128;
const FFT_LEFT = 43;
const FFT_RIGHT = 12;
const FFT_TOP = 14;
const FFT_BOTTOM = 23;
const number = (value: number, precision = 4) =>
	Number(value.toPrecision(precision)).toString();
const hz = (value: number, precision = 4) =>
	value >= 1e6
		? `${number(value / 1e6, precision)} MHz`
		: value >= 1000
			? `${number(value / 1000, precision)} kHz`
			: `${number(value, precision)} Hz`;
const time = (us: number) =>
	us >= 1e6
		? `${number(us / 1e6, 8)} s`
		: us >= 1000
			? `${number(us / 1000, 8)} ms`
			: `${number(us, 8)} µs`;
const dbv = (volts: number) => 20 * Math.log10(volts);

function drawSpectrum(
	canvas: HTMLCanvasElement,
	result: Spectrum,
	color: string,
	view: { first: number; span: number },
) {
	const width = canvas.clientWidth;
	const height = canvas.clientHeight;
	if (width < 135 || height < 68) return;
	const ctx = canvas.getContext("2d");
	if (!ctx || !result.peak) return;
	const dpr = devicePixelRatio;
	const pixelWidth = Math.round(width * dpr);
	const pixelHeight = Math.round(height * dpr);
	if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
	if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, width, height);
	const style = getComputedStyle(canvas);
	const ink = style.getPropertyValue("--muted").trim();
	const edge = style.getPropertyValue("--edge").trim();
	const trace = style.getPropertyValue(color).trim();
	const left = FFT_LEFT;
	const right = width - FFT_RIGHT;
	const top = FFT_TOP;
	const bottom = height - FFT_BOTTOM;
	const dbCeiling = Math.ceil(dbv(result.peak.volts) / 20) * 20;
	const plotWidth = right - left;
	const plotHeight = bottom - top;
	const y = (volts: number) =>
		bottom -
		Math.max(0, Math.min(1, (dbv(volts) - dbCeiling + 80) / 80)) * plotHeight;
	const { first, span } = view;
	const xTicks = width >= 480 ? 4 : 2;
	const firstHz = first * result.binHz;
	const tickHz = (span * result.binHz) / xTicks;
	const digits = tickDigits(firstHz, firstHz + tickHz * xTicks, xTicks);

	ctx.font = `11px ${style.getPropertyValue("--mono")}`;
	ctx.lineWidth = 1;
	ctx.strokeStyle = edge;
	ctx.fillStyle = ink;
	ctx.beginPath();
	ctx.textAlign = "right";
	ctx.textBaseline = "middle";
	for (let i = 0; i <= 4; ++i) {
		const line = top + (plotHeight * i) / 4;
		ctx.moveTo(left, line);
		ctx.lineTo(right, line);
		ctx.fillText(String(dbCeiling - 20 * i), left - 6, line);
	}
	ctx.textBaseline = "top";
	for (let i = 0; i <= xTicks; ++i) {
		const tick = left + (plotWidth * i) / xTicks;
		ctx.moveTo(tick, top);
		ctx.lineTo(tick, bottom);
		ctx.textAlign = i === 0 ? "left" : i === xTicks ? "right" : "center";
		ctx.fillText(hz(firstHz + tickHz * i, digits), tick, bottom + 7);
	}
	ctx.stroke();

	ctx.strokeStyle = trace;
	ctx.beginPath();
	if (span <= plotWidth) {
		ctx.moveTo(left, y(result.volts[first]));
		for (let i = 1; i <= span; ++i)
			ctx.lineTo(left + (plotWidth * i) / span, y(result.volts[first + i]));
	} else {
		// Envelopes retain narrow peaks even when several FFT bins share a pixel.
		for (let px = 0; px < plotWidth; ++px) {
			const start = first + Math.floor((px * (span + 1)) / plotWidth);
			const end = first + Math.floor(((px + 1) * (span + 1)) / plotWidth);
			let lo = Infinity;
			let hi = 0;
			for (let i = start; i < end; ++i) {
				lo = Math.min(lo, result.volts[i]);
				hi = Math.max(hi, result.volts[i]);
			}
			const x = left + px + 0.5;
			ctx.moveTo(x, y(lo) + 0.5);
			ctx.lineTo(x, y(hi) - 0.5);
		}
	}
	ctx.stroke();
	const peak = (result.peak.hz / result.binHz - first) / span;
	if (peak < 0 || peak > 1) return;
	ctx.fillStyle = trace;
	ctx.beginPath();
	ctx.arc(left + plotWidth * peak, y(result.peak.volts), 3, 0, 2 * Math.PI);
	ctx.fill();
}

function optionList(items: [string, string][], value: string) {
	const select = document.createElement("select");
	for (const [label, key] of items) select.add(new Option(label, key));
	select.value = value;
	return select;
}

function numeric(value: string) {
	const input = document.createElement("input");
	input.type = "number";
	input.step = "any";
	input.value = value;
	return input;
}

function field(
	parent: HTMLElement,
	label: string,
	input: HTMLInputElement | HTMLSelectElement,
) {
	const wrapper = document.createElement("label");
	wrapper.className = "signal-field";
	wrapper.append(label, input);
	parent.append(wrapper);
}

interface Frame {
	data: Float64Array[];
	labels: string[];
	us: number;
	start: number;
	end: number;
}

export function createAnalysis(
	root: HTMLElement,
	select: (start: number, end: number) => void,
) {
	root.innerHTML = `<div class="signal-analysis">
		<div class="signal-toolbar">
			<div class="signal-mode"></div>
			<div class="signal-fields" data-fields="fft"></div>
			<div class="signal-fields" data-fields="uart" hidden></div>
			<div class="signal-fields" data-fields="i2c" hidden></div>
			<div class="signal-fields" data-fields="spi" hidden></div>
			<div class="signal-fields" data-fields="bus" hidden></div>
			<div class="signal-fields" data-fields="search" hidden>
				<label class="signal-field">Find events<input type="search" placeholder="ID, data…" /></label>
				<button type="button" class="signal-action">All rows CSV</button>
				<output class="signal-export-status"></output>
			</div>
		</div>
		<details class="spi-guide" hidden>
			<summary>SPI setup and clock evidence</summary>
			<p class="spi-roles"></p>
			<p class="spi-clock"></p>
			<p>For a new capture, trigger on CS assertion (falling for active low, rising for active high). Leave pre-trigger space to see idle SCLK. Choose mode 0/1 for idle low or 2/3 for idle high. Modes 0/2 sample on the first edge, 1/3 on the second. Verify the mode and bit order against the peripheral’s data sheet.</p>
		</details>
		<div class="signal-summary">
			<div class="signal-summary-text" hidden></div>
			<div class="signal-fft-readouts" hidden>
				<dl class="signal-readouts signal-spectrum-diagnostics" aria-label="FFT measurements" tabindex="0" hidden>
					<div><dt>Peak frequency</dt><dd></dd></div>
					<div><dt>Peak amplitude</dt><dd></dd></div>
					<div><dt>THD</dt><dd></dd></div>
					<div><dt>Outside-lobe RMS</dt><dd></dd></div>
					<div><dt>Lobe/outside</dt><dd></dd></div>
				</dl>
				<p class="signal-readout-note" data-thd-note hidden></p>
				<p class="signal-readout-note" data-lobe-note hidden></p>
				<dl class="signal-readouts signal-acquisition" aria-label="FFT acquisition" tabindex="0">
					<div><dt>Gate</dt><dd></dd></div>
					<div><dt>Range start</dt><dd></dd></div>
					<div><dt>Range end</dt><dd></dd></div>
					<div><dt>Window</dt><dd></dd></div>
					<div><dt>Samples</dt><dd></dd></div>
					<div><dt>Bin width</dt><dd></dd></div>
					<div><dt>Resolution (1/T)</dt><dd></dd></div>
					<div><dt>Nyquist</dt><dd></dd></div>
					<div><dt>Plot scale</dt><dd></dd></div>
					<div><dt>DC</dt><dd></dd></div>
				</dl>
				<p class="signal-readout-note" data-coverage-note hidden></p>
			</div>
		</div>
		<div class="signal-noise-panel" hidden></div>
 		<div class="signal-spectrum-plot" hidden>
 			<canvas class="signal-spectrum" role="img" tabindex="0" aria-label="Signal amplitude in dBV versus frequency"></canvas>
 			<div class="signal-frequency-guides" aria-hidden="true" hidden>
 				<span hidden>M1</span><span hidden>M2</span>
 			</div>
 		</div>
 		<section class="signal-frequency" aria-label="Frequency markers" hidden>
 			<div class="signal-fields">
 				<label class="signal-field">Marker<select><option value="0">M1</option><option value="1">M2</option></select></label>
 				<label class="signal-field">Target (Hz)<input type="number" min="0" step="any" placeholder="Unset"></label>
 				<button type="button" class="signal-action">Clear markers</button>
				<div class="signal-zoom" role="group" aria-label="Frequency zoom">
					<button type="button" class="signal-action" aria-label="Zoom out">−</button>
					<button type="button" class="signal-action" aria-label="Zoom in">+</button>
					<button type="button" class="signal-action">Full span</button>
				</div>
 			</div>
 			<p class="signal-inspection-summary">Click the plot or enter a frequency to read the nearest bin. ↑/↓ step by one bin. Scroll or pinch to zoom the frequency axis; drag to pan.</p>
			<dl class="signal-readouts signal-frequency-readings" aria-label="Marker readings" tabindex="0">
				<div><dt>M1 frequency</dt><dd></dd></div>
				<div><dt>M1 amplitude</dt><dd></dd></div>
				<div><dt>M2 frequency</dt><dd></dd></div>
				<div><dt>M2 amplitude</dt><dd></dd></div>
				<div><dt>Δf</dt><dd></dd></div>
			</dl>
			<div class="signal-band-power" role="group" aria-label="Marker band readings" tabindex="0">
				<dl class="signal-readouts" aria-label="Marker band power" hidden>
					<div><dt>Band power</dt><dd></dd></div>
					<div><dt>Band RMS</dt><dd></dd></div>
				</dl>
				<p class="signal-readout-note"></p>
			</div>
			<details class="signal-inspection signal-noise">
				<summary>Noise and spectral density</summary>
				<div class="signal-fields">
					<label class="signal-field">Include<select name="noise-mode"><option value="all">All AC bins</option><option value="residual">Exclude peak and harmonics</option></select></label>
					<button type="button" class="signal-action">Export spectrum CSV</button>
				</div>
				<div class="signal-density" role="group" aria-label="Noise and density readings" tabindex="0">
					<dl class="signal-readouts" aria-label="Noise and density readings" hidden>
						<div><dt>Band</dt><dd></dd></div>
						<div><dt>RMS</dt><dd></dd></div>
						<div><dt>Amplitude density</dt><dd></dd></div>
						<div><dt>Retained bandwidth</dt><dd></dd></div>
						<div><dt>Retained bins</dt><dd></dd></div>
						<div><dt>Excluded bins</dt><dd></dd></div>
						<div><dt>ENBW</dt><dd></dd></div>
					</dl>
					<p class="signal-readout-note" hidden></p>
				</div>
				<p class="signal-inspection-summary">One marker measures a single bin. Two set the band. Exclusion removes the main lobes of the dominant peak and its resolved harmonics. Other tones, distortion and leakage can remain. CSV includes all bins.</p>
			</details>
 		</section>
 		<details class="signal-inspection signal-harmonics" hidden>
 			<summary>Harmonics</summary>
 			<div class="signal-inspection-heading">
 				<p class="signal-inspection-summary"></p>
 				<button type="button" class="signal-action">Export harmonics CSV</button>
 			</div>
 			<div class="signal-inspection-scroll" role="region" aria-label="Measured harmonics" tabindex="0">
 				<table>
 					<thead><tr><th scope="col">Order</th><th scope="col">Frequency</th><th scope="col">Peak amplitude</th><th scope="col">dBc</th></tr></thead>
 					<tbody></tbody>
 				</table>
 			</div>
 		</details>
		<div class="decoder-nav" hidden>
			<button class="signal-action" type="button" data-prev-event>Previous</button>
			<button class="signal-action" type="button" data-next-event>Next</button>
			<button class="signal-action" type="button" data-locate-event>Find selection</button>
			<span></span>
			<button class="signal-action" type="button" data-prev-page>Earlier</button>
			<button class="signal-action" type="button" data-next-page>Later</button>
		</div>
		<div class="signal-events" hidden>
			<div class="signal-results-heading" aria-hidden="true"><span>Record time</span><span>Decoder</span><span>Event</span><span>Value</span></div>
			<div class="signal-results" role="group" aria-label="Decoded events; choose an event to select it in the waveform"></div>
		</div>
		<p class="signal-inspection-hint" hidden></p>
		<section class="signal-inspection signal-bits" aria-label="Bit inspection" hidden>
			<div class="signal-inspection-heading">
				<h3 tabindex="-1"></h3>
				<button type="button" class="signal-back">Back to event</button>
				<button type="button" class="signal-byte-range">Select byte range</button>
			</div>
			<p class="signal-inspection-summary"></p>
			<div class="signal-inspection-scroll" role="region" aria-label="Sample decisions" tabindex="0">
				<table>
					<thead><tr></tr></thead>
					<tbody></tbody>
				</table>
			</div>
		</section>
		<p class="signal-empty">Waiting for a capture.</p>
	</div>`;
	function element<T extends HTMLElement = HTMLElement>(selector: string) {
		const match = root.querySelector<T>(selector);
		if (!match) throw new Error(`Missing analysis element: ${selector}`);
		return match;
	}
	const toolbar = element(".signal-toolbar");
	const fftFields = element('[data-fields="fft"]');
	const uartFields = element('[data-fields="uart"]');
	const i2cFields = element('[data-fields="i2c"]');
	const spiFields = element('[data-fields="spi"]');
	const mode = optionList(
		[
			["FFT", "fft"],
			["Noise", "noise"],
			["Waterfall", "waterfall"],
			["PWM", "pwm"],
			["Manchester", "manchester"],
			["1-Wire", "onewire"],
			["LIN", "lin"],
			["Classic CAN", "can"],
			["UART", "uart"],
			["I²C", "i2c"],
			["SPI", "spi"],
		],
		"fft",
	);
	field(element(".signal-mode"), "Analysis", mode);
	const mappings: {
		input: HTMLSelectElement;
		initial: number;
		optional: boolean;
	}[] = [];
	function channel(
		parent: HTMLElement,
		name: string,
		initial: number,
		optional = false,
	) {
		const input = document.createElement("select");
		field(parent, name, input);
		mappings.push({ input, initial, optional });
		return input;
	}
	const source = channel(fftFields, "Channel", 0);
	const taper = optionList(
		Object.entries(fftWindows).map(([key, title]) => [title, key]),
		"hann",
	);
	field(fftFields, "Window", taper);
	const block = optionList(
		waterfallSizes.map((n) => [String(n), String(n)]),
		"256",
	);
	field(fftFields, "Samples / slice", block);
	const bus = element('[data-fields="bus"]');
	const wire = channel(bus, "Input", 0);
	const threshold = numeric("1");
	threshold.title = "In the input trace's units.";
	field(bus, "Threshold", threshold);
	const rate = numeric("19200");
	field(bus, "Bit/s", rate);
	const polarity = optionList(
		[
			["High", "high"],
			["Low", "low"],
		],
		"high",
	);
	field(bus, "Active", polarity);
	const dominant = optionList(
		[
			["Low", "low"],
			["High", "high"],
		],
		"low",
	);
	field(bus, "Dominant", dominant);
	const direction = optionList(
		[
			["Rising", "rise"],
			["Falling", "fall"],
		],
		"rise",
	);
	field(bus, "One bit", direction);
	const alignment = optionList(
		[
			["Auto", "auto"],
			["Mid-bit", "mid"],
		],
		"auto",
	);
	field(bus, "First edge", alignment);
	const bytes = optionList(
		Array.from({ length: 8 }, (_, i) => [String(i + 1), String(i + 1)]),
		"8",
	);
	field(bus, "Data bytes", bytes);
	const checksum = optionList(
		[
			["Enhanced", "enhanced"],
			["Classic", "classic"],
		],
		"enhanced",
	);
	field(bus, "Checksum", checksum);
	const visibility = new Map<HTMLElement, string[]>([
		[rate, ["can", "lin", "manchester"]],
		[polarity, ["pwm"]],
		[dominant, ["can"]],
		[direction, ["manchester"]],
		[alignment, ["manchester"]],
		[bytes, ["lin"]],
		[checksum, ["lin"]],
	]);
	const searchFields = element('[data-fields="search"]');
	const filter = element<HTMLInputElement>('[type="search"]');
	const csv = element<HTMLButtonElement>('[data-fields="search"] button');
	const exportStatus = element<HTMLOutputElement>(".signal-export-status");
	let names = { A: "", B: "" };
	let selection: { start: number; end: number } | undefined;
	let units: string[] = [];
	function downloadCsv(text: string, name: string) {
		const link = document.createElement("a");
		link.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
		link.download = `hantek-${name}.csv`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
	}
	function updateExportScope() {
		const label = selection ? "Range CSV" : "All rows CSV";
		if (!csv.title || csv.textContent !== label) {
			csv.textContent = label;
			csv.title = selection
				? "Export matching events that overlap the selection, even outside the visible range."
				: "Export all matching events in the record.";
		}
		if (exportStatus.value) exportStatus.value = "";
	}
	csv.onclick = () => {
		if (!frame || !rows.length) return;
		const text = names.B
			? timelineCsv(rows, frame.us, names, selection)
			: decodedCsv(rows, frame.us, selection);
		exportStatus.value = text
			? ""
			: selection
				? "No matching events in the selection."
				: "No matching events in the record.";
		if (text)
			downloadCsv(
				text,
				`${names.B ? "timeline" : mode.value}${selection ? "-selection" : ""}`,
			);
	};
	const uart = channel(uartFields, "RX", 0);
	const baud = numeric("115200");
	baud.min = "1";
	baud.step = "1";
	field(uartFields, "Baud", baud);
	const uartThreshold = numeric("1.65");
	uartThreshold.title = "In the RX trace's units.";
	field(uartFields, "Threshold", uartThreshold);
	const uartSync = optionList(
		[
			["First edge", "edge"],
			["After idle ≥10 bits", "idle"],
		],
		"edge",
	);
	uartSync.title =
		"A capture can start in a data byte. Wait for 10 high bit times before decoding each uninterrupted segment. Earlier bytes are omitted.";
	field(uartFields, "Start", uartSync);
	const scl = channel(i2cFields, "SCL", 0);
	const sda = channel(i2cFields, "SDA", 1);
	const i2cThreshold = numeric("1.65");
	i2cThreshold.title = "Applied in each input trace's units.";
	field(i2cFields, "Threshold", i2cThreshold);
	const sclk = channel(spiFields, "SCLK", 0);
	const mosi = channel(spiFields, "MOSI", 1, true);
	const miso = channel(spiFields, "MISO", -1, true);
	const cs = channel(spiFields, "CS", -1, true);
	const spiMode = optionList(
		[
			["0", "0"],
			["1", "1"],
			["2", "2"],
			["3", "3"],
		],
		"0",
	);
	field(spiFields, "Mode", spiMode);
	const spiOrder = optionList(
		[
			["MSB first", "msb"],
			["LSB first", "lsb"],
		],
		"msb",
	);
	field(spiFields, "Order", spiOrder);
	const spiCs = optionList(
		[
			["Active low", "low"],
			["Active high", "high"],
		],
		"low",
	);
	field(spiFields, "CS polarity", spiCs);
	const spiThreshold = numeric("1.65");
	spiThreshold.title = "Applied in each input trace's units.";
	field(spiFields, "Threshold", spiThreshold);
	filter.maxLength = 4096;
	const controls: Record<string, HTMLSelectElement | HTMLInputElement> = {
		uart,
		baud,
		uartThreshold,
		uartSync,
		scl,
		sda,
		i2cThreshold,
		sclk,
		mosi,
		miso,
		cs,
		spiMode,
		spiOrder,
		spiCs,
		spiThreshold,
		wire,
		threshold,
		rate,
		polarity,
		dominant,
		direction,
		alignment,
		bytes,
		checksum,
	};
	let pending: DecoderView | undefined;
	const pair = decoderPair(
		toolbar,
		mode,
		controls,
		filter,
		resetTimeline,
		(slot, start) =>
			openEvent(
				rows.findIndex((row) => row.slot === slot && row.start === start),
				true,
			),
	);
	pair.can.bindRate(
		() => ({
			signal: frame?.data[frame.labels.indexOf(wire.value)],
			us: frame?.us ?? 0,
			level: threshold.valueAsNumber,
			high: dominant.value === "high",
		}),
		rate,
	);
	function decoder(visible: boolean): DecoderView | undefined {
		if (pending) return { ...pending, visible };
		return labels ? pair.snapshot(visible) : undefined;
	}

	const summary = element(".signal-summary");
	const summaryText = element(".signal-summary-text");
	const fftReadouts = element(".signal-fft-readouts");
	const fftAcquisition = readoutValues(element(".signal-acquisition"));
	const diagnostics = element(".signal-spectrum-diagnostics");
	const fftMeasurements = readoutValues(diagnostics);
	const thdNote = element("[data-thd-note]");
	const lobeNote = element("[data-lobe-note]");
	const coverageNote = element("[data-coverage-note]");
	const empty = element(".signal-empty");
	const noiseRoot = element(".signal-noise-panel");
	const displayHz = (value: number, digits = 4) =>
		quantity(value, "Hz", { digits });
	const noisePanel = createNoisePanel(
		noiseRoot,
		{ number, hz: displayHz, time: (value) => quantity(value, "µs") },
		downloadCsv,
	);
	const canvas = element<HTMLCanvasElement>(".signal-spectrum");
	const plot = element(".signal-spectrum-plot");
	const guides = element(".signal-frequency-guides");
	guides.style.inset = `${FFT_TOP + 1}px ${FFT_RIGHT + 1}px ${FFT_BOTTOM + 1}px ${FFT_LEFT + 1}px`;
	const frequency = element(".signal-frequency");
	const markerKey = element<HTMLSelectElement>(".signal-frequency select");
	const markerHz = element<HTMLInputElement>(".signal-frequency input");
	const clearMarkers = element<HTMLButtonElement>(
		".signal-frequency > .signal-fields > button",
	);
	const [zoomOut, zoomIn, fullSpan] = root.querySelectorAll<HTMLButtonElement>(
		".signal-zoom button",
	);
	const markerReadings = readoutValues(element(".signal-frequency-readings"));
	const bandPower = element(".signal-band-power dl");
	const setBandPower = readoutValues(bandPower);
	const bandPowerNote = element(".signal-band-power p");
	const noise = element<HTMLDetailsElement>(".signal-noise");
	const density = element(".signal-density dl");
	const setDensity = readoutValues(density);
	const densityNote = element(".signal-density p");
	const noiseMode = element<HTMLSelectElement>("[name=noise-mode]");
	element<HTMLButtonElement>(".signal-noise button").onclick = () => {
		if (chart && fftGate) downloadCsv(spectrumCsv(chart, fftGate), "spectrum");
	};
	noise.ontoggle = () => refreshMarkers();
	noiseMode.onchange = () => refreshMarkers();
	const markers: [number?, number?] = [];
	const harmonicsPanel = element<HTMLDetailsElement>(".signal-harmonics");
	const harmonicQuality = element(".signal-harmonics p");
	const harmonicBody = element<HTMLTableSectionElement>(
		".signal-harmonics tbody",
	);
	const harmonicExport = element<HTMLButtonElement>(".signal-harmonics button");
	const events = element(".signal-events");
	const results = element(".signal-results");
	const inspectionHint = element(".signal-inspection-hint");
	const inspectionPanel = element(".signal-bits");
	const inspectionTitle = element(".signal-bits h3");
	const inspectionSummary = element(".signal-bits .signal-inspection-summary");
	const inspectionHead = element(".signal-bits thead tr");
	const inspectionBody = element(".signal-bits tbody");
	const byteRange = element<HTMLButtonElement>(".signal-byte-range");
	element(".signal-back").onclick = () => {
		const button = results.children[inspected - offset] as HTMLButtonElement;
		button.focus();
		button.scrollIntoView({ block: "center" });
	};
	const nav = element(".decoder-nav");
	const [prevEvent, nextEvent, locate, prevPage, nextPage] =
		nav.querySelectorAll("button");
	const pageLabel = element(".decoder-nav span");
	const spiGuide = element<HTMLDetailsElement>(".spi-guide");
	const spiRoles = element(".spi-roles");
	const spiClock = element(".spi-clock");
	spiGuide.ontoggle = () => {
		if (spiGuide.open && mode.value === "spi") render();
	};
	type Channel = {
		config: DecoderConfig;
		output: ReturnType<typeof decodeChannel>;
	};
	let primary: Channel | undefined, secondary: Channel | undefined;
	let inspected = -1,
		offset = 0;
	let chart: Spectrum | undefined;
	let fftGate: SpectrumGate | undefined;
	let fftSignal: Float64Array | undefined;
	let color = "--c3";
	let frame: Frame | undefined;
	let rows: TimelineRow[] = [];
	let labels: string[] | undefined;

	const axis = axisZoom(canvas, {
		active: () => !!chart?.peak && !guides.hidden,
		area: () => guides.getBoundingClientRect(),
		changed: showView,
		focus: zoomAnchor,
	});
	let fall: { result: Waterfall; window: FftWindow; us: number } | undefined;
	const fallAxis = axisZoom(
		canvas,
		{
			active: () => !!fall,
			area: () => canvas.getBoundingClientRect(),
			changed: showWaterfall,
		},
		{ vertical: true },
	);
	function showWaterfall() {
		if (!fall) return;
		const { result, window, us } = fall;
		const { first, span } = fallAxis.view;
		spectrogram(canvas, result, fallAxis.view);
		// A zoomed waterfall takes vertical drags to pan; at full span they scroll the panel.
		canvas.classList.toggle("signal-spectrum-zoomed", !fallAxis.full());
		const digits = tickDigits(first, first + span, 1);
		status(
			`${fftWindows[window]} · ${result.valid}/${result.slices.length} slices → ${time(result.start * us)}–${time(result.end * us)} · ↑ ${hz(first * result.binHz, digits)}–${hz((first + span) * result.binHz, digits)} · −80 to 0 dB relative to peak · gaps blank · scroll or pinch to zoom frequency`,
		);
	}
	const repaint = () => {
		if (chart?.peak && !plot.hidden)
			drawSpectrum(canvas, chart, color, axis.view);
	};
	const observer = new ResizeObserver(repaint);
	observer.observe(canvas);

	const activeMarker = () => (markerKey.value === "1" ? 1 : 0);
	const nyquistHz = (result: Spectrum) =>
		result.binHz * (result.volts.length - 1);
	function placeGuides() {
		if (!chart) return;
		for (const i of [0, 1]) {
			const guide = guides.children[i] as HTMLElement;
			const bin = spectrumBinAt(chart, markers[i]);
			const at = bin
				? (bin.hz / chart.binHz - axis.view.first) / axis.view.span
				: -1;
			guide.hidden = at < 0 || at > 1;
			guide.style.left = `${100 * at}%`;
		}
	}
	function showView() {
		placeGuides();
		zoomOut.disabled = fullSpan.disabled = axis.full();
		zoomIn.disabled = axis.closest();
		repaint();
	}
	/** The bin the zoom buttons and keys centre on: the active marker, or the peak while that marker is unset. */
	function zoomAnchor() {
		const hz = markers[activeMarker()] ?? chart?.peak?.hz;
		return chart && hz !== undefined ? hz / chart.binHz : undefined;
	}
	zoomOut.onclick = () => axis.zoom(2);
	zoomIn.onclick = () => axis.zoom(0.5);
	fullSpan.onclick = axis.reset;
	function syncMarkerInput() {
		markerHz.value = String(markers[activeMarker()] ?? "");
	}
	function note(target: HTMLElement, message: string) {
		target.hidden = !message;
		if (target.textContent !== message) target.textContent = message;
	}
	function refreshMarkers(updateInput = false) {
		if (!chart?.peak || !fftGate) return;
		const max = nyquistHz(chart);
		markerHz.max = String(max);
		if (updateInput || document.activeElement !== markerHz) syncMarkerInput();
		clearMarkers.disabled =
			markers[0] === undefined && markers[1] === undefined;
		const first = spectrumBinAt(chart, markers[0]);
		const second = spectrumBinAt(chart, markers[1]);
		const { unit } = fftGate;
		const values: string[] = [];
		placeGuides();
		for (const [i, bin] of [first, second].entries()) {
			if (bin) {
				values.push(
					displayHz(bin.hz),
					bin.hz ? `${quantity(bin.amplitude, unit)} peak` : "DC removed",
				);
			} else
				values.push(
					markers[i] === undefined ? "Unset" : "Outside FFT range",
					"—",
				);
		}
		values.push(
			first && second ? displayHz(Math.abs(second.hz - first.hz)) : "—",
		);
		markerReadings(...values);

		if (noise.open) {
			const full = markers[0] === undefined && markers[1] === undefined;
			const a = full ? 0 : markers[0] === undefined ? second?.hz : first?.hz,
				b = full ? max : markers[1] === undefined ? first?.hz : second?.hz;
			let message = "";
			if (a === undefined || b === undefined) {
				message =
					"A marker is outside the FFT range. Move it or clear both markers.";
			} else if (a === 0 && b === 0) {
				message = "DC was removed. Select an AC bin.";
			} else {
				const result = spectrumNoise(
					chart,
					Math.round(a / chart.binHz),
					Math.round(b / chart.binHz),
					noiseMode.value === "residual",
				);
				if (result) {
					const band = full
						? "Full AC band"
						: a === b
							? displayHz(a)
							: `${displayHz(Math.min(a, b))} – ${displayHz(Math.max(a, b))}`;
					setDensity(
						band,
						`${quantity(result.rms, unit)} RMS`,
						quantity(result.density, `${unit}/√Hz`),
						displayHz(result.bandwidthHz),
						String(result.bins),
						String(result.excluded),
						displayHz(chart.enbwBins * chart.binHz),
					);
				} else
					message =
						"No usable bins after exclusion. Widen the band or include all AC bins.";
			}
			density.hidden = !!message;
			note(densityNote, message);
		}
		const power =
			first && second
				? spectrumBandPower(
						chart,
						Math.round(first.hz / chart.binHz),
						Math.round(second.hz / chart.binHz),
					)
				: undefined;
		bandPower.hidden = power === undefined;
		if (power === undefined) {
			note(
				bandPowerNote,
				first && second
					? "Band power and RMS: choose two different bins."
					: "Band power and RMS: set M1 and M2 within the FFT range.",
			);
		} else {
			const powerUnit = unit.length === 1 ? `${unit}²` : `(${unit})²`;
			setBandPower(
				`≈ ${quantity(power, powerUnit)}`,
				`≈ ${quantity(Math.sqrt(power), unit)} RMS`,
			);
			note(bandPowerNote, "Both marker bins included; DC removed.");
		}
	}
	function setMarker(value: number | undefined) {
		markers[activeMarker()] = value;
		const bin = chart && spectrumBinAt(chart, value);
		if (chart && bin) axis.reveal(bin.hz / chart.binHz);
		refreshMarkers(true);
	}
	markerKey.onchange = syncMarkerInput;
	markerHz.onchange = () => {
		if (markerHz.validity.badInput || !markerHz.validity.valid) {
			markerHz.reportValidity();
			return;
		}
		setMarker(markerHz.value === "" ? undefined : markerHz.valueAsNumber);
	};
	markerHz.onkeydown = (event) => {
		if (!chart?.peak || (event.key !== "ArrowUp" && event.key !== "ArrowDown"))
			return;
		event.preventDefault();
		const max = nyquistHz(chart);
		const target = Math.min(max, markers[activeMarker()] ?? 0);
		const bin = Math.round(target / chart.binHz);
		const step = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1);
		setMarker(Math.max(0, Math.min(max, (bin + step) * chart.binHz)));
	};
	clearMarkers.onclick = () => {
		markers.length = 0;
		refreshMarkers(true);
	};
	canvas.onclick = (event) => {
		if (!chart?.peak || guides.hidden || axis.panned()) return;
		const { left, right, top, bottom, width } = guides.getBoundingClientRect();
		if (
			event.clientX < left ||
			event.clientX > right ||
			event.clientY < top ||
			event.clientY > bottom
		)
			return;
		const { first, span } = axis.view;
		const bin = spectrumBinAt(
			chart,
			(first + ((event.clientX - left) / width) * span) * chart.binHz,
		);
		if (bin) setMarker(bin.hz);
	};

	function renderHarmonics() {
		if (!harmonicsPanel.open || harmonicsPanel.hidden || !chart || !fftGate)
			return;
		const { unit } = fftGate;
		const limit =
			chart.harmonicLimit === "resolution"
				? "The gate is too short to separate H1 from its harmonics."
				: chart.harmonicLimit === "nyquist"
					? "Higher orders are too close to or above Nyquist."
					: "Harmonic estimates stop at H10.";
		harmonicQuality.textContent = `H1 is the dominant peak. Amplitudes are estimated at its multiples, not independent peak detections. Leakage and noise can contribute. Window main-lobe half-width ≈ ${displayHz(chart.mainLobeHalfWidthHz)}. ${limit}`;
		harmonicBody.replaceChildren(
			...harmonicRows(chart).map(({ order, frequencyHz, amplitude, dbc }) => {
				const row = document.createElement("tr");
				const label = document.createElement("th");
				label.scope = "row";
				label.textContent = `H${order}`;
				row.append(label);
				row.insertCell().textContent = displayHz(frequencyHz);
				row.insertCell().textContent = `${quantity(amplitude, unit)} peak`;
				row.insertCell().textContent = decibels(dbc, "");
				return row;
			}),
		);
	}
	harmonicsPanel.ontoggle = renderHarmonics;
	harmonicExport.onclick = () => {
		if (chart?.peak && fftGate)
			downloadCsv(harmonicCsv(chart, fftGate), "harmonics");
	};

	function status(info: string, message = "") {
		fftReadouts.hidden = true;
		note(summaryText, info);
		note(empty, message);
	}

	function renderFftReadouts(
		result: Spectrum | undefined,
		gate: SpectrumGate,
		dbUnit: string,
	) {
		note(summaryText, "");
		fftReadouts.hidden = false;
		const { us, unit, start, end, window } = gate;
		const at = (index: number) =>
			Number.isFinite(us) && us > 0
				? quantity(index * us, "µs", { resolution: us })
				: "—";
		fftAcquisition(
			gate.gate,
			at(start),
			at(end),
			fftWindows[window],
			result ? String(result.end - result.start) : "—",
			result ? displayHz(result.binHz) : "—",
			result ? displayHz(result.resolutionHz) : "—",
			result ? displayHz(nyquistHz(result)) : "—",
			`${dbUnit} (peak)`,
			"Removed",
		);
		note(
			coverageNote,
			result && (result.start !== start || result.end !== end)
				? `Used ${at(result.start)} – ${at(result.end)} only (gaps or sample limit).`
				: "",
		);
		diagnostics.hidden = !result?.peak;
		if (!result?.peak) {
			note(thdNote, "");
			note(lobeNote, "");
			return;
		}
		const { peak, thd, harmonics, harmonicLimit, peakLobe: lobe } = result;
		const ratio = lobe ? dbv(lobe.rms) - dbv(lobe.outsideRms) : NaN;
		fftMeasurements(
			displayHz(peak.hz),
			`${quantity(peak.volts, unit)} peak`,
			thd === undefined
				? "Unavailable"
				: `≈ ${quantity(thd * 100, "%", { digits: 3 })}`,
			lobe ? `≈ ${quantity(lobe.outsideRms, unit)} RMS` : "Unavailable",
			lobe
				? `${ratio === Infinity ? "" : "≈ "}${decibels(ratio)}`
				: "Unavailable",
		);
		note(
			thdNote,
			thd !== undefined
				? `THD includes H2–H${harmonics}.`
				: harmonicLimit === "resolution"
					? "THD unavailable: the gate is too short to separate H1 from its harmonics."
					: "THD unavailable: the harmonics are too close to or above Nyquist.",
		);
		note(
			lobeNote,
			lobe
				? `Outside-lobe RMS excludes ±${displayHz(result.mainLobeHalfWidthHz)} around the peak. It includes distortion and leakage.`
				: "Peak-lobe diagnostics unavailable: the lobe reaches DC or Nyquist.",
		);
	}

	function markCurrent(button: Element, current: boolean) {
		if (current === button.hasAttribute("aria-current")) return;
		if (current) button.setAttribute("aria-current", "true");
		else button.removeAttribute("aria-current");
	}

	function highlight() {
		for (let i = 0; i < results.children.length; i++) {
			const button = results.children[i];
			const active = overlapsRegion(rows[offset + i], selection);
			if (button.classList.contains("selected") !== active)
				button.classList.toggle("selected", active);
			markCurrent(button, offset + i === inspected);
		}
		locate.disabled = !selection;
		if (inspectionPanel.hidden) return;
		for (const button of inspectionBody.querySelectorAll<HTMLButtonElement>(
			"button[data-sample]",
		)) {
			const index = Number(button.dataset.sample);
			markCurrent(
				button,
				selection?.start === index && selection.end === index + 1,
			);
		}
	}
	function renderInspection(row?: TimelineRow) {
		const channel = row?.slot === "B" ? secondary : primary;
		const detail = row && channel?.output.inspect?.(row);
		inspectionPanel.hidden = !detail;
		inspectionHint.hidden =
			!inspectionHint.textContent || !!detail || events.hidden;
		if (!detail || !row || !frame || !channel) return;
		const { us, labels } = frame;
		const protocol = names[row.slot];
		inspectionTitle.textContent = `${row.slot} · ${protocol}${row.kind === protocol || row.can ? "" : ` · ${row.kind}`} · ${row.detail}`;
		byteRange.title = `Select ${time(row.start * us)} to ${time(row.end * us)} in the waveform`;
		byteRange.onclick = () => select(row.start, row.end);
		const { threshold, samplesPerBit, edge, roles, bits } = detail;
		const channels = roles.map((role) => {
			const index = labels.indexOf(
				channel.config.settings[
					role === "RX" ? "uart" : role === "CAN" ? "wire" : role.toLowerCase()
				],
			);
			return {
				name: `${role} (${labels[index]})`,
				unit: units[index] ?? "V",
			};
		});
		const unit = channels[0].unit;
		const thresholdUnit = channels.every((channel) => channel.unit === unit)
			? ` ${unit}`
			: " in each channel's units";
		const can = channel.config.mode === "can";
		byteRange.textContent = can ? "Select frame range" : "Select byte range";
		inspectionSummary.textContent = can
			? `Threshold ${number(threshold, 8)}${thresholdUnit} · Dominant ${channel.config.settings.dominant} = 0 · 75% sample point · ${number(samplesPerBit)} samples/bit`
			: `Threshold ${number(threshold, 8)}${thresholdUnit} (at or above is 1) · ` +
				(edge
					? `${edge === "rising" ? "Rising" : "Falling"} ${roles[0] === "SCL" ? "SCL" : "SCLK"} edges · ≈${number(samplesPerBit)} samples/bit (mean edge interval)`
					: `Center samples · ${number(samplesPerBit)} samples/bit (configured)`);
		const header = (text: string) => {
			const cell = document.createElement("th");
			cell.scope = "col";
			cell.textContent = text;
			return cell;
		};
		inspectionHead.replaceChildren(
			header("Bit"),
			header("Sample time"),
			...channels.map(({ name }) => header(`${name} → logic`)),
		);
		inspectionBody.replaceChildren(
			...bits.map(({ label, index, readings }) => {
				const line = document.createElement("tr");
				const bit = document.createElement("th");
				bit.scope = "row";
				bit.textContent = label;
				const stamp = time(index * us);
				const sample = document.createElement("td");
				const button = document.createElement("button");
				button.type = "button";
				button.dataset.sample = String(index);
				button.textContent = stamp;
				button.setAttribute(
					"aria-label",
					`Select ${label} sample at ${stamp} in the waveform`,
				);
				sample.append(button);
				line.append(bit, sample);
				for (const [i, { value, logic }] of readings.entries()) {
					line.insertCell().textContent = `${number(value, 8)} ${channels[i].unit} → ${logic}`;
				}
				return line;
			}),
		);
	}
	function renderRows() {
		if (!frame) return;
		const { us } = frame;
		const count = Math.min(rows.length - offset, MAX_ROWS);
		nav.hidden = events.hidden = !count;
		pageLabel.textContent = `${offset + 1}–${offset + count} of ${rows.length}`;
		prevPage.hidden = nextPage.hidden = rows.length <= MAX_ROWS;
		prevPage.disabled = !offset;
		nextPage.disabled = offset + count >= rows.length;
		while (results.children.length > count) results.lastElementChild?.remove();
		for (let i = 0; i < count; ++i) {
			const { start, end, kind, detail, slot } = rows[offset + i];
			let button = results.children.item(i) as HTMLButtonElement | null;
			if (!button) {
				button = document.createElement("button");
				button.type = "button";
				button.dataset.event = String(i);
				button.append(
					document.createElement("span"),
					document.createElement("span"),
					document.createElement("span"),
					document.createElement("span"),
				);
				results.append(button);
			}
			const stamp = time(start * us);
			const hint = `Select ${stamp} to ${time(end * us)} in the waveform`;
			if (button.title !== hint) button.title = hint;
			if (button.children[0].textContent !== stamp)
				button.children[0].textContent = stamp;
			const decoderName = `${slot} · ${names[slot]}`;
			if (button.dataset.slot !== slot) button.dataset.slot = slot;
			if (button.children[1].textContent !== decoderName)
				button.children[1].textContent = decoderName;
			if (button.children[2].textContent !== kind)
				button.children[2].textContent = kind;
			if (button.children[3].textContent !== detail)
				button.children[3].textContent = detail;
		}
		renderInspection(rows[inspected]);
		highlight();
	}

	function openEvent(index: number, focus: boolean) {
		const row = rows[index];
		if (!row) return;
		inspected = index;
		offset = Math.floor(index / MAX_ROWS) * MAX_ROWS;
		renderRows();
		select(row.start, row.end);
		const button = results.children[index - offset] as HTMLButtonElement;
		button.scrollIntoView({ block: "nearest" });
		if (focus && !inspectionPanel.hidden) inspectionTitle.focus();
	}
	function changePage(step: number) {
		offset += MAX_ROWS * step;
		inspected = -1;
		renderRows();
		events.scrollTop = 0;
	}
	prevPage.onclick = () => changePage(-1);
	nextPage.onclick = () => changePage(1);
	prevEvent.onclick = () =>
		openEvent(inspected <= 0 ? rows.length - 1 : inspected - 1, false);
	nextEvent.onclick = () => openEvent((inspected + 1) % rows.length, false);
	locate.onclick = () => {
		const index =
			inspected >= 0 && overlapsRegion(rows[inspected], selection)
				? inspected
				: rows.findIndex((row) => overlapsRegion(row, selection));
		if (index < 0) {
			exportStatus.value = "No matching event overlaps this selection.";
			return;
		}
		openEvent(index, true);
	};
	function resetTimeline() {
		inspected = -1;
		offset = 0;
		events.scrollTop = 0;
		render();
	}

	function render() {
		const kind = mode.value;
		const waterfallMode = kind === "waterfall";
		const noiseView = kind === "noise";
		const spectral = kind === "fft" || noiseView || waterfallMode;
		if (!frame) return;
		const setup = pair.update(spectral);
		spiGuide.hidden = kind !== "spi";
		nav.hidden = true;
		inspectionPanel.hidden = true;
		inspectionHint.hidden = true;
		fftFields.hidden = !spectral;
		if (taper.parentElement) taper.parentElement.hidden = noiseView;
		if (block.parentElement) block.parentElement.hidden = !waterfallMode;
		for (const group of [uartFields, i2cFields, spiFields])
			group.hidden = group.dataset.fields !== kind;
		searchFields.hidden = spectral;
		bus.hidden = spectral || ["uart", "i2c", "spi"].includes(kind);
		csv.disabled = true;
		updateExportScope();
		for (const [input, modes] of visibility) {
			if (input.parentElement)
				input.parentElement.hidden = !modes.includes(kind);
		}
		spiCs.disabled = !cs.value;
		const { data, labels, us, start, end } = frame;
		summary.classList.toggle("signal-fft-summary", kind === "fft" || noiseView);
		if (!noiseView) noisePanel.clear();
		if (!waterfallMode) {
			fall = undefined;
			canvas.classList.remove("signal-spectrum-zoomed");
		}
		if (kind !== "fft") {
			chart = fftGate = fftSignal = undefined;
			plot.hidden =
				guides.hidden =
				frequency.hidden =
				harmonicsPanel.hidden =
					true;
		}
		const traceIndex = (input: HTMLSelectElement) =>
			labels.indexOf(input.value);
		const samples = (input: HTMLSelectElement) => {
			const index = traceIndex(input);
			return index < 0 ? undefined : data[index];
		};
		if (spectral) {
			primary = secondary = undefined;
			rows = [];
			events.hidden = true;
			const signal = samples(source);
			if (noiseView) {
				const channel = source.value;
				const unit = units[traceIndex(source)] ?? "V";
				const gate = selection ? "Selection" : "Visible range";
				const from = selection?.start ?? start;
				const to = selection?.end ?? end;
				noisePanel.update(signal, {
					channel,
					unit,
					window: NOISE_WINDOW,
					gate,
					start: from,
					end: to,
					us,
				});
				const interval =
					Number.isFinite(us) && us > 0
						? ` ${time(from * us)}–${time(to * us)}`
						: "";
				status(
					`${gate}${interval} · ${channel || "No channel"} · Analysis trace`,
					signal ? "" : "Choose a captured input channel.",
				);
				return;
			}
			const window = taper.value as FftWindow;
			if (waterfallMode) {
				const result =
					signal &&
					waterfall(signal, start, end, us, Number(block.value), window);
				plot.hidden = !result?.peakVolts;
				canvas.setAttribute(
					"aria-label",
					"Time slices from left to right, frequency increasing upwards",
				);
				if (!result?.peakVolts) {
					fall = undefined;
					status(
						"Waterfall",
						!signal
							? "Choose a captured input channel."
							: "Choose a shorter slice or a longer interval with AC content.",
					);
					return;
				}
				// Zoom survives new frames with the same slice size and sample rate.
				if (
					result.size !== fall?.result.size ||
					result.binHz !== fall.result.binHz
				)
					fallAxis.fit(result.size / 2);
				fall = { result, window, us };
				showWaterfall();
				return;
			}
			const channel = source.value;
			const unit = units[traceIndex(source)] ?? "V";
			const dbUnit = unit === "V" ? "dBV" : `dB re 1 ${unit}`;
			const gate = selection ? "Selection" : "Visible range";
			const from = selection?.start ?? start;
			const to = selection?.end ?? end;
			const sameFft =
				signal === fftSignal &&
				fftGate?.us === us &&
				fftGate.start === from &&
				fftGate.end === to &&
				fftGate.window === window;
			if (
				sameFft &&
				fftGate?.channel === channel &&
				fftGate.unit === unit &&
				fftGate.gate === gate
			)
				return;
			if (!sameFft) {
				const previous = chart;
				chart = signal && spectrum(signal, from, to, us, window);
				// Zoom survives new frames on the same bin grid, so a live spectrum stays where it was put.
				if (
					chart &&
					(chart.binHz !== previous?.binHz ||
						chart.volts.length !== previous.volts.length)
				)
					axis.fit(chart.volts.length - 1);
			}
			fftSignal = signal;
			fftGate = { channel, unit, window, gate, start: from, end: to, us };
			canvas.setAttribute(
				"aria-label",
				`Signal amplitude in ${dbUnit} versus frequency`,
			);
			plot.hidden =
				guides.hidden =
				frequency.hidden =
				harmonicsPanel.hidden =
					!chart?.peak;
			renderFftReadouts(chart, fftGate, dbUnit);
			if (!chart?.peak) {
				const sampleHz = 1e6 / us;
				note(
					empty,
					chart
						? "No AC component detected."
						: !signal
							? "Choose a captured input channel."
							: Number.isFinite(sampleHz) && sampleHz > 0
								? "FFT needs at least 16 contiguous samples in the gate."
								: "The capture has no valid sample interval.",
				);
				return;
			}
			note(empty, "");
			color = channel === "CH4" ? "--c4" : "--c3";
			refreshMarkers();
			renderHarmonics();
			showView();
			return;
		}

		if (!setup) return;
		if (kind === "spi" && spiGuide.open) {
			const clock = samples(sclk),
				chip = samples(cs),
				level = spiThreshold.valueAsNumber;
			spiRoles.textContent = spiRoleGuidance({
				sclk: sclk.value,
				mosi: mosi.value,
				miso: miso.value,
				cs: cs.value,
			}).join(" ");
			const evidence =
				clock && (!cs.value || chip) && clock !== chip && Number.isFinite(level)
					? spiClockEvidence(clock, start, end, level, us, {
							cs: chip,
							csActiveHigh: spiCs.value === "high",
							mode: Number(spiMode.value),
						})
					: undefined;
			spiClock.textContent = evidence
				? `Visible SCLK · ≈${hz(evidence.hz)} · ${evidence.edge} edges · ${evidence.intervals} intervals of ${evidence.minSamples}–${evidence.maxSamples} samples (${number(evidence.samplesPerBit)} samples/bit) · ${evidence.omittedIntervals} omitted (pauses or other rates). ${evidence.sparse ? "Sparse sampling: capture faster before trusting this estimate." : "Estimate only. No settings changed."}`
				: "No recurring clock interval resolved. Check SCLK, CS, threshold and visible range.";
		}
		const { first, second, filter: fields, valid } = setup;
		names = setup.labels;
		function decode(config: DecoderConfig, cached?: Channel): Channel {
			if (
				cached &&
				cached.config.mode === config.mode &&
				Object.keys(config.settings).every(
					(key) => cached.config.settings[key] === config.settings[key],
				)
			)
				return cached;
			return { config, output: decodeChannel(config, { data, labels, us }) };
		}
		primary = decode(first, primary);
		secondary = second ? decode(second, secondary) : undefined;
		const left = primary.output,
			right = secondary?.output;
		pair.can.traffic(
			first.mode === "can" ? left.rows : undefined,
			second?.mode === "can" ? right?.rows : undefined,
			us,
		);
		rows = valid
			? timeline(left.rows, right?.rows ?? [], us, filter.value, fields)
			: [];
		csv.disabled = !rows.length;
		const description = right
			? `A · ${left.error ?? left.info} | B · ${right.error ?? right.info}`
			: (left.error ?? left.info);
		status(
			`${description} · Full record`,
			!valid
				? fields.can
					? "Check CAN ID width, hex byte, position and positive interval. A position needs a byte."
					: "Enter an I²C address from 0 to 1023, decimal or 0x hex."
				: rows.length
					? ""
					: "No matching events in this record.",
		);
		inspectionHint.textContent = right
			? left.inspect || right.inspect
				? "Select a UART, I²C or SPI byte or a CAN frame to inspect the sampled bits."
				: ""
			: (left.hint ?? "");
		renderRows();
	}

	toolbar.addEventListener("input", resetTimeline);
	results.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const button =
			event.target.closest<HTMLButtonElement>("button[data-event]");
		if (button) openEvent(offset + Number(button.dataset.event), true);
	});
	inspectionBody.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const button = event.target.closest<HTMLButtonElement>(
			"button[data-sample]",
		);
		if (!button) return;
		const index = Number(button.dataset.sample);
		select(index, index + 1);
	});

	return {
		decoder,
		restore(saved?: DecoderView) {
			pending = saved;
			events.scrollTop = 0;
			inspected = -1;
			offset = 0;
		},
		update(
			data: Float64Array[],
			channelLabels: string[],
			us: number,
			start: number,
			end: number,
			region?: { start: number; end: number },
			channelUnits: string[] = [],
		) {
			const gateChanged =
				selection?.start !== region?.start || selection?.end !== region?.end;
			selection = region;
			const unitsChanged = units !== channelUnits;
			units = channelUnits;
			const sameSamples =
				frame?.us === us &&
				frame.data.length === data.length &&
				frame.data.every((buffer, i) => buffer === data[i]);
			if (!sameSamples) {
				inspected = -1;
				offset = 0;
				primary = secondary = undefined;
			}
			if (
				pending ||
				!labels ||
				labels.length !== channelLabels.length ||
				labels.some((label, i) => label !== channelLabels[i])
			) {
				primary = secondary = undefined;
				const restored = new Map<HTMLElement, string>();
				if (pending) {
					pair.restore(pending);
					uartSync.value = "edge";
					for (const [name, value] of Object.entries(pending.settings)) {
						const field = controls[name];
						restored.set(field, value);
						field.value = value;
					}
					pending = undefined;
				}
				for (const { input, initial, optional } of mappings) {
					const initialLabel =
						channelLabels[initial] ??
						(optional ? "" : (channelLabels[0] ?? ""));
					const current =
						restored.get(input) ?? (labels ? input.value : initialLabel);
					input.replaceChildren();
					if (optional) input.add(new Option("Off", ""));
					for (const label of channelLabels)
						input.add(new Option(label, label));
					if (current && !channelLabels.includes(current)) {
						const missing = new Option(`${current} (not captured)`, current);
						missing.disabled = true;
						input.add(missing);
					}
					input.value = current;
				}
				labels = channelLabels.slice();
			} else if (
				frame &&
				!unitsChanged &&
				sameSamples &&
				frame.start === start &&
				frame.end === end &&
				(!gateChanged || (mode.value !== "fft" && mode.value !== "noise"))
			) {
				if (gateChanged) updateExportScope();
				if (!events.hidden) highlight();
				return;
			}
			// Retain the immutable sample buffers, not the caller's mutable channel list.
			frame = { data: data.slice(), labels, us, start, end };
			render();
		},
	};
}
