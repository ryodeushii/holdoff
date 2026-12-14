import "./analysis.css";
import { type Decoded, decodeI2c, decodeSpi, decodeUart } from "./decode.ts";
import { type Spectrum, spectrum } from "./spectrum.ts";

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
		</div>
		<div class="signal-summary"></div>
		<canvas class="signal-spectrum" role="img" aria-label="Signal amplitude in dBV versus frequency" hidden></canvas>
		<div class="signal-events" hidden>
			<div class="signal-results-heading" aria-hidden="true"><span>Record time</span><span>Event</span><span>Value</span></div>
			<div class="signal-results" role="group" aria-label="Decoded events; choose an event to select it in the waveform"></div>
		</div>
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

	function renderRows(decoded: Decoded[], us: number, info: string) {
		const count = Math.min(decoded.length, MAX_ROWS);
		rows = decoded;
		status(
			`${info} · ${decoded.length > MAX_ROWS ? `First ${MAX_ROWS} events shown; zoom in for more` : `${count} ${count === 1 ? "event" : "events"}`}`,
			count ? "" : "No complete events found in the visible range.",
		);
		events.hidden = !count;
		while (results.children.length > count) results.lastElementChild?.remove();
		for (let i = 0; i < count; ++i) {
			const { start, end, kind, detail } = decoded[i];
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
	}

	function render() {
		for (const group of [fftFields, uartFields, i2cFields, spiFields])
			group.hidden = group.dataset.fields !== mode.value;
		spiCs.disabled = !cs.value;
		if (!frame) return;
		const { data, labels, us, start, end } = frame;
		if (mode.value !== "fft") {
			chart = undefined;
			canvas.hidden = true;
		}
		const samples = (input: HTMLSelectElement) =>
			input.value ? data[Number(input.value)] : undefined;
		if (mode.value === "fft") {
			events.hidden = true;
			const signal = samples(source);
			chart = signal && spectrum(signal, start, end, us);
			canvas.hidden = !chart?.peak;
			if (!chart) {
				status(
					"Hann · DC removed",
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
			const limits = `Hann · DC removed · ${chart.end - chart.start} samples${coverage}`;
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
				`Peak ${hz(peak.hz)} · ${number(peak.volts)} Vpk · ${distortion} · dBV (peak) · ${limits}`,
			);
			color = labels[Number(source.value)] === "CH4" ? "--c4" : "--c3";
			repaint();
			return;
		}

		function unavailable(info: string, message: string) {
			events.hidden = true;
			status(info, message);
		}
		const limit = MAX_ROWS + 1;
		if (!Number.isFinite(us) || us <= 0) {
			unavailable(
				"Software decode",
				"The capture has no valid sample interval.",
			);
		} else if (mode.value === "uart") {
			const info = "UART · 8N1, non-inverted";
			const rx = samples(uart);
			const period = 1e6 / baud.valueAsNumber / us;
			if (
				!rx ||
				!Number.isFinite(uartThreshold.valueAsNumber) ||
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
				renderRows(
					decodeUart(
						rx,
						start,
						end,
						uartThreshold.valueAsNumber,
						period,
						limit,
					),
					us,
					info,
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
			const signals = [clock, tx, rx, chip].filter(Boolean);
			const info = `SPI · 8-bit${chip ? "" : " · No CS: align at first clock edge after each gap"}`;
			if (
				!clock ||
				(!tx && !rx) ||
				new Set(signals).size !== signals.length ||
				!Number.isFinite(spiThreshold.valueAsNumber)
			) {
				unavailable(
					info,
					"Choose SCLK and at least one data line on distinct channels, then enter a voltage threshold.",
				);
			} else {
				renderRows(
					decodeSpi(
						clock,
						start,
						end,
						spiThreshold.valueAsNumber,
						{
							mosi: tx,
							miso: rx,
							cs: chip,
							csActiveHigh: spiCs.value === "high",
							mode: Number(spiMode.value),
							lsb: spiOrder.value === "lsb",
						},
						limit,
					),
					us,
					info,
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
		if (row) select(row.start, row.end);
	});

	return {
		update(
			data: Float64Array[],
			channelLabels: string[],
			us: number,
			start: number,
			end: number,
		) {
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
				frame.us === us &&
				frame.start === start &&
				frame.end === end &&
				frame.data.length === data.length &&
				frame.data.every((buffer, i) => buffer === data[i])
			) {
				return;
			}
			// Retain the immutable sample buffers, not the caller's mutable channel list.
			frame = { data: data.slice(), labels, us, start, end };
			render();
		},
	};
}
