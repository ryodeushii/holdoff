import { type FftWindow, type Spectrum, spectrumBinPsd } from "./spectrum.ts";

export interface SpectrumGate {
	channel: string;
	unit: string;
	window: FftWindow;
	gate: "Selection" | "Visible range";
	start: number;
	end: number;
	us: number;
}

export function readoutValues(list: HTMLElement) {
	const cells = list.querySelectorAll("dd");
	return (...values: string[]) => {
		for (const [i, value] of values.entries()) {
			if (cells[i].textContent !== value) cells[i].textContent = value;
		}
	};
}

export function decibels(value: number, unit = "dB") {
	const text = Number.isFinite(value)
		? value.toFixed(2).replace(/^-/, "−")
		: value === Infinity
			? "∞"
			: value === -Infinity
				? "−∞"
				: "—";
	return unit && text !== "—" ? `${text} ${unit}` : text;
}

export function spectrumBinAt(result: Spectrum, frequencyHz?: number) {
	const last = result.volts.length - 1;
	if (
		frequencyHz === undefined ||
		!(frequencyHz >= 0 && frequencyHz <= result.binHz * last)
	)
		return;
	const bin = Math.round(frequencyHz / result.binHz);
	return { hz: bin * result.binHz, amplitude: result.volts[bin] };
}

export function harmonicRows(result: Spectrum) {
	const peak = result.peak;
	if (!peak || !result.harmonicAmplitudes) return [];
	return result.harmonicAmplitudes.map((amplitude, i) => ({
		order: i + 1,
		frequencyHz: peak.hz * (i + 1),
		amplitude,
		dbc: 20 * Math.log10(amplitude / peak.volts),
	}));
}

function textCell(text: string) {
	const safe = /^\s*[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
	return `"${safe.replaceAll('"', '""')}"`;
}

export function harmonicCsv(result: Spectrum, gate: SpectrumGate) {
	const { channel, unit, window, start, end, us } = gate;
	const amplitudeUnit = textCell(unit);
	const context = [
		textCell(channel),
		window,
		gate.gate,
		start * us,
		end * us,
		result.start * us,
		result.end * us,
		result.end - result.start,
		result.binHz,
		result.resolutionHz,
		result.mainLobeHalfWidthHz,
		(result.volts.length - 1) * result.binHz,
		result.thd ?? "",
		result.harmonicLimit ?? "",
	].join(",");
	return [
		"harmonic,frequency_hz,amplitude_peak,amplitude_unit,relative_dbc,channel,window,gate,gate_start_us,gate_end_us,used_start_us,used_end_us,samples,bin_spacing_hz,gate_resolution_hz,main_lobe_half_width_hz,nyquist_hz,thd_ratio,harmonic_limit",
		...harmonicRows(result).map(
			({ order, frequencyHz, amplitude, dbc }) =>
				`${order},${frequencyHz},${amplitude},${amplitudeUnit},${dbc === -Infinity ? "-Inf" : dbc},${context}`,
		),
		"",
	].join("\n");
}

/** Exports all bins from the used FFT gate, before marker or harmonic exclusion. */
export function spectrumCsv(result: Spectrum, gate: SpectrumGate) {
	const { channel, unit, window, start, end, us } = gate;
	const { binHz, volts } = result;
	const nyquist = volts.length - 1;
	const requested = end - start;
	const samples = result.end - result.start;
	const amplitudeUnit = textCell(unit);
	const psdUnit = textCell(`(${unit})²/Hz`);
	const asdUnit = textCell(`(${unit})/√Hz`);
	const context = [
		textCell(channel),
		window,
		gate.gate,
		start * us,
		end * us,
		result.start * us,
		result.end * us,
		requested,
		samples,
		samples / requested,
		binHz,
		result.resolutionHz,
		result.mainLobeHalfWidthHz,
		result.enbwBins * binHz,
		nyquist * binHz,
	].join(",");
	const lines = [
		"bin,frequency_hz,bin_width_hz,amplitude_peak,amplitude_unit,psd,psd_unit,asd,asd_unit,channel,window,gate,gate_start_us,gate_end_us,used_start_us,used_end_us,gate_samples,samples,coverage_ratio,bin_spacing_hz,gate_resolution_hz,main_lobe_half_width_hz,enbw_hz,nyquist_hz",
	];
	for (let bin = 0; bin <= nyquist; ++bin) {
		const widthHz = bin === 0 || bin === nyquist ? binHz / 2 : binHz;
		const psd = spectrumBinPsd(result, bin);
		lines.push(
			`${bin},${bin * binHz},${widthHz},${volts[bin]},${amplitudeUnit},${psd},${psdUnit},${Math.sqrt(psd)},${asdUnit},${context}`,
		);
	}
	lines.push("");
	return lines.join("\n");
}
