import {
	fftPlan,
	type Spectrum,
	spectrum,
	spectrumBinPower,
	spectrumNoise,
} from "./spectrum.ts";

export const NOISE_WINDOW = "hann";
export const MIN_DIAGNOSTIC_SAMPLES = 256;
export const MIN_MAINS_SECONDS = 0.5;
export const LAST_MAINS_HARMONIC = 5;

// A line must beat its neighboring power by 12 dB in the full FFT and 9 dB
// in both disjoint halves. These are screening thresholds, not confidence levels.
const FULL_LINE_RATIO = 16;
const HALF_LINE_RATIO = 8;

interface SpectralLine {
	hz: number;
	rms: number;
	contrastDb: number;
}

interface MainsFamily {
	nominal: 50 | 60;
	lines: (SpectralLine & { order: number })[];
	maxOrder: number;
}

type Mains =
	| { status: "no-ac" | "short-gate" | "bandwidth" }
	| { status: "checked"; families: MainsFamily[] };

type NoiseKind =
	| "insufficient"
	| "no-ac"
	| "inconclusive"
	| "broadband"
	| "mixed"
	| "periodic";

interface InterleaveEvidence {
	lanes: 2 | 4;
	hz: number;
	rms: number;
}

interface GateStatistics {
	count: number;
	dc: number;
	rms: number;
	acRms: number;
	histogram: { min: number; max: number; width: number; bins: Uint32Array };
}

export interface NoiseAssessment {
	stats?: GateStatistics;
	periodogram?: Spectrum;
	density?: number;
	bandwidthHz?: number;
	kind: NoiseKind;
	lines: SpectralLine[];
	lineShare: number;
	mains: Mains;
	interleave: InterleaveEvidence[];
}

function gateStatistics(
	samples: Float64Array,
	start: number,
	end: number,
): GateStatistics | undefined {
	let count = 0;
	let min = Infinity;
	let max = -Infinity;
	let anchor = 0;
	let mean = 0;
	let square = 0;
	for (let i = start; i < end; ++i) {
		const value = samples[i];
		if (!Number.isFinite(value)) continue;
		min = Math.min(min, value);
		max = Math.max(max, value);
		if (!count) anchor = value;
		const shift = value - anchor;
		const delta = shift - mean;
		mean += delta / ++count;
		square += delta * (shift - mean);
	}
	if (!count) return;
	const dc = anchor + mean;
	const acRms = Math.sqrt(square / count);
	const bins = new Uint32Array(
		min === max ? 1 : Math.min(48, Math.ceil(Math.sqrt(count))),
	);
	const width = (max - min) / bins.length;
	if (bins.length === 1) bins[0] = count;
	else {
		for (let i = start; i < end; ++i) {
			const value = samples[i];
			if (Number.isFinite(value)) {
				const bin = Math.min(
					bins.length - 1,
					Math.floor((value - min) / width),
				);
				++bins[bin];
			}
		}
	}
	return {
		count,
		dc,
		rms: Math.hypot(dc, acRms),
		acRms,
		histogram: { min, max, width, bins },
	};
}

interface Grid {
	volts: Float64Array;
	binHz: number;
	resolutionHz: number;
}

function rawMagnitude({ volts }: Grid, bin: number) {
	// The FFT amplitude plot doesn't double the Nyquist endpoint.
	return volts[bin] * (bin === volts.length - 1 ? 2 : 1);
}

function prominence(grid: Grid, bin: number) {
	const scale = grid.resolutionHz / grid.binHz;
	const exclude = Math.ceil(3 * scale);
	const span = Math.ceil(16 * scale);
	const start = Math.max(1, bin - span);
	const end = Math.min(grid.volts.length - 1, bin + span);
	let background = 0;
	let count = 0;
	let strongest = 0;
	let strongestBin = 0;
	for (let i = start; i <= end; ++i) {
		if (Math.abs(i - bin) <= exclude) continue;
		const power = rawMagnitude(grid, i) ** 2;
		background += power;
		++count;
		if (power > strongest) {
			strongest = power;
			strongestBin = i;
		}
	}
	const power = rawMagnitude(grid, bin) ** 2;
	// Don't remove a much stronger neighbor: this could be its Hann sidelobe.
	if (
		power > strongest * 1e-3 &&
		strongest > (8 * background) / count &&
		strongestBin > start &&
		strongestBin < end &&
		peakAt(grid, strongestBin)
	) {
		const radius = Math.ceil(2 * scale);
		background = 0;
		count = 0;
		for (let i = start; i <= end; ++i) {
			if (Math.abs(i - bin) <= exclude || Math.abs(i - strongestBin) <= radius)
				continue;
			background += rawMagnitude(grid, i) ** 2;
			++count;
		}
	}
	return power / (background / count);
}

function peakAt(grid: Grid, bin: number) {
	const level = rawMagnitude(grid, bin);
	return (
		level >= rawMagnitude(grid, bin - 1) && level > rawMagnitude(grid, bin + 1)
	);
}

function interpolate(grid: Grid, bin: number) {
	const left = Math.log(rawMagnitude(grid, bin - 1));
	const mid = Math.log(rawMagnitude(grid, bin));
	const right = Math.log(rawMagnitude(grid, bin + 1));
	const offset = (left - right) / (2 * (left - 2 * mid + right));
	return (bin + (Number.isFinite(offset) ? offset : 0)) * grid.binHz;
}

function recurringPeak(grid: Grid, hz: number) {
	const drift = grid.resolutionHz;
	const guard = Math.ceil((2 * drift) / grid.binHz);
	const start = Math.max(guard + 1, Math.ceil((hz - drift) / grid.binHz));
	const end = Math.min(
		grid.volts.length - 2 - guard,
		Math.floor((hz + drift) / grid.binHz),
	);
	let strongest = 0;
	for (let bin = start; bin <= end; ++bin) {
		const level = grid.volts[bin];
		if (
			level > strongest &&
			peakAt(grid, bin) &&
			prominence(grid, bin) >= HALF_LINE_RATIO
		)
			strongest = level;
	}
	return strongest;
}

function lobeBins(result: Spectrum, hz: number) {
	return {
		first: Math.max(
			1,
			Math.ceil((hz - result.mainLobeHalfWidthHz) / result.binHz),
		),
		last: Math.min(
			result.volts.length - 1,
			Math.floor((hz + result.mainLobeHalfWidthHz) / result.binHz),
		),
	};
}

function lobePower(result: Spectrum, hz: number) {
	const { first, last } = lobeBins(result, hz);
	let power = 0;
	for (let bin = first; bin <= last; ++bin)
		power += spectrumBinPower(result, bin);
	return power;
}

function recurringLines(
	result: Spectrum,
	halves: readonly [Grid, Grid],
	power: number,
) {
	const { volts, binHz, enbwBins, mainLobeHalfWidthHz } = result;
	const guard = Math.ceil(mainLobeHalfWidthHz / binHz);
	const lines: SpectralLine[] = [];
	for (let bin = 1 + guard; bin < volts.length - 1 - guard; ++bin) {
		// Ignore numerical residue below −80 dB of total AC power.
		if (volts[bin] ** 2 <= 2 * enbwBins * power * 1e-8 || !peakAt(result, bin))
			continue;
		const ratio = prominence(result, bin);
		if (ratio < FULL_LINE_RATIO) continue;
		const hz = interpolate(result, bin);
		const a = recurringPeak(halves[0], hz);
		if (!a) continue;
		const b = recurringPeak(halves[1], hz);
		if (!b || Math.min(a, b) * 4 < Math.max(a, b)) continue;
		lines.push({
			hz,
			rms: Math.sqrt(lobePower(result, hz)),
			contrastDb: 10 * Math.log10(ratio),
		});
	}
	return lines;
}

function mainsEvidence(
	result: Spectrum,
	lines: SpectralLine[],
	nyquistHz: number,
): Mains {
	const separation = result.resolutionHz;
	if (
		separation > 1 / MIN_MAINS_SECONDS ||
		result.end - result.start < MIN_DIAGNOSTIC_SAMPLES
	)
		return { status: "short-gate" };
	// Both alternatives must fit with room for their confirmation lobes.
	const upper = nyquistHz - 6 * separation;
	if (upper < 61 + separation / 2) return { status: "bandwidth" };
	const families: MainsFamily[] = [];
	for (const nominal of [50, 60] as const) {
		const fundamental = lines.find(
			({ hz }) => Math.abs(hz - nominal) <= 1 + separation / 2,
		);
		if (!fundamental) continue;
		const measured = [{ ...fundamental, order: 1 }];
		const maxOrder = Math.min(
			LAST_MAINS_HARMONIC,
			Math.floor(upper / fundamental.hz),
		);
		for (let order = 2; order <= maxOrder; ++order) {
			const expected = order * fundamental.hz;
			const match = lines.find(
				({ hz }) =>
					Math.abs(hz - expected) <= Math.max(separation, order * 0.25),
			);
			if (match) measured.push({ ...match, order });
		}
		families.push({ nominal, lines: measured, maxOrder });
	}
	return { status: "checked", families };
}

function phasePattern(
	samples: Float64Array,
	start: number,
	groups: number,
	lanes: 2 | 4,
) {
	let re = 0;
	let im = 0;
	let power = 0;
	for (let i = start; i < start + 4 * groups; i += 4) {
		const x =
			lanes === 2
				? samples[i] - samples[i + 1] + (samples[i + 2] - samples[i + 3])
				: samples[i] - samples[i + 2];
		const y = lanes === 2 ? 0 : samples[i + 1] - samples[i + 3];
		re += x;
		im += y;
		power += x * x + y * y;
	}
	const strength = Math.hypot(re, im);
	const scatter = Math.max(0, power - (strength * strength) / groups);
	if (strength > 6 * Math.sqrt(scatter)) return { re, im, strength };
}

function interleaveEvidence(
	samples: Float64Array,
	result: Spectrum,
	nyquistHz: number,
) {
	const groups = Math.floor((result.end - result.start) / 8);
	const evidence: InterleaveEvidence[] = [];
	for (const lanes of [2, 4] as const) {
		const hz = (2 * nyquistHz) / lanes;
		const bin = Math.round(hz / result.binHz);
		// A nearby (rather than sample-synchronous) tone is not lane evidence.
		const center = rawMagnitude(result, bin);
		if (prominence(result, bin) < FULL_LINE_RATIO || !center) continue;
		if (
			center < rawMagnitude(result, bin - 1) ||
			(bin + 1 < result.volts.length && center < rawMagnitude(result, bin + 1))
		)
			continue;
		const a = phasePattern(samples, result.start, groups, lanes);
		if (!a) continue;
		const b = phasePattern(samples, result.start + groups * 4, groups, lanes);
		if (
			!b ||
			Math.min(a.strength, b.strength) * 4 < Math.max(a.strength, b.strength)
		)
			continue;
		if (a.re * b.re + a.im * b.im < 0.8 * a.strength * b.strength) continue;
		evidence.push({ lanes, hz, rms: Math.sqrt(lobePower(result, hz)) });
	}
	return evidence;
}

function spectralShape(result: Spectrum, centers: number[]) {
	const bands = new Float64Array(8);
	let linePower = 0;
	let totalPower = 0;
	const lobes = centers.sort((a, b) => a - b).map((hz) => lobeBins(result, hz));
	let line = 0;
	for (let bin = 1; bin < result.volts.length; ++bin) {
		const power = spectrumBinPower(result, bin);
		while (line < lobes.length && bin > lobes[line].last) ++line;
		if (line < lobes.length && bin >= lobes[line].first) linePower += power;
		bands[Math.floor(((bin - 1) * bands.length) / (result.volts.length - 1))] +=
			power;
		totalPower += power;
	}
	return {
		lineShare: linePower / totalPower,
		maxBandShare: Math.max(...bands) / totalPower,
	};
}

function magnitudePower({ volts }: Grid) {
	let power = 0;
	for (let i = 1; i < volts.length - 1; ++i) power += volts[i] ** 2 / 2;
	return power + volts[volts.length - 1] ** 2;
}

export function analyzeNoise(
	samples: Float64Array,
	start: number,
	end: number,
	us: number,
): NoiseAssessment {
	const stats = gateStatistics(samples, start, Math.min(end, samples.length));
	const report: NoiseAssessment = {
		stats,
		kind: "insufficient",
		lines: [],
		lineShare: 0,
		mains: { status: "short-gate" },
		interleave: [],
	};
	if (!stats) return report;
	const result = spectrum(samples, start, end, us, NOISE_WINDOW);
	if (!result) return report;
	const last = result.volts.length - 1;
	const nyquistHz = last * result.binHz;
	const band = spectrumNoise(result, 0, last, false);
	if (!band) return report;
	report.periodogram = result;
	report.density = band.density;
	report.bandwidthHz = band.bandwidthHz;
	if (!band.rms) {
		report.kind = "no-ac";
		report.mains = { status: "no-ac" };
		return report;
	}
	if (result.end - result.start < MIN_DIAGNOSTIC_SAMPLES) return report;

	const halfCount = Math.floor((result.end - result.start) / 2);
	const sampleHz = nyquistHz * 2;
	const plan = fftPlan(halfCount, NOISE_WINDOW);
	const half = (from: number): Grid => ({
		volts: plan.transform(samples, from).volts,
		binHz: sampleHz / plan.n,
		resolutionHz: sampleHz / halfCount,
	});
	const halves = [half(result.start), half(result.end - halfCount)] as const;
	const lines = recurringLines(result, halves, band.rms ** 2);
	const interleave = interleaveEvidence(samples, result, nyquistHz);
	const { lineShare, maxBandShare } = spectralShape(result, [
		...lines.map(({ hz }) => hz),
		...interleave.map(({ hz }) => hz),
	]);
	const [a, b] = halves.map(magnitudePower);
	const comparableHalves = Math.min(a, b) * 4 >= Math.max(a, b);
	if (lineShare >= 0.5) report.kind = "periodic";
	else if (lines.length || interleave.length) report.kind = "mixed";
	else if (maxBandShare <= 0.35 && comparableHalves) report.kind = "broadband";
	else report.kind = "inconclusive";
	report.lineShare = lineShare;
	report.mains = mainsEvidence(result, lines, nyquistHz);
	report.lines = lines.sort((first, second) => second.rms - first.rms);
	report.interleave = interleave;
	return report;
}
