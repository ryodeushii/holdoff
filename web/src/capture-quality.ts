import type { Frame } from "./record.ts";
import { captureLayout, voltsPerCode } from "./settings.ts";
import { quantity } from "./units.ts";
import { correction } from "./voltage-calibration.ts";

export const qualityLimits = {
	// Two endpoints can contribute one code of quantization error in total.
	minimumCodeSpan: 16,
	minimumTriplets: 16,
	noiseFraction: 0.1,
};

const bins = 256;

function rankedBin(histogram: Uint32Array, rank: number) {
	for (let i = 0; i < histogram.length; i++) {
		if (rank < histogram[i]) return i;
		rank -= histogram[i];
	}
	return bins;
}

// The residual from the midpoint of two neighbors rejects locally linear
// signal. Its median absolute magnitude rejects isolated edges and outliers.
function noiseEstimate(
	row: Float64Array,
	start: number,
	end: number,
	min: number,
	span: number,
	valid: number,
	triplets: number,
) {
	if (triplets < qualityLimits.minimumTriplets || !Number.isFinite(span))
		return;
	if (!span) return { sigma: 0, fraction: undefined };
	const levels = new Uint32Array(bins + 1);
	const residuals = new Uint32Array(bins + 1);
	let previous = NaN;
	let before = NaN;
	for (let i = start; i < end; i++) {
		const value = row[i];
		const normalized = Number.isFinite(value)
			? ((value - min) / span) * bins
			: NaN;
		if (Number.isFinite(normalized)) {
			levels[Math.round(normalized)]++;
			if (Number.isFinite(before) && Number.isFinite(previous)) {
				const residual = normalized / 2 + before / 2 - previous;
				residuals[Math.round(Math.abs(residual))]++;
			}
		}
		before = previous;
		previous = normalized;
	}
	const tail = Math.floor(valid * 0.05);
	const middleSpan =
		rankedBin(levels, valid - 1 - tail) - rankedBin(levels, tail);
	const medianResidual =
		(rankedBin(residuals, (triplets - 1) >> 1) +
			rankedBin(residuals, triplets >> 1)) /
		2;
	// For independent Gaussian noise, this residual has sqrt(1.5) times
	// the sample σ and median |residual| is 0.67449 times its σ.
	const sigmaBins = medianResidual / (0.67449 * Math.sqrt(1.5));
	return {
		sigma: (sigmaBins / bins) * span,
		fraction: middleSpan ? sigmaBins / middleSpan : undefined,
	};
}

export type ChannelQuality = {
	channel: number;
	valid: number;
	missing: number;
	rails: number | undefined;
	clipped: number | undefined;
	step: number | undefined;
	codeSpan: number | undefined;
	lowResolution: boolean;
	calibration: "unknown" | "legacy" | "nominal" | "unmatched" | "applied";
	noise: { sigma: number; fraction: number | undefined } | undefined;
	excessNoise: boolean;
};

// Inspect original voltages and usable ADC codes, never display filters or math.
function inspectLane(
	frame: Frame,
	lane: number,
	start: number,
	end: number,
): ChannelQuality {
	const row = frame.values[lane];
	const channel = frame.channels[lane];
	const { raw } = frame;
	const settings = frame.acquisition?.settings;
	const stride = settings
		? captureLayout(settings).stride
		: frame.channels.length === 3
			? 4
			: frame.channels.length;
	const offset = stride === 4 ? channel - 1 : lane;
	let valid = 0,
		streak = 0,
		triplets = 0,
		rails = 0,
		clipped = 0,
		min = Infinity,
		max = -Infinity,
		minCode = 256,
		maxCode = -1,
		low = 0,
		high = 0;
	for (let i = start; i < end; i++) {
		const value = row[i];
		if (!Number.isFinite(value)) {
			streak = 0;
			continue;
		}
		if (++streak >= 3) triplets++;
		valid++;
		min = Math.min(min, value);
		max = Math.max(max, value);
		if (!raw) continue;
		const code = raw.getUint8(i * stride + offset);
		if (code <= 1 || code >= 254) rails++;
		if (code === 0 || code === 255) clipped++;
		if (code < minCode) {
			minCode = code;
			low = value;
		}
		if (code > maxCode) {
			maxCode = code;
			high = value;
		}
	}
	const codeSpan = raw && valid ? maxCode - minCode : undefined;
	// Use the saved conversion when available, including for flat gates.
	// Older raw files can still establish a slope from their recorded pairs.
	let step: number | undefined;
	let calibration: ChannelQuality["calibration"] = "unknown";
	if (settings) {
		step = voltsPerCode(settings, channel - 1);
		if (settings.legacyScale) calibration = "legacy";
		else if (!settings.calibration) calibration = "nominal";
		else
			calibration = correction(settings, channel - 1) ? "applied" : "unmatched";
	} else if (codeSpan && high > low) {
		step = (high - low) / codeSpan;
	}
	const noise = noiseEstimate(row, start, end, min, max - min, valid, triplets);
	return {
		channel,
		valid,
		missing: end - start - valid,
		rails: raw ? rails : undefined,
		clipped: raw ? clipped : undefined,
		step,
		codeSpan,
		lowResolution:
			codeSpan !== undefined &&
			valid >= 2 &&
			codeSpan < qualityLimits.minimumCodeSpan,
		calibration,
		noise,
		excessNoise:
			noise?.fraction !== undefined &&
			noise.fraction >= qualityLimits.noiseFraction &&
			noise.sigma >= (step ?? 0),
	};
}

export function captureQuality(frame: Frame, start: number, end: number) {
	return frame.channels.map((_, lane) => inspectLane(frame, lane, start, end));
}

export function channelQuality(
	frame: Frame,
	channel: number,
	start: number,
	end: number,
) {
	return inspectLane(frame, frame.channels.indexOf(channel), start, end);
}

const calibrationLabels: Record<ChannelQuality["calibration"], string> = {
	unknown: "Calibration unknown",
	legacy: "Legacy voltage estimate",
	nominal: "Board estimate, no user fit",
	unmatched: "Board estimate, no matching fit",
	applied: "Recorded two-point fit applied",
};

export function qualityWarnings(quality: ChannelQuality) {
	const warnings = [];
	if (quality.clipped) warnings.push("Possible clipping");
	else if (quality.rails) warnings.push("Near ADC rail");
	if (quality.lowResolution) warnings.push("Low resolution");
	if (quality.excessNoise) warnings.push("High noise or fast signal");
	return warnings;
}

function formatQualityLine(quality: ChannelQuality, display: boolean) {
	const {
		channel,
		valid,
		missing,
		rails,
		step,
		codeSpan,
		calibration,
		noise,
		clipped,
	} = quality;
	const result = [`CH${channel}`, `${missing} missing`];
	if (!valid) result.push("No valid samples");
	else if (rails === undefined) result.push("No ADC codes");
	else result.push(`${rails} near rail`);
	if (step !== undefined)
		result.push(
			display
				? quantity(step, "V/code")
				: `${Number((step * 1000).toPrecision(4))} mV/code`,
		);
	else if (rails !== undefined) result.push("Step unknown");
	if (codeSpan !== undefined) result.push(`${codeSpan} code span`);
	result.push(calibrationLabels[calibration]);
	if (noise) {
		const voltage = display
			? quantity(noise.sigma, "V", { digits: 3, resolution: step })
			: `${Number((noise.sigma * 1000).toPrecision(3))} mV`;
		const fraction =
			noise.fraction === undefined ? undefined : noise.fraction * 100;
		const percent =
			fraction === undefined
				? ""
				: ` (${display ? quantity(fraction, "%", { digits: 3 }) : `${Number(fraction.toPrecision(3))}%`} of swing)`;
		result.push(`Noise indicator ${voltage}${percent}`);
	}
	if (clipped) result.push(`${clipped} at rail`);
	result.push(...qualityWarnings(quality));
	return result.join(" · ");
}

// Reports and SVG metadata use the original text.
export function qualityLine(quality: ChannelQuality) {
	return formatQualityLine(quality, false);
}

export function displayQualityLine(quality: ChannelQuality) {
	return formatQualityLine(quality, true);
}

export function displayQualitySummary(
	frame: Frame,
	start: number,
	end: number,
) {
	return captureQuality(frame, start, end).map(displayQualityLine);
}

export function qualitySummary(frame: Frame, start: number, end: number) {
	return captureQuality(frame, start, end).map(qualityLine);
}
