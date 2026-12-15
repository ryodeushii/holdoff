import "./analysis.css";
import {
	type Decoded,
	decodedCsv,
	decodeI2c,
	decodeSpi,
	decodeUart,
	matchesDecoded,
	overlapsRegion,
} from "./decode.ts";
import {
	type BitInspection,
	decodeCan,
	decodeLin,
	decodeManchester,
	decodeOneWire,
	decodePwm,
	inspectSpi,
	inspectUart,
} from "./protocol.ts";
import { spectrogram } from "./spectrogram.ts";
import {
	type FftWindow,
	fftWindows,
	type Spectrum,
	spectrum,
} from "./spectrum.ts";
import { waterfall, waterfallSizes } from "./waterfall.ts";

const MAX_ROWS = 512;
const number = (value: number, precision = 4) =>
	Number(value.toPrecision(precision)).toString();
const hz = (value: number) =>
	value >= 1e6
		? `${number(value / 1e6)} MHz`
		: value >= 1000
			? `${number(value / 1000)} kHz`
			: `${number(value)} Hz`;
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
	const left = 43;
	const right = width - 12;
	const top = 14;
	const bottom = height - 23;
	const dbCeiling = Math.ceil(dbv(result.peak.volts) / 20) * 20;
	const plotWidth = right - left;
	const plotHeight = bottom - top;
	const y = (volts: number) =>
		bottom -
		Math.max(0, Math.min(1, (dbv(volts) - dbCeiling + 80) / 80)) * plotHeight;
	const last = result.volts.length - 1;
	const nyquistHz = result.binHz * last;
	const xTicks = width >= 480 ? 4 : 2;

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
		ctx.fillText(hz((nyquistHz * i) / xTicks), tick, bottom + 7);
	}
	ctx.stroke();

	ctx.strokeStyle = trace;
	ctx.beginPath();
	if (last <= plotWidth) {
		ctx.moveTo(left, y(result.volts[0]));
		for (let i = 1; i <= last; ++i)
			ctx.lineTo(left + (plotWidth * i) / last, y(result.volts[i]));
	} else {
		// Envelopes retain narrow peaks even when several FFT bins share a pixel.
		for (let px = 0; px < plotWidth; ++px) {
			const start = Math.floor((px * (last + 1)) / plotWidth);
			const end = Math.floor(((px + 1) * (last + 1)) / plotWidth);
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
	ctx.fillStyle = trace;
	ctx.beginPath();
	ctx.arc(
		left + (plotWidth * result.peak.hz) / nyquistHz,
		y(result.peak.volts),
		3,
		0,
		2 * Math.PI,
	);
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
				<label class="signal-field">Find events<input type="search" placeholder="ID, data…" /></label><button type="button">Export CSV</button>
			</div>
		</div>
		<div class="signal-summary"></div>
		<canvas class="signal-spectrum" role="img" aria-label="Signal amplitude in dBV versus frequency" hidden></canvas>
		<div class="signal-events" hidden>
			<div class="signal-results-heading" aria-hidden="true"><span>Record time</span><span>Event</span><span>Value</span></div>
			<div class="signal-results" role="group" aria-label="Decoded events; choose an event to select it in the waveform"></div>
		</div>
		<p class="signal-inspection-hint" hidden></p>
		<section class="signal-inspection" aria-label="Bit inspection" hidden>
			<div class="signal-inspection-heading">
				<h3 tabindex="-1"></h3>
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
	field(bus, "Threshold (V)", threshold);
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
	let selection: { start: number; end: number } | undefined;
	let units: string[] = [];
	csv.onclick = () => {
		if (!frame || !rows.length) return;
		const link = document.createElement("a");
		link.href = URL.createObjectURL(
			new Blob([decodedCsv(rows, frame.us)], { type: "text/csv" }),
		);
		link.download = `hantek-${mode.value}.csv`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
	};
	const uart = channel(uartFields, "RX", 0);
	const baud = numeric("115200");
	baud.min = "1";
	baud.step = "1";
	field(uartFields, "Baud", baud);
	const uartThreshold = numeric("1.65");
	field(uartFields, "Threshold (V)", uartThreshold);
	const scl = channel(i2cFields, "SCL", 0);
	const sda = channel(i2cFields, "SDA", 1);
	const i2cThreshold = numeric("1.65");
	field(i2cFields, "Threshold (V)", i2cThreshold);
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
	field(spiFields, "Threshold (V)", spiThreshold);

	const summary = element(".signal-summary");
	const empty = element(".signal-empty");
	const canvas = element<HTMLCanvasElement>(".signal-spectrum");
	const events = element(".signal-events");
	const results = element(".signal-results");
	const inspectionHint = element(".signal-inspection-hint");
	const inspectionPanel = element(".signal-inspection");
	const inspectionTitle = element(".signal-inspection h3");
	const inspectionSummary = element(".signal-inspection-summary");
	const inspectionHead = element(".signal-inspection thead tr");
	const inspectionBody = element(".signal-inspection tbody");
	const byteRange = element<HTMLButtonElement>(".signal-byte-range");
	const roleInput = { RX: uart, SCLK: sclk, MOSI: mosi, MISO: miso, CS: cs };
	let inspect: ((row: Decoded) => BitInspection | undefined) | undefined;
	let inspected: { start: number; kind: string } | undefined;
	let chart: Spectrum | undefined;
	let color = "--c3";
	let frame: Frame | undefined;
	let rows: Decoded[] = [];
	let labels: string[] | undefined;

	const repaint = () => {
		if (chart && !canvas.hidden) drawSpectrum(canvas, chart, color);
	};
	const observer = new ResizeObserver(repaint);
	observer.observe(canvas);

	function status(info: string, message = "") {
		if (summary.textContent !== info) summary.textContent = info;
		empty.hidden = !message;
		if (empty.textContent !== message) empty.textContent = message;
	}

	function markCurrent(button: Element, current: boolean) {
		if (current === button.hasAttribute("aria-current")) return;
		if (current) button.setAttribute("aria-current", "true");
		else button.removeAttribute("aria-current");
	}

	function highlight() {
		for (let i = 0; i < results.children.length; i++) {
			const button = results.children[i];
			const active = overlapsRegion(rows[i], selection);
			if (button.classList.contains("selected") !== active)
				button.classList.toggle("selected", active);
			markCurrent(button, !!inspect && rows[i].start === inspected?.start);
		}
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
	function renderInspection(row?: Decoded) {
		const detail = row && inspect?.(row);
		inspectionPanel.hidden = !detail;
		inspectionHint.hidden = !inspect || !!detail || events.hidden;
		if (!detail || !row || !frame) return;
		const { us, labels } = frame;
		inspectionTitle.textContent = `${row.kind} · ${row.detail}`;
		byteRange.title = `Select ${time(row.start * us)} to ${time(row.end * us)} in the waveform`;
		byteRange.onclick = () => select(row.start, row.end);
		const { threshold, samplesPerBit, edge, roles, bits } = detail;
		const channels = roles.map((role) => {
			const index = Number(roleInput[role].value);
			return {
				name: `${role} (${labels[index]})`,
				unit: units[index] ?? "V",
			};
		});
		const unit = channels[0].unit;
		const thresholdUnit = channels.every((channel) => channel.unit === unit)
			? ` ${unit}`
			: " in each channel's units";
		inspectionSummary.textContent =
			`Threshold ${number(threshold, 8)}${thresholdUnit} (at or above is 1) · ` +
			(edge
				? `${edge === "rising" ? "Rising" : "Falling"} SCLK edges · ≈${number(samplesPerBit)} samples/bit (mean edge interval)`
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
	function renderRows(
		decoded: Decoded[],
		us: number,
		info: string,
		inspection?: (row: Decoded) => BitInspection | undefined,
	) {
		inspect = inspection;
		const query = filter.value.trim();
		rows = query
			? decoded.filter((row) => matchesDecoded(row, us, query))
			: decoded;
		const count = Math.min(rows.length, MAX_ROWS);
		csv.disabled = !count;
		status(
			`${info} · ${rows.length > MAX_ROWS ? `Showing ${MAX_ROWS} of ${rows.length} · CSV includes all matches` : `${count} ${count === 1 ? "event" : "events"}`}`,
			count ? "" : "No complete events found in the visible range.",
		);
		events.hidden = !count;
		while (results.children.length > count) results.lastElementChild?.remove();
		for (let i = 0; i < count; ++i) {
			const { start, end, kind, detail } = rows[i];
			let button = results.children.item(i) as HTMLButtonElement | null;
			if (!button) {
				button = document.createElement("button");
				button.type = "button";
				button.dataset.event = String(i);
				button.append(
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
			if (button.children[1].textContent !== kind)
				button.children[1].textContent = kind;
			if (button.children[2].textContent !== detail)
				button.children[2].textContent = detail;
		}
		renderInspection(
			inspect && inspected
				? rows.find(({ start }) => start === inspected?.start)
				: undefined,
		);
		highlight();
	}

	function render() {
		const kind = mode.value;
		const waterfallMode = kind === "waterfall";
		const spectral = kind === "fft" || waterfallMode;
		if (inspected && kind.toUpperCase() !== inspected.kind)
			inspected = undefined;
		inspect = undefined;
		inspectionPanel.hidden = true;
		inspectionHint.hidden = true;
		fftFields.hidden = !spectral;
		if (block.parentElement) block.parentElement.hidden = !waterfallMode;
		for (const group of [uartFields, i2cFields, spiFields])
			group.hidden = group.dataset.fields !== kind;
		searchFields.hidden = spectral;
		bus.hidden = spectral || ["uart", "i2c", "spi"].includes(kind);
		csv.disabled = true;
		for (const [input, modes] of visibility) {
			if (input.parentElement)
				input.parentElement.hidden = !modes.includes(kind);
		}
		spiCs.disabled = !cs.value;
		if (!frame) return;
		const { data, labels, us, start, end } = frame;
		if (mode.value !== "fft") {
			chart = undefined;
			canvas.hidden = true;
		}
		const samples = (input: HTMLSelectElement) =>
			input.value ? data[Number(input.value)] : undefined;
		if (spectral) {
			events.hidden = true;
			const signal = samples(source);
			const window = taper.value as FftWindow;
			if (waterfallMode) {
				const result =
					signal &&
					waterfall(signal, start, end, us, Number(block.value), window);
				canvas.hidden = !result?.peakVolts;
				canvas.setAttribute(
					"aria-label",
					"Time slices from left to right, frequency increasing upwards",
				);
				if (!result?.peakVolts) {
					status(
						"Waterfall",
						"Choose a shorter slice or a longer interval with AC content.",
					);
					return;
				}
				spectrogram(canvas, result);
				status(
					`${fftWindows[window]} · ${result.valid}/${result.slices.length} slices → ${time(start * us)}–${time(end * us)} · ↑ 0–${hz(5e5 / us)} · −80 to 0 dB relative to peak · gaps blank`,
				);
				return;
			}
			const unit = units[Number(source.value)] ?? "V";
			const dbUnit = unit === "V" ? "dBV" : `dB re 1 ${unit}`;
			canvas.setAttribute(
				"aria-label",
				`Signal amplitude in ${dbUnit} versus frequency`,
			);
			chart = signal && spectrum(signal, start, end, us, window);
			canvas.hidden = !chart?.peak;
			if (!chart) {
				status(
					`${fftWindows[window]} · DC removed`,
					signal
						? "FFT needs at least 16 contiguous samples in the visible range."
						: "Choose a captured input channel.",
				);
				return;
			}
			const coverage =
				chart.start !== start || chart.end !== end
					? ` · ${time(chart.start * us)} to ${time(chart.end * us)}`
					: "";
			const limits = `${fftWindows[window]} · DC removed · ${chart.end - chart.start} samples${coverage}`;
			if (!chart.peak) {
				status(limits, "No AC component detected.");
				return;
			}
			const { peak, thd, harmonics } = chart;
			const distortion =
				thd === undefined
					? "THD unavailable"
					: `THD ≈ ${number(thd * 100, 3)}% (H2–H${harmonics})`;
			status(
				`Peak ${hz(peak.hz)} · ${number(peak.volts)} ${unit} peak · ${distortion} · ${dbUnit} (peak) · ${limits}`,
			);
			color = labels[Number(source.value)] === "CH4" ? "--c4" : "--c3";
			repaint();
			return;
		}

		function unavailable(info: string, message: string) {
			events.hidden = true;
			status(info, message);
		}
		const limit = end - start;
		if (!Number.isFinite(us) || us <= 0) {
			unavailable(
				"Software decode",
				"The capture has no valid sample interval.",
			);
		} else if (!bus.hidden) {
			const signal = samples(wire),
				level = threshold.valueAsNumber,
				period = 1e6 / rate.valueAsNumber / us;
			const info = mode.selectedOptions[0].text;
			if (!signal || !Number.isFinite(level))
				return unavailable(info, "Choose a signal and a voltage threshold.");
			if (kind === "pwm")
				return renderRows(
					decodePwm(
						signal,
						start,
						end,
						level,
						us,
						polarity.value === "high",
						limit,
					),
					us,
					"PWM · complete periods",
				);
			if (kind === "onewire") {
				if (us > 1)
					return unavailable(info, "Standard speed requires at least 1 MS/s.");
				return renderRows(
					decodeOneWire(signal, start, end, level, us, limit),
					us,
					"1-Wire · standard speed · reset required",
				);
			}
			if (!Number.isFinite(period) || period < 8)
				return unavailable(
					info,
					"Enter a positive bit rate with at least eight samples per bit.",
				);
			if (kind === "lin")
				return renderRows(
					decodeLin(
						signal,
						start,
						end,
						level,
						period,
						Number(bytes.value),
						checksum.value === "classic" ? "classic" : "enhanced",
						limit,
					),
					us,
					"LIN · configured frame length",
				);
			if (kind === "can")
				return renderRows(
					decodeCan(
						signal,
						start,
						end,
						level,
						period,
						dominant.value === "high",
						limit,
					),
					us,
					"Classic CAN · single input · no CAN FD",
				);
			return renderRows(
				decodeManchester(
					signal,
					start,
					end,
					level,
					period,
					direction.value === "rise",
					alignment.value === "mid",
					limit,
				),
				us,
				"Manchester · mid-bit transitions",
			);
		} else if (mode.value === "uart") {
			const info = "UART · 8N1, non-inverted";
			const rx = samples(uart);
			const level = uartThreshold.valueAsNumber;
			const period = 1e6 / baud.valueAsNumber / us;
			if (
				!rx ||
				!Number.isFinite(level) ||
				!baud.validity.valid ||
				!Number.isFinite(period)
			) {
				unavailable(
					info,
					"Choose RX and enter a positive baud rate and a voltage threshold.",
				);
			} else if (period < 4) {
				unavailable(
					info,
					"UART needs at least four samples per bit. Capture at a higher sample rate or choose a lower baud rate.",
				);
			} else {
				inspectionHint.textContent =
					"Choose a UART byte to inspect its start, data and stop samples.";
				renderRows(
					decodeUart(rx, start, end, level, period, limit),
					us,
					info,
					(row) => inspectUart(rx, row, level, period),
				);
			}
		} else if (mode.value === "i2c") {
			const info = "I²C · START, address, data and ACK/NACK";
			const clock = samples(scl);
			const line = samples(sda);
			if (
				!clock ||
				!line ||
				clock === line ||
				!Number.isFinite(i2cThreshold.valueAsNumber)
			) {
				unavailable(
					info,
					"Choose different SCL and SDA channels and enter a voltage threshold.",
				);
			} else {
				renderRows(
					decodeI2c(clock, line, start, end, i2cThreshold.valueAsNumber, limit),
					us,
					info,
				);
			}
		} else {
			const clock = samples(sclk);
			const tx = samples(mosi);
			const rx = samples(miso);
			const chip = samples(cs);
			const level = spiThreshold.valueAsNumber;
			const signals = [clock, tx, rx, chip].filter(Boolean);
			const info = `SPI · 8-bit${chip ? "" : " · No CS: align at first clock edge after each gap"}`;
			if (
				!clock ||
				(!tx && !rx) ||
				new Set(signals).size !== signals.length ||
				!Number.isFinite(level)
			) {
				unavailable(
					info,
					"Choose SCLK and at least one data line on distinct channels, then enter a voltage threshold.",
				);
			} else {
				const settings = {
					mosi: tx,
					miso: rx,
					cs: chip,
					csActiveHigh: spiCs.value === "high",
					mode: Number(spiMode.value),
					lsb: spiOrder.value === "lsb",
				};
				inspectionHint.textContent = chip
					? "Choose an SPI byte to inspect its clock edges and data samples."
					: "Choose an SPI byte to inspect its samples. Assign CS if captured to establish byte alignment.";
				renderRows(
					decodeSpi(clock, start, end, level, settings, limit),
					us,
					info,
					(row) => inspectSpi(clock, row, level, settings),
				);
			}
		}
	}

	toolbar.addEventListener("input", render);
	results.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const button =
			event.target.closest<HTMLButtonElement>("button[data-event]");
		const row = rows[Number(button?.dataset.event)];
		if (!row) return;
		if (inspect) {
			inspected = { start: row.start, kind: row.kind };
			renderInspection(row);
			if (!inspectionPanel.hidden) inspectionTitle.focus();
		}
		select(row.start, row.end);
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
		update(
			data: Float64Array[],
			channelLabels: string[],
			us: number,
			start: number,
			end: number,
			region?: { start: number; end: number },
			channelUnits: string[] = [],
		) {
			selection = region;
			const unitsChanged = units !== channelUnits;
			units = channelUnits;
			const sameSamples =
				frame?.us === us &&
				frame.data.length === data.length &&
				frame.data.every((buffer, i) => buffer === data[i]);
			if (!sameSamples) inspected = undefined;
			if (
				!labels ||
				labels.length !== channelLabels.length ||
				labels.some((label, i) => label !== channelLabels[i])
			) {
				for (const { input, initial, optional } of mappings) {
					const current = input.value
						? labels?.[Number(input.value)]
						: undefined;
					const unmapped = labels && input.value === "";
					const matched =
						current === undefined ? -1 : channelLabels.indexOf(current);
					input.replaceChildren();
					if (optional) input.add(new Option("Off", ""));
					for (const [index, label] of channelLabels.entries())
						input.add(new Option(label, String(index)));
					if (optional && unmapped) input.value = "";
					else if (matched >= 0) input.value = String(matched);
					else if (initial >= 0 && initial < channelLabels.length)
						input.value = String(initial);
					else input.value = optional || !channelLabels.length ? "" : "0";
				}
				labels = channelLabels.slice();
			} else if (
				frame &&
				!unitsChanged &&
				sameSamples &&
				frame.start === start &&
				frame.end === end
			) {
				if (!events.hidden) highlight();
				return;
			}
			// Retain the immutable sample buffers, not the caller's mutable channel list.
			frame = { data: data.slice(), labels, us, start, end };
			render();
		},
	};
}
