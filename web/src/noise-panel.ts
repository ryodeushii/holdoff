import { axisZoom, tickDigits } from "./axis-zoom.ts";
import {
	analyzeNoise,
	LAST_MAINS_HARMONIC,
	MIN_DIAGNOSTIC_SAMPLES,
	MIN_MAINS_SECONDS,
	type NoiseAssessment,
} from "./noise.ts";
import { spectrumBinPsd } from "./spectrum.ts";
import {
	decibels,
	readoutValues,
	type SpectrumGate,
	spectrumCsv,
} from "./spectrum-report.ts";
import { quantity } from "./units.ts";

const MAX_TONES = 6;
const LOW_BAND_HZ = 500;
const PLOT_LEFT = 52;
const PLOT_RIGHT = 12;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 23;

type Formatters = {
	number: (value: number, precision?: number) => string;
	hz: (value: number, precision?: number) => string;
	time: (us: number) => string;
};

/** The plot area of a noise chart in viewport pixels. */
function plotRect(canvas: HTMLCanvasElement) {
	const { left, top, width, height } = canvas.getBoundingClientRect();
	return {
		left: left + PLOT_LEFT,
		top: top + PLOT_TOP,
		width: width - PLOT_LEFT - PLOT_RIGHT,
		height: height - PLOT_TOP - PLOT_BOTTOM,
	};
}

function plotArea(canvas: HTMLCanvasElement) {
	const width = canvas.clientWidth;
	const height = canvas.clientHeight;
	const ctx = canvas.getContext("2d");
	if (!ctx || width < 130 || height < 65) return;
	const dpr = devicePixelRatio;
	const pixels = Math.round(width * dpr);
	const rows = Math.round(height * dpr);
	if (canvas.width !== pixels) canvas.width = pixels;
	if (canvas.height !== rows) canvas.height = rows;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, width, height);
	const style = getComputedStyle(canvas);
	ctx.font = `11px ${style.getPropertyValue("--mono")}`;
	ctx.fillStyle = style.getPropertyValue("--muted").trim();
	ctx.strokeStyle = style.getPropertyValue("--edge").trim();
	const left = PLOT_LEFT;
	const right = width - PLOT_RIGHT;
	const top = PLOT_TOP;
	const bottom = height - PLOT_BOTTOM;
	const grid = (
		yTick: (fraction: number) => string,
		xTick: (fraction: number) => string,
	) => {
		ctx.beginPath();
		ctx.textAlign = "right";
		ctx.textBaseline = "middle";
		for (let i = 0; i <= 2; ++i) {
			const y = top + ((bottom - top) * i) / 2;
			ctx.moveTo(left, y);
			ctx.lineTo(right, y);
			ctx.fillText(yTick(1 - i / 2), left - 6, y);
		}
		ctx.textBaseline = "top";
		const ticks = width >= 440 ? 4 : width >= 240 ? 2 : 1;
		for (let i = 0; i <= ticks; ++i) {
			const x = left + ((right - left) * i) / ticks;
			ctx.moveTo(x, top);
			ctx.lineTo(x, bottom);
			ctx.textAlign = i === 0 ? "left" : i === ticks ? "right" : "center";
			ctx.fillText(xTick(i / ticks), x, bottom + 6);
		}
		ctx.stroke();
	};
	return { ctx, left, right, top, bottom, grid, style };
}

export function createNoisePanel(
	root: HTMLElement,
	{ number, hz, time }: Formatters,
	download: (text: string, name: string) => void,
) {
	root.innerHTML = `<section class="signal-noise-evidence" aria-label="Noise evidence">
		<p class="signal-noise-kind"></p>
		<dl class="signal-noise-findings">
			<div><dt>Mains candidates</dt><dd data-mains></dd></div>
			<div><dt>Possible ADC interleave</dt><dd data-interleave></dd></div>
		</dl>
		<dl class="signal-readouts" aria-label="Noise acquisition">
			<div><dt>Finite gate samples</dt><dd></dd></div>
			<div><dt>Hann FFT samples</dt><dd></dd></div>
			<div><dt>FFT start</dt><dd></dd></div>
			<div><dt>FFT end</dt><dd></dd></div>
			<div><dt>Resolution (1/T)</dt><dd></dd></div>
			<div><dt>ENBW</dt><dd></dd></div>
			<div><dt>ASD bandwidth</dt><dd></dd></div>
		</dl>
		<p class="signal-inspection-summary" data-evidence-note></p>
	</section>
	<dl class="signal-noise-metrics" aria-label="Time-domain noise statistics">
		<div><dt>DC mean</dt><dd></dd></div>
		<div><dt>Total RMS</dt><dd></dd></div>
		<div><dt>AC RMS</dt><dd></dd></div>
		<div><dt>Full-band ASD</dt><dd></dd></div>
	</dl>
	<div class="signal-noise-plots">
		<figure>
			<figcaption>Sample histogram <span>Count</span></figcaption>
			<canvas role="img" tabindex="0" data-noise-histogram></canvas>
			<dl class="signal-readouts" aria-label="Histogram statistics">
				<div><dt>Samples</dt><dd></dd></div>
				<div><dt>Minimum</dt><dd></dd></div>
				<div><dt>Maximum</dt><dd></dd></div>
				<div><dt>Bins</dt><dd></dd></div>
				<div><dt>Bin width</dt><dd></dd></div>
			</dl>
			<p class="signal-inspection-summary" data-histogram-note></p>
		</figure>
		<figure>
			<figcaption>Power spectral density <span data-psd-unit></span></figcaption>
			<canvas role="img" tabindex="0" data-noise-psd></canvas>
			<dl class="signal-readouts" aria-label="Power spectral density settings" hidden>
				<div><dt>Window</dt><dd>Hann</dd></div>
				<div><dt>Vertical span</dt><dd>80 dB</dd></div>
				<div><dt>Bin width</dt><dd data-psd-bin-width></dd></div>
				<div><dt>DC</dt><dd>Excluded</dd></div>
			</dl>
			<p class="signal-inspection-summary" data-psd-note></p>
			<div class="signal-fields">
				<label class="signal-field" data-psd-range>PSD span<select><option value="full">Full band</option><option value="low">0–500 Hz</option><option value="custom" disabled>Custom</option></select></label>
				<button class="signal-action" type="button" data-noise-export>Export spectrum CSV</button>
			</div>
		</figure>
	</div>
	<details class="signal-inspection signal-noise-tones" hidden>
		<summary>Repeatable spectral lines <span></span></summary>
		<div class="signal-inspection-scroll" role="region" aria-label="Strongest repeatable lines" tabindex="0">
			<table><thead><tr><th scope="col">Frequency</th><th scope="col">Lobe RMS</th><th scope="col">Above nearby bins</th></tr></thead><tbody></tbody></table>
		</div>
	</details>
	<details class="signal-inspection signal-noise-method">
		<summary>Method and limits</summary>
		<p>Noise analyzes the selected display trace, including any filtering or math. DC mean, total RMS and the histogram use all finite samples in the gate. AC RMS is measured about that mean and includes tones and drift. The Hann FFT uses one uninterrupted run, capped at 65,536 samples, with DC removed. PSD is one-sided. Full-band ASD is spectral RMS divided by the square root of the retained bandwidth. It includes tones, leakage and distortion, not just instrument noise.</p>
		<p>A line must be at least 12 dB above its local background in the full FFT and 9 dB in both halves, with comparable levels. The background estimate leaves out the candidate lobe and one dominant neighboring spike. Periodic-dominant means the detected lobes contain at least half the AC power. Broadband/random-like means the power is spread and no repeatable line passed the checks; this does not establish randomness or a white spectrum.</p>
		<p>The mains check looks for a resolved fundamental within 1 Hz plus half the capture's 1/T of 50 or 60 Hz. It then checks resolved harmonics through H${LAST_MAINS_HARMONIC}. Frequencies are estimates, not confidence intervals. The ADC check looks for stable sample-phase patterns and energy at half or a quarter of the sample rate. It does not identify a converter lane or test for every gain or timing mismatch. A real tone, alias or display processing can produce similar evidence.</p>
	</details>`;
	function element<T extends HTMLElement = HTMLElement>(selector: string) {
		const node = root.querySelector<T>(selector);
		if (!node) throw new Error(`Missing noise element: ${selector}`);
		return node;
	}
	const kind = element(".signal-noise-kind");
	const mains = element("[data-mains]");
	const lanes = element("[data-interleave]");
	const evidenceNote = element("[data-evidence-note]");
	const setEvidence = readoutValues(
		element(".signal-noise-evidence .signal-readouts"),
	);
	const metrics = readoutValues(element(".signal-noise-metrics"));
	const histogram = element<HTMLCanvasElement>("[data-noise-histogram]");
	const histogramStats = element("[data-noise-histogram] + dl");
	const setHistogramStats = readoutValues(histogramStats);
	const histogramNote = element("[data-histogram-note]");
	const psdCanvas = element<HTMLCanvasElement>("[data-noise-psd]");
	const psdUnit = element("[data-psd-unit]");
	const psdStats = element("[data-noise-psd] + dl");
	const psdBinWidth = element("[data-psd-bin-width]");
	const psdNote = element("[data-psd-note]");
	const range = element("[data-psd-range]");
	const span = element<HTMLSelectElement>("[data-psd-range] select");
	const exportButton = element<HTMLButtonElement>("[data-noise-export]");
	const tones = element(".signal-noise-tones");
	const toneCount = element(".signal-noise-tones summary span");
	const toneRows = element(".signal-noise-tones tbody");
	let signal: Float64Array | undefined;
	let gate: SpectrumGate | undefined;
	let result: NoiseAssessment | undefined;
	let color = "--c3";
	// Zoom changes the plots only; statistics, findings and the CSV use every bin.
	const histogramAxis = axisZoom(histogram, {
		active: () => !!result?.stats && !histogram.hidden,
		area: () => plotRect(histogram),
		changed: drawHistogram,
	});
	const psdAxis = axisZoom(psdCanvas, {
		active: () => !!result?.periodogram && !psdCanvas.hidden,
		area: () => plotRect(psdCanvas),
		changed() {
			span.value = psdAxis.full() ? "full" : lowBand() ? "low" : "custom";
			drawPsd();
		},
	});
	/** Bins the 0–500 Hz preset shows; none when the first AC bin is already above it. */
	const lowBins = () =>
		result?.periodogram
			? Math.floor(LOW_BAND_HZ / result.periodogram.binHz)
			: 0;
	const lowBand = () =>
		!range.hidden &&
		psdAxis.view.first === 0 &&
		psdAxis.view.span === lowBins();
	function applySpan() {
		if (span.value === "low" && !range.hidden) psdAxis.set(0, lowBins());
		else psdAxis.reset();
	}

	function drawHistogram() {
		const hist = result?.stats?.histogram;
		if (!hist || histogram.hidden) return;
		const area = plotArea(histogram);
		if (!area) return;
		const { bins, min, max } = hist;
		const { first, span: shown } = histogramAxis.view;
		const { ctx, left, right, top, bottom, grid, style } = area;
		// The count axis follows the bins in view, so zooming into a tail makes it readable.
		let peak = 0;
		for (let i = 0; i < shown; ++i) peak = Math.max(peak, bins[first + i]);
		const limit = Math.max(2, peak + (peak % 2));
		const step = (max - min) / bins.length;
		const low = min + first * step;
		const high = low + shown * step;
		const digits = tickDigits(low, high, 4);
		grid(
			(fraction) => number(limit * fraction),
			(fraction) =>
				min === max
					? fraction === 0.5
						? number(min)
						: ""
					: number(low + fraction * (high - low), digits),
		);
		ctx.fillStyle = style.getPropertyValue(color).trim();
		const width =
			bins.length === 1 ? (right - left) / 12 : (right - left) / shown;
		const start = bins.length === 1 ? (left + right - width) / 2 : left;
		for (let i = 0; i < shown; ++i) {
			const count = bins[first + i];
			if (!count) continue;
			const height = Math.max(1, ((bottom - top) * count) / limit);
			ctx.fillRect(
				start + i * width,
				bottom - height,
				Math.max(1, width - 1),
				height,
			);
		}
	}

	function drawPsd() {
		const periodogram = result?.periodogram;
		if (!periodogram || psdCanvas.hidden || !gate) return;
		const { binHz } = periodogram;
		const { first, span: shown } = psdAxis.view;
		if (!shown) {
			psdCanvas.hidden = true;
			psdStats.hidden = true;
			psdNote.hidden = false;
			psdNote.textContent = `No AC bins below ${hz(LOW_BAND_HZ)}. Choose Full band or a longer gate.`;
			return;
		}
		const fromHz = first * binHz;
		const toHz = (first + shown) * binHz;
		psdCanvas.setAttribute(
			"aria-label",
			`One-sided log power density in (${gate.unit})² per hertz, frequency ${hz(fromHz)} to ${hz(toHz)}. DC removed.`,
		);
		const area = plotArea(psdCanvas);
		if (!area) return;
		const { ctx, left, right, top, bottom, grid, style } = area;
		// DC is excluded, so the trace starts at bin 1 even when the view starts at 0 Hz.
		const start = Math.max(1, first);
		const last = first + shown;
		let peak = 0;
		for (let bin = start; bin <= last; ++bin)
			peak = Math.max(peak, spectrumBinPsd(periodogram, bin));
		const ceiling = peak > 0 ? Math.ceil(Math.log10(peak)) * 10 : 0;
		const floor = ceiling - 80;
		const digits = tickDigits(fromHz, toHz, 4, 3);
		grid(
			(fraction) => String(floor + 80 * fraction),
			(fraction) => hz(fromHz + (toHz - fromHz) * fraction, digits),
		);
		const y = (power: number) =>
			bottom -
			Math.max(0, (10 * Math.log10(power) - floor) / 80) * (bottom - top);
		const x = (bin: number) => left + ((right - left) * (bin - first)) / shown;
		psdStats.hidden = !peak;
		psdNote.hidden = !!peak;
		if (!peak)
			psdNote.textContent =
				"No AC power in this span; zero has no decibel value.";
		if (!peak) return;
		ctx.strokeStyle = style.getPropertyValue(color).trim();
		ctx.beginPath();
		if (shown <= right - left) {
			ctx.moveTo(x(start), y(spectrumBinPsd(periodogram, start)));
			for (let bin = start + 1; bin <= last; ++bin)
				ctx.lineTo(x(bin), y(spectrumBinPsd(periodogram, bin)));
			if (start === last)
				ctx.lineTo(x(start) + 1, y(spectrumBinPsd(periodogram, start)));
		} else {
			// Use min/max per pixel so narrow tones survive plot downsampling.
			for (let px = left; px < right; ++px) {
				const from = Math.max(
					start,
					first + Math.ceil(((px - left) * shown) / (right - left)),
				);
				const to = Math.min(
					last,
					first + Math.ceil(((px + 1 - left) * shown) / (right - left)) - 1,
				);
				if (from > to) continue;
				let low = Infinity;
				let high = 0;
				for (let bin = from; bin <= to; ++bin) {
					const power = spectrumBinPsd(periodogram, bin);
					low = Math.min(low, power);
					high = Math.max(high, power);
				}
				ctx.moveTo(px + 0.5, y(low));
				ctx.lineTo(px + 0.5, y(high) - 0.5);
			}
		}
		ctx.stroke();
	}

	const observer = new ResizeObserver(() => {
		if (root.hidden) return;
		drawHistogram();
		drawPsd();
	});
	observer.observe(histogram);
	observer.observe(psdCanvas);
	span.onchange = () => {
		psdCanvas.hidden = !result?.periodogram;
		applySpan();
		drawPsd();
	};
	exportButton.onclick = () => {
		if (result?.periodogram && gate)
			download(spectrumCsv(result.periodogram, gate), "noise-spectrum");
	};

	function clear() {
		root.hidden = true;
		result = signal = gate = undefined;
	}

	function update(nextSignal: Float64Array | undefined, next: SpectrumGate) {
		if (!nextSignal) {
			clear();
			return;
		}
		root.hidden = false;
		const sameSignal =
			signal === nextSignal &&
			gate?.us === next.us &&
			gate.start === next.start &&
			gate.end === next.end;
		const sameTrace = gate?.channel === next.channel && gate.unit === next.unit;
		gate = next;
		let refit = false;
		if (!sameSignal) {
			const previous = result;
			result = analyzeNoise(nextSignal, next.start, next.end, next.us);
			// Zoom survives new frames that keep the same bins and resets with them.
			const bins = result?.stats?.histogram.bins.length ?? 0;
			if (bins !== (previous?.stats?.histogram.bins.length ?? 0))
				histogramAxis.fit(bins);
			const periodogram = result?.periodogram;
			const before = previous?.periodogram;
			if (
				periodogram &&
				(periodogram.binHz !== before?.binHz ||
					periodogram.volts.length !== before.volts.length)
			) {
				psdAxis.fit(periodogram.volts.length - 1);
				if (span.value === "custom") span.value = "full";
				refit = true;
			}
		} else if (sameTrace) return;
		signal = nextSignal;
		color = next.channel === "CH4" ? "--c4" : "--c3";
		if (!result) return;
		const {
			stats,
			periodogram,
			density,
			bandwidthHz,
			lineShare,
			interleave,
			lines,
		} = result;
		const { unit, start, end, us } = next;
		const rms = (value: number) => `${quantity(value, unit)} RMS`;
		const wrappedUnit = unit.length === 1 ? unit : `(${unit})`;
		metrics(
			quantity(stats?.dc ?? NaN, unit),
			quantity(stats?.rms ?? NaN, unit),
			quantity(stats?.acRms ?? NaN, unit),
			quantity(density ?? NaN, `${unit}/√Hz`),
		);
		kind.textContent = {
			insufficient: "Insufficient data for noise classification",
			"no-ac": "No AC power in the FFT run",
			inconclusive:
				"Inconclusive: power is concentrated or the two halves differ.",
			broadband: "Broadband / random-like: no repeatable line resolved.",
			mixed: `Mixed: repeatable lines contain ≈ ${quantity(lineShare * 100, "%", { digits: 2 })} of spectral power.`,
			periodic: `Periodic-dominant: repeatable lines contain ≈ ${quantity(lineShare * 100, "%", { digits: 2 })} of spectral power.`,
		}[result.kind];
		const mainsResult = result.mains;
		if (!periodogram) mains.textContent = "Unavailable without an FFT.";
		else if (mainsResult.status === "checked") {
			mains.textContent = mainsResult.families.length
				? mainsResult.families
						.map(({ nominal, lines, maxOrder }) => {
							const harmonics = lines
								.slice(1)
								.map(
									({ order, hz: freq, rms: value }) =>
										`H${order} ${hz(freq)} (${rms(value)})`,
								);
							const checked =
								maxOrder < 2
									? "No higher orders resolvable"
									: harmonics.length
										? harmonics.join(", ")
										: `No repeatable H2–H${maxOrder}`;
							return `${nominal} Hz candidate: ${hz(lines[0].hz)} (${rms(lines[0].rms)}). ${checked}${maxOrder > 1 && maxOrder < LAST_MAINS_HARMONIC ? `; search limited to H${maxOrder}` : ""}.`;
						})
						.join(" ")
				: "No repeatable 50 or 60 Hz fundamental resolved. A harmonic alone does not establish mains pickup.";
		} else if (mainsResult.status === "no-ac")
			mains.textContent = "No AC power to test.";
		else if (mainsResult.status === "bandwidth")
			mains.textContent =
				"Nyquist is too low to compare 50 Hz and 60 Hz with room for their lobes.";
		else
			mains.textContent = `Need at least ${MIN_MAINS_SECONDS} s and ${MIN_DIAGNOSTIC_SAMPLES} contiguous FFT samples. Widen the gate or use a lower sample rate with enough bandwidth to check 60 Hz.`;
		lanes.textContent = interleave.length
			? `${interleave.map(({ lanes, hz: freq, rms: value }) => `Period ${lanes} samples (${hz(freq)}, ${rms(value)})`).join("; ")}. Compare sample rates or a known DC input. This is not a hardware diagnosis.`
			: result.kind === "insufficient"
				? `Need ${MIN_DIAGNOSTIC_SAMPLES} contiguous FFT samples to check.`
				: "No stable period-2 or period-4 offset pattern resolved. Other artifacts can remain.";
		setEvidence(
			`${stats?.count ?? 0}/${end - start}`,
			periodogram ? String(periodogram.end - periodogram.start) : "—",
			periodogram ? time(periodogram.start * us) : "—",
			periodogram ? time(periodogram.end * us) : "—",
			periodogram ? hz(periodogram.resolutionHz) : "—",
			periodogram ? hz(periodogram.binHz * periodogram.enbwBins) : "—",
			periodogram ? hz(bandwidthHz ?? 0) : "—",
		);
		evidenceNote.textContent = periodogram
			? "Candidate lines do not identify their source."
			: Number.isFinite(us) && us > 0
				? "FFT needs at least 16 contiguous samples."
				: "Capture sample interval unavailable.";
		histogram.hidden = histogramStats.hidden = !stats;
		histogramNote.hidden = !!stats;
		if (stats) {
			const { min, max, width, bins } = stats.histogram;
			const low = quantity(min, unit);
			const high = quantity(max, unit);
			const binWidth = bins.length > 1 ? quantity(width, unit) : "—";
			setHistogramStats(
				String(stats.count),
				low,
				high,
				String(bins.length),
				binWidth,
			);
			histogram.setAttribute(
				"aria-label",
				`Sample histogram. ${stats.count} samples ${bins.length === 1 ? `at ${low}` : `from ${low} to ${high}. ${bins.length} bins of ${binWidth}`}. Tallest bin: ${Math.max(...bins)} samples.`,
			);
		} else histogramNote.textContent = "No finite samples in this gate.";
		psdCanvas.hidden = exportButton.disabled = !periodogram;
		psdUnit.textContent = `dB re 1 ${wrappedUnit}²/Hz`;
		range.hidden =
			!periodogram ||
			(periodogram.volts.length - 1) * periodogram.binHz <= LOW_BAND_HZ;
		if (refit) applySpan();
		if (periodogram) psdBinWidth.textContent = hz(periodogram.binHz);
		else {
			psdStats.hidden = true;
			psdNote.hidden = false;
			psdNote.textContent =
				"Not enough contiguous samples for spectral density.";
		}
		tones.hidden = !lines.length;
		toneCount.textContent =
			lines.length > MAX_TONES
				? `(strongest ${MAX_TONES} of ${lines.length})`
				: `(${lines.length})`;
		toneRows.replaceChildren(
			...lines.slice(0, MAX_TONES).map((line) => {
				const row = document.createElement("tr");
				row.insertCell().textContent = hz(line.hz);
				row.insertCell().textContent = rms(line.rms);
				row.insertCell().textContent = decibels(line.contrastDb);
				return row;
			}),
		);
		drawHistogram();
		drawPsd();
	}

	return { clear, update };
}
