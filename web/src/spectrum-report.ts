import type { FftWindow, Spectrum } from "./spectrum.ts";

export interface SpectrumGate {
	channel: string;
	unit: string;
	window: FftWindow;
	gate: "Selection" | "Visible range";
	start: number;
	end: number;
	us: number;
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

export function harmonicCsv(result: Spectrum, gate: SpectrumGate) {
	const { channel, unit, window, start, end, us } = gate;
	const cell = (text: string) => {
		const safe = /^\s*[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
		return `"${safe.replaceAll('"', '""')}"`;
	};
	const amplitudeUnit = cell(unit);
	const context = [
		cell(channel),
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
