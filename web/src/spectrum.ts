const MIN_SAMPLES = 16;
const MAX_SAMPLES = 65536;
const LAST_HARMONIC = 10;
const TAU = 2 * Math.PI;

export const fftWindows = {
	hann: "Hann",
	hamming: "Hamming",
	blackman: "Blackman",
	rectangular: "Rectangular",
} as const;

export type FftWindow = keyof typeof fftWindows;

export interface Spectrum {
	start: number;
	end: number;
	binHz: number;
	volts: Float64Array;
	enbwBins: number;
	resolutionHz: number;
	mainLobeHalfWidthHz: number;
	peak?: { hz: number; volts: number };
	peakLobe?: { rms: number; outsideRms: number };
	thd?: number;
	harmonics?: number;
	harmonicAmplitudes?: number[];
	harmonicLimit?: "resolution" | "nyquist" | "order";
}

function fft(real: Float64Array, imag: Float64Array) {
	const n = real.length;
	for (let i = 1, j = 0; i < n; ++i) {
		let bit = n >> 1;
		while (j & bit) {
			j ^= bit;
			bit >>= 1;
		}
		j ^= bit;
		if (i < j) {
			const tmp = real[i];
			real[i] = real[j];
			real[j] = tmp;
		}
	}
	for (let size = 2; size <= n; size *= 2) {
		const half = size / 2;
		const cos = Math.cos(TAU / size);
		const sin = -Math.sin(TAU / size);
		for (let offset = 0; offset < n; offset += size) {
			let wr = 1;
			let wi = 0;
			for (let i = offset; i < offset + half; ++i) {
				const j = i + half;
				const r = real[j] * wr - imag[j] * wi;
				const im = real[j] * wi + imag[j] * wr;
				real[j] = real[i] - r;
				imag[j] = imag[i] - im;
				real[i] += r;
				imag[i] += im;
				const next = wr * cos - wi * sin;
				wi = wr * sin + wi * cos;
				wr = next;
			}
		}
	}
}

export function fftPlan(count: number, taper: FftWindow) {
	const n = 2 ** Math.ceil(Math.log2(count));
	const nyquist = n / 2;
	const real = new Float64Array(n);
	const imag = new Float64Array(n);
	const weights = new Float64Array(count);
	let weightSum = 0;
	let squaredWeightSum = 0;
	for (let i = 0; i < count; ++i) {
		const phase = (TAU * i) / count;
		const c = Math.cos(phase);
		const weight =
			taper === "hann"
				? 0.5 - 0.5 * c
				: taper === "hamming"
					? 0.54 - 0.46 * c
					: taper === "blackman"
						? 0.42 - 0.5 * c + 0.08 * Math.cos(2 * phase)
						: 1;
		weights[i] = weight;
		weightSum += weight;
		squaredWeightSum += weight * weight;
	}
	return {
		n,
		// In displayed bins, including the effect of zero padding.
		enbwBins: (n * squaredWeightSum) / (weightSum * weightSum),
		mainLobe: taper === "blackman" ? 3 : taper === "rectangular" ? 1 : 2,
		transform(samples: Float64Array, start: number) {
			const anchor = samples[start];
			let offset = 0;
			for (let i = 0; i < count; ++i)
				offset += (samples[start + i] - anchor) * weights[i];
			const mean = anchor + offset / weightSum;
			for (let i = 0; i < count; ++i)
				real[i] = (samples[start + i] - mean) * weights[i];
			real.fill(0, count);
			imag.fill(0);
			fft(real, imag);

			const volts = new Float64Array(nyquist + 1);
			for (let bin = 1; bin <= nyquist; ++bin)
				volts[bin] =
					(Math.hypot(real[bin], imag[bin]) * (bin === nyquist ? 1 : 2)) /
					weightSum;
			return { mean, volts };
		},
		amplitude(
			samples: Float64Array,
			start: number,
			mean: number,
			cyclesPerSample: number,
		) {
			// Project at the estimated tone frequency, not the nearest bin.
			const cos = Math.cos(TAU * cyclesPerSample);
			const sin = Math.sin(TAU * cyclesPerSample);
			let wr = 1;
			let wi = 0;
			let re = 0;
			let im = 0;
			for (let i = 0; i < count; ++i) {
				const sample = (samples[start + i] - mean) * weights[i];
				re += sample * wr;
				im += sample * wi;
				const next = wr * cos - wi * sin;
				wi = wr * sin + wi * cos;
				wr = next;
			}
			return (
				(Math.hypot(re, im) * (cyclesPerSample === 0.5 ? 1 : 2)) / weightSum
			);
		},
	};
}

function binPower(amplitude: number, isNyquist: boolean) {
	// Undo peak scaling; Nyquist was not doubled by the amplitude transform.
	return amplitude ** 2 * (isNyquist ? 1 : 0.5);
}

/** Returns window-corrected mean square in one FFT bin. DC was removed. */
export function spectrumBinPower(result: Spectrum, bin: number) {
	return bin === 0
		? 0
		: binPower(result.volts[bin], bin === result.volts.length - 1) /
				result.enbwBins;
}

/** One-sided mean-square density; the Nyquist endpoint spans half a bin. */
export function spectrumBinPsd(result: Spectrum, bin: number) {
	const endpoint = bin === 0 || bin === result.volts.length - 1;
	return (
		spectrumBinPower(result, bin) / (endpoint ? result.binHz / 2 : result.binHz)
	);
}

function sumBinPower(
	{ volts, enbwBins }: Spectrum,
	first: number,
	last: number,
) {
	const nyquist = volts.length - 1;
	let sum = 0;
	for (let bin = Math.max(1, first); bin <= last; ++bin)
		sum += binPower(volts[bin], bin === nyquist);
	return sum / enbwBins;
}

export function spectrumBandPower(
	result: Spectrum,
	firstBin: number,
	secondBin: number,
) {
	const first = Math.min(firstBin, secondBin);
	const last = Math.max(firstBin, secondBin);
	if (
		!Number.isInteger(first) ||
		!Number.isInteger(last) ||
		first < 0 ||
		first === last ||
		last >= result.volts.length
	)
		return;
	// Sum only the selected bins so weak bands need not be recovered by
	// subtracting nearly equal cumulative powers from stronger bands.
	return sumBinPower(result, first, last);
}

/**
 * Measures the inclusive AC band between two bin indices, in either order.
 *
 * When requested, omit bins in the peak and resolved harmonic main lobes.
 * `bins` counts retained AC bins; `excluded` counts only omitted lobe bins.
 * Density uses only retained bandwidth, with a half-width cell at Nyquist.
 * Invalid indices or a band with no retained AC bins return undefined.
 */
export function spectrumNoise(
	result: Spectrum,
	firstBin: number,
	secondBin: number,
	excludeHarmonics: boolean,
) {
	const first = Math.min(firstBin, secondBin);
	const last = Math.max(firstBin, secondBin);
	const nyquist = result.volts.length - 1;
	if (
		!Number.isInteger(first) ||
		!Number.isInteger(last) ||
		first < 0 ||
		last > nyquist ||
		last === 0
	)
		return;

	const firstAc = Math.max(1, first);
	let next = firstAc;
	let power = 0;
	let excluded = 0;
	const peak = excludeHarmonics ? result.peak : undefined;
	if (peak) {
		const fundamental = peak.hz / result.binHz;
		// Include exact lobe endpoints despite round-off converting Hz to bins.
		const guard =
			result.mainLobeHalfWidthHz / result.binHz + 4 * Number.EPSILON * nyquist;
		const orders = result.harmonicAmplitudes?.length ?? 1;
		for (let order = 1; order <= orders; ++order) {
			const center = fundamental * order;
			const left = Math.ceil(center - guard);
			if (left > last) break;
			const right = Math.min(last, Math.floor(center + guard));
			if (right < next) continue;
			if (left > next) power += sumBinPower(result, next, left - 1);
			excluded += right - Math.max(left, next) + 1;
			next = right + 1;
		}
	}
	const bins = last - firstAc + 1 - excluded;
	if (!bins) return;
	power += sumBinPower(result, next, last);

	const bandwidthHz =
		(bins - (last === nyquist && next <= last ? 0.5 : 0)) * result.binHz;
	const rms = Math.sqrt(power);
	const density = rms / Math.sqrt(bandwidthHz);
	if (!Number.isFinite(density)) return;
	return { rms, density, bandwidthHz, bins, excluded };
}

export function spectrum(
	samples: Float64Array,
	start: number,
	end: number,
	us: number,
	taper: FftWindow = "hann",
): Spectrum | undefined {
	const sampleHz = 1e6 / us;
	if (!Number.isFinite(sampleHz) || sampleHz <= 0) return;
	let first = start;
	let count = 0;
	let run = start;
	for (let i = start; i < Math.min(end, samples.length); ++i) {
		if (!Number.isFinite(samples[i])) {
			run = i + 1;
			continue;
		}
		if (i + 1 - run > count) {
			count = i + 1 - run;
			first = run;
			if (count === MAX_SAMPLES) break;
		}
	}
	if (count < MIN_SAMPLES) return;
	const plan = fftPlan(count, taper);
	const { n, mainLobe, enbwBins } = plan;
	const { mean, volts } = plan.transform(samples, first);
	const nyquist = n / 2;
	// Detect peaks on the raw magnitude curve, then rank them by one-sided
	// voltage. The Nyquist bin has no distinct negative-frequency counterpart.
	let peakBin = nyquist;
	for (let bin = 1; bin < nyquist; ++bin) {
		const next = bin + 1 === nyquist ? 2 * volts[nyquist] : volts[bin + 1];
		if (
			volts[bin] > volts[peakBin] &&
			volts[bin] >= volts[bin - 1] &&
			volts[bin] >= next
		) {
			peakBin = bin;
		}
	}
	const binHz = sampleHz / n;
	const resolutionHz = sampleHz / count;
	const result: Spectrum = {
		start: first,
		end: first + count,
		binHz,
		volts,
		enbwBins,
		resolutionHz,
		mainLobeHalfWidthHz: mainLobe * resolutionHz,
	};
	if (!volts[peakBin]) return result;

	// Compare the raw magnitudes near Nyquist: its displayed bin is one-sided.
	let offset = 0;
	if (
		peakBin > 1 &&
		peakBin < nyquist &&
		// Adjacent rectangular bins can be just round-off for an exact-bin tone.
		Math.max(volts[peakBin - 1], volts[peakBin + 1]) > volts[peakBin] * 1e-12
	) {
		const left = Math.log(volts[peakBin - 1]);
		const center = Math.log(volts[peakBin]);
		const right = Math.log(
			volts[peakBin + 1] * (peakBin + 1 === nyquist ? 2 : 1),
		);
		const delta = (0.5 * (left - right)) / (left - 2 * center + right);
		if (Number.isFinite(delta)) offset = Math.max(-0.5, Math.min(0.5, delta));
	}
	const peakAt = peakBin + offset;
	const normalizedHz = peakAt / n;
	const peakVolts = plan.amplitude(samples, first, mean, normalizedHz);
	result.peak = { hz: peakAt * binHz, volts: peakVolts };

	const lobeHalfWidth = (mainLobe * n) / count;
	if (peakAt - lobeHalfWidth > 0 && peakAt + lobeHalfWidth < nyquist) {
		const left = Math.ceil(peakAt - lobeHalfWidth);
		const right = Math.floor(peakAt + lobeHalfWidth);
		result.peakLobe = {
			rms: Math.sqrt(sumBinPower(result, left, right)),
			outsideRms: Math.sqrt(
				sumBinPower(result, 1, left - 1) +
					sumBinPower(result, right + 1, nyquist),
			),
		};
	}
	const amplitudes = [peakVolts];
	result.harmonicAmplitudes = amplitudes;

	// Skip unresolved harmonics and terms that would alias through Nyquist.
	if (normalizedHz * count < 2 * mainLobe || peakVolts <= 0) {
		result.harmonicLimit = "resolution";
		return result;
	}
	let squares = 0;
	for (
		let h = 2;
		h <= LAST_HARMONIC && h * normalizedHz + mainLobe / count < 0.5;
		++h
	) {
		const harmonic = plan.amplitude(samples, first, mean, h * normalizedHz);
		squares += harmonic * harmonic;
		amplitudes.push(harmonic);
	}
	result.harmonicLimit =
		amplitudes.length === LAST_HARMONIC ? "order" : "nyquist";
	if (amplitudes.length > 1) {
		result.harmonics = amplitudes.length;
		result.thd = Math.sqrt(squares) / peakVolts;
	}
	return result;
}
