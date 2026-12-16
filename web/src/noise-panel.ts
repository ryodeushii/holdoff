import {
	analyzeNoise,
	LAST_MAINS_HARMONIC,
	MIN_DIAGNOSTIC_SAMPLES,
	MIN_MAINS_SECONDS,
	type NoiseAssessment,
} from "./noise.ts";
import { spectrumBinPsd } from "./spectrum.ts";
import { type SpectrumGate, spectrumCsv } from "./spectrum-report.ts";

const MAX_TONES = 6;
const LOW_BAND_HZ = 500;

type Formatters = {
	number: (value: number, precision?: number) => string;
	hz: (value: number, precision?: number) => string;
	time: (us: number) => string;
};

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
	const left = 52;
	const right = width - 12;
	const top = 12;
	const bottom = height - 23;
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
			<canvas role="img" data-noise-histogram></canvas>
			<p class="signal-inspection-summary" data-histogram-note></p>
		</figure>
		<figure>
			<figcaption>Power spectral density <span data-psd-unit></span></figcaption>
			<canvas role="img" data-noise-psd></canvas>
			<p class="signal-inspection-summary" data-psd-note></p>
			<div class="signal-fields">
				<label class="signal-field" data-psd-range>PSD span<select><option value="full">Full band</option><option value="low">0–500 Hz</option></select></label>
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
	const metrics = root.querySelectorAll(".signal-noise-metrics dd");
	const histogram = element<HTMLCanvasElement>("[data-noise-histogram]");
	const histogramNote = element("[data-histogram-note]");
	const psdCanvas = element<HTMLCanvasElement>("[data-noise-psd]");
	const psdUnit = element("[data-psd-unit]");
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

	function drawHistogram() {
		const hist = result?.stats?.histogram;
		if (!hist || histogram.hidden) return;
		const area = plotArea(histogram);
		if (!area) return;
		const { bins, min, max } = hist;
		const { ctx, left, right, top, bottom, grid, style } = area;
		const peak = Math.max(...bins);
		const limit = peak + (peak % 2);
		grid(
			(fraction) => number(limit * fraction),
			(fraction) =>
				min === max
					? fraction === 0.5
						? number(min)
						: ""
					: number(min + fraction * (max - min)),
		);
		ctx.fillStyle = style.getPropertyValue(color).trim();
		const width =
			bins.length === 1 ? (right - left) / 12 : (right - left) / bins.length;
		const start = bins.length === 1 ? (left + right - width) / 2 : left;
		for (let bin = 0; bin < bins.length; ++bin) {
			if (!bins[bin]) continue;
			const height = Math.max(1, ((bottom - top) * bins[bin]) / limit);
			ctx.fillRect(
				start + bin * width,
				bottom - height,
				Math.max(1, width - 1),
				height,
			);
		}
	}

	function drawPsd() {
		const periodogram = result?.periodogram;
		if (!periodogram || psdCanvas.hidden || !gate) return;
		const { binHz, volts } = periodogram;
		const nyquist = (volts.length - 1) * binHz;
		const maxHz = span.value === "low" && !range.hidden ? LOW_BAND_HZ : nyquist;
		const last = Math.min(volts.length - 1, Math.floor(maxHz / binHz));
		if (!last) {
			psdCanvas.hidden = true;
			psdNote.textContent = `No AC bins below ${hz(maxHz)}. Choose Full band or a longer gate.`;
			return;
		}
		psdCanvas.setAttribute(
			"aria-label",
			`One-sided log power density in (${gate.unit})² per hertz, frequency 0 to ${hz(maxHz)}. DC removed.`,
		);
		const area = plotArea(psdCanvas);
		if (!area) return;
		const { ctx, left, right, top, bottom, grid, style } = area;
		let peak = 0;
		for (let bin = 1; bin <= last; ++bin)
			peak = Math.max(peak, spectrumBinPsd(periodogram, bin));
		const ceiling = peak > 0 ? Math.ceil(Math.log10(peak)) * 10 : 0;
		const floor = ceiling - 80;
		grid(
			(fraction) => String(floor + 80 * fraction),
			(fraction) => hz(maxHz * fraction, 3),
		);
		const y = (power: number) =>
			bottom -
			Math.max(0, (10 * Math.log10(power) - floor) / 80) * (bottom - top);
		const x = (bin: number) => left + ((right - left) * bin * binHz) / maxHz;
		psdNote.textContent =
			peak > 0
				? `Hann periodogram · 80 dB view · bins spaced ${hz(binHz)} · DC excluded`
				: "No AC power in this span; zero has no decibel value.";
		if (!peak) return;
		ctx.strokeStyle = style.getPropertyValue(color).trim();
		ctx.beginPath();
		if (last <= right - left) {
			ctx.moveTo(x(1), y(spectrumBinPsd(periodogram, 1)));
			for (let bin = 2; bin <= last; ++bin)
				ctx.lineTo(x(bin), y(spectrumBinPsd(periodogram, bin)));
			if (last === 1) ctx.lineTo(x(1) + 1, y(spectrumBinPsd(periodogram, 1)));
		} else {
			// Use min/max per pixel so narrow tones survive plot downsampling.
			for (let px = left; px < right; ++px) {
				const from = Math.max(
					1,
					Math.ceil(((px - left) * maxHz) / ((right - left) * binHz)),
				);
				const to = Math.min(
					last,
					Math.ceil(((px + 1 - left) * maxHz) / ((right - left) * binHz)) - 1,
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
		if (!sameSignal) {
			result = analyzeNoise(nextSignal, next.start, next.end, next.us);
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
		const rms = (value: number) => `${number(value)} ${unit} RMS`;
		const quantity = unit.length === 1 ? unit : `(${unit})`;
		const timeCoverage = `${stats?.count ?? 0}/${end - start} finite gate samples`;
		for (const [i, value] of [
			stats?.dc,
			stats?.rms,
			stats?.acRms,
			density,
		].entries())
			metrics[i].textContent =
				value === undefined
					? "—"
					: i === 3
						? `${number(value)} ${quantity}/√Hz`
						: `${number(value)} ${unit}`;
		kind.textContent = {
			insufficient: "Insufficient data for noise classification",
			"no-ac": "No AC power in the FFT run",
			inconclusive:
				"Inconclusive · power is concentrated or the two halves differ",
			broadband: "Broadband / random-like · no repeatable line resolved",
			mixed: `Mixed · repeatable lines contain ≈${number(lineShare * 100, 2)}% of spectral power`,
			periodic: `Periodic-dominant · repeatable lines contain ≈${number(lineShare * 100, 2)}% of spectral power`,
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
										`H${order} ${hz(freq, 6)} (${rms(value)})`,
								);
							const checked =
								maxOrder < 2
									? "No higher orders resolvable"
									: harmonics.length
										? harmonics.join(", ")
										: `No repeatable H2–H${maxOrder}`;
							return `${nominal} Hz candidate: ${hz(lines[0].hz, 6)} (${rms(lines[0].rms)}). ${checked}${maxOrder > 1 && maxOrder < LAST_MAINS_HARMONIC ? `; search limited to H${maxOrder}` : ""}.`;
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
		evidenceNote.textContent = periodogram
			? `${timeCoverage} · Hann FFT used ${periodogram.end - periodogram.start} samples at ${time(periodogram.start * us)}–${time(periodogram.end * us)} · 1/T ${hz(periodogram.resolutionHz)} · ENBW ${hz(periodogram.binHz * periodogram.enbwBins)} · ASD bandwidth ${hz(bandwidthHz ?? 0)}. Candidate lines do not identify their source.`
			: `${timeCoverage} · ${Number.isFinite(us) && us > 0 ? "FFT needs at least 16 contiguous samples." : "Capture sample interval unavailable."}`;
		histogram.hidden = !stats;
		if (stats) {
			const { min, max, width, bins } = stats.histogram;
			histogramNote.textContent =
				bins.length === 1
					? `${stats.count} samples at ${number(min)} ${unit}`
					: `${stats.count} samples · ${number(min)} to ${number(max)} ${unit} · ${bins.length} bins of ${number(width)} ${unit}`;
			histogram.setAttribute(
				"aria-label",
				`Sample histogram. ${histogramNote.textContent}. Tallest bin: ${Math.max(...bins)} samples.`,
			);
		} else histogramNote.textContent = "No finite samples in this gate.";
		psdCanvas.hidden = exportButton.disabled = !periodogram;
		psdUnit.textContent = `dB re 1 ${quantity}²/Hz`;
		range.hidden =
			!periodogram ||
			(periodogram.volts.length - 1) * periodogram.binHz <= LOW_BAND_HZ;
		if (!periodogram)
			psdNote.textContent =
				"Not enough contiguous samples for spectral density.";
		tones.hidden = !lines.length;
		toneCount.textContent =
			lines.length > MAX_TONES
				? `(strongest ${MAX_TONES} of ${lines.length})`
				: `(${lines.length})`;
		toneRows.replaceChildren(
			...lines.slice(0, MAX_TONES).map((line) => {
				const row = document.createElement("tr");
				row.insertCell().textContent = hz(line.hz, 6);
				row.insertCell().textContent = rms(line.rms);
				row.insertCell().textContent = `${number(line.contrastDb, 3)} dB`;
				return row;
			}),
		);
		drawHistogram();
		drawPsd();
	}

	return { clear, update };
}
