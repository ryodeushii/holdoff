const MIN_SAMPLES = 16;
const MAX_SAMPLES = 65536;
const LAST_HARMONIC = 10;
const TAU = 2 * Math.PI;

export interface Spectrum {
	start: number;
	end: number;
	binHz: number;
	volts: Float64Array;
	peak?: { hz: number; volts: number };
	thd?: number;
	harmonics?: number;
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

function amplitude(
	samples: Float64Array,
	start: number,
	count: number,
	mean: number,
	cyclesPerSample: number,
) {
	// Project directly at the estimated tone frequency, not the nearest bin.
	const cos = Math.cos(TAU * cyclesPerSample);
	const sin = Math.sin(TAU * cyclesPerSample);
	const windowCos = Math.cos(TAU / count);
	const windowSin = Math.sin(TAU / count);
	let wr = 1;
	let wi = 0;
	let windowR = 1;
	let windowI = 0;
	let real = 0;
	let imag = 0;
	for (let i = 0; i < count; ++i) {
		const sample = (samples[start + i] - mean) * (1 - windowR);
		real += sample * wr;
		imag += sample * wi;
		const next = wr * cos - wi * sin;
		wi = wr * sin + wi * cos;
		wr = next;
		const nextWindow = windowR * windowCos - windowI * windowSin;
		windowI = windowR * windowSin + windowI * windowCos;
		windowR = nextWindow;
	}
	return (Math.hypot(real, imag) * (cyclesPerSample === 0.5 ? 1 : 2)) / count;
}

export function spectrum(
	samples: Float64Array,
	start: number,
	end: number,
	us: number,
): Spectrum | undefined {
	if (!Number.isFinite(us) || us <= 0) return;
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
	const n = 2 ** Math.ceil(Math.log2(count));
	const real = new Float64Array(n);
	const imag = new Float64Array(n);
	const anchor = samples[first];
	let meanOffset = 0;
	for (let i = 0; i < count; ++i) {
		const weight = 1 - Math.cos((TAU * i) / count);
		real[i] = weight;
		meanOffset += (samples[first + i] - anchor) * weight;
	}
	const mean = anchor + meanOffset / count;
	for (let i = 0; i < count; ++i) real[i] *= samples[first + i] - mean;
	fft(real, imag);

	const nyquist = n / 2;
	const volts = real.subarray(0, nyquist + 1);
	volts[0] = 0;
	for (let bin = 1; bin <= nyquist; ++bin) {
		volts[bin] =
			(Math.hypot(real[bin], imag[bin]) * (bin === nyquist ? 1 : 2)) / count;
	}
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
	const binHz = 1e6 / us / n;
	const result: Spectrum = { start: first, end: first + count, binHz, volts };
	if (!volts[peakBin]) return result;

	// Compare the raw magnitudes near Nyquist: its displayed bin is one-sided.
	let offset = 0;
	if (peakBin > 1 && peakBin < nyquist) {
		const left = Math.log(volts[peakBin - 1]);
		const center = Math.log(volts[peakBin]);
		const right = Math.log(
			volts[peakBin + 1] * (peakBin + 1 === nyquist ? 2 : 1),
		);
		const delta = (0.5 * (left - right)) / (left - 2 * center + right);
		if (Number.isFinite(delta)) offset = Math.max(-0.5, Math.min(0.5, delta));
	}
	const normalizedHz = (peakBin + offset) / n;
	const peakVolts = amplitude(samples, first, count, mean, normalizedHz);
	result.peak = { hz: (peakBin + offset) * binHz, volts: peakVolts };

	// A Hann main lobe extends two native bins either side of a tone. Skip
	// unresolved harmonics, including terms that would alias through Nyquist.
	if (normalizedHz * count >= 4 && peakVolts > 0) {
		let squares = 0;
		for (
			let h = 2;
			h <= LAST_HARMONIC && h * normalizedHz + 2 / count < 0.5;
			++h
		) {
			const harmonic = amplitude(samples, first, count, mean, h * normalizedHz);
			squares += harmonic * harmonic;
			result.harmonics = h;
		}
		if (result.harmonics) result.thd = Math.sqrt(squares) / peakVolts;
	}
	return result;
}
