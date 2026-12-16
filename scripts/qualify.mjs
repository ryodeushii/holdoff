import { readFileSync } from "node:fs";
import { load } from "../web/src/record.ts";
import { captureWindow, defaults } from "../web/src/settings.ts";
import { measureSweepPoint } from "../web/src/sweep.ts";
import { loadSweep } from "../web/src/sweep-file.ts";

const usage = `Usage:
  node scripts/qualify.mjs plateau FILE CHANNEL FIRST END
  node scripts/qualify.mjs periodic FILE CHANNEL NOMINAL_HZ BIN [BIN ...]
  node scripts/qualify.mjs sweep FILE [FILE ...]`;

function adcTrace(file, channel) {
	const { frame } = load(readFileSync(file, "utf8"), file);
	const { channels, raw, triggered, us, values, acquisition } = frame;
	const index = channels.indexOf(+channel);
	if (!raw || index < 0)
		throw new Error("Requested channel has no raw ADC data.");
	const stride = raw.byteLength / values[index].length;
	const offset = stride === 4 ? channels[index] - 1 : index;
	const { firstSample, endSample } = captureWindow(
		values[index].length,
		stride,
		triggered === true,
		acquisition?.settings.roll ?? triggered === null,
	);
	const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
	return {
		getCode: (i) => bytes[i * stride + offset],
		firstSample,
		endSample,
		sampleHz: 1e6 / us,
	};
}

function plateau({ getCode, firstSample, endSample, sampleHz }, first, end) {
	if (
		!Number.isInteger(first) ||
		!Number.isInteger(end) ||
		first < firstSample ||
		end > endSample ||
		end - first < 4
	)
		throw new Error(
			`Use at least four samples within the valid sample window [${firstSample}, ${endSample}).`,
		);
	const classes = Array.from({ length: 4 }, () => ({ count: 0, meanCode: 0 }));
	let nearRail = 0;
	let sum = 0;
	for (let i = first; i < end; i++) {
		const code = getCode(i);
		const entry = classes[i % 4];
		entry.count++;
		entry.meanCode += code;
		sum += code;
		if (code <= 1 || code >= 254) nearRail++;
	}
	const meanCode = sum / (end - first);
	const completeGroups = (end - first) % 4 === 0;
	let min = Infinity;
	let max = -Infinity;
	for (const entry of classes) {
		entry.meanCode /= entry.count;
		// With complete groups each class sees every group baseline once.
		if (completeGroups) entry.meanResidualCode = entry.meanCode - meanCode;
		min = Math.min(min, entry.meanCode);
		max = Math.max(max, entry.meanCode);
	}
	return {
		sampleHz,
		first,
		end,
		classes,
		nearRail,
		meanCode,
		spreadCodes: max - min,
	};
}

function periodic({ getCode, firstSample, endSample, sampleHz }, hz, bins) {
	// Use a common span for all candidate lags, then four observed periods for the DFT.
	const nominal = Math.round(sampleHz / hz);
	const radius = Math.min(16, Math.floor(nominal / 4));
	const firstLag = Math.max(4, nominal - radius);
	const lastLag = Math.min(
		nominal + radius,
		Math.floor((endSample - firstSample) / 5),
	);
	if (
		!Number.isFinite(nominal) ||
		nominal < 4 ||
		firstLag > lastLag ||
		bins.some((bin) => !Number.isInteger(bin) || bin < 1)
	)
		throw new Error(
			"Use positive frequency and bins with at least five complete periods.",
		);
	const count = 4 * lastLag;
	let correlation = -Infinity;
	let periodSamples = firstLag;
	for (let lag = firstLag; lag <= lastLag; lag++) {
		let x = 0,
			y = 0,
			xx = 0,
			yy = 0,
			xy = 0;
		for (let i = firstSample; i < firstSample + count; i++) {
			const a = getCode(i),
				b = getCode(i + lag);
			x += a;
			y += b;
			xx += a * a;
			yy += b * b;
			xy += a * b;
		}
		const score =
			(count * xy - x * y) /
			Math.sqrt((count * xx - x * x) * (count * yy - y * y));
		if (
			score > correlation ||
			(score === correlation &&
				Math.abs(lag - nominal) < Math.abs(periodSamples - nominal))
		) {
			correlation = score;
			periodSamples = lag;
		}
	}
	if (!Number.isFinite(correlation))
		throw new Error("No varying periodic signal in the raw ADC data.");
	if (bins.some((bin) => 2 * bin >= periodSamples))
		throw new Error("All bins must be below Nyquist at the observed period.");
	const length = 4 * periodSamples;
	const tones = bins.map((bin) => {
		let re = 0,
			im = 0;
		const step = (2 * Math.PI * bin) / periodSamples;
		for (let i = 0; i < length; i++) {
			const code = getCode(firstSample + i);
			re += code * Math.cos(i * step);
			im += code * Math.sin(i * step);
		}
		return { bin, peakCodes: (2 * Math.hypot(re, im)) / length };
	});
	return {
		sampleHz,
		nominalHz: hz,
		periodSamples,
		measuredHz: sampleHz / periodSamples,
		correlation,
		tones,
	};
}

function sweep(file) {
	const { plan, points } = loadSweep(readFileSync(file, "utf8"));
	if (plan.switching || points.some(({ evidence }) => !evidence))
		throw new Error(`Expected raw sine-sweep evidence in ${file}.`);
	return {
		file,
		points: points.map(
			({ hz, evidence, gainDb: savedGain, phaseDeg: savedPhase }) => {
				const { raw, timeUs, triggered, reference, response } = evidence;
				const settings = {
					...defaults,
					legacyScale: evidence.conversionVersion === 1 ? true : undefined,
					calibration: evidence.calibration,
					timeUs,
					samples: raw.byteLength / 2,
					source: reference.channel - 1,
					channels: defaults.channels.map((channel, i) => {
						if (i + 1 === reference.channel) return reference;
						if (i + 1 === response.channel) return response;
						return { ...channel, enabled: false };
					}),
				};
				const { issue, gainDb, phaseDeg, referenceVpp, responseVpp } =
					measureSweepPoint(raw, settings, triggered, hz, plan.minimumCycles);
				return {
					hz,
					issue,
					referenceVpp,
					responseVpp,
					gainDb,
					phaseDeg,
					phaseEquivalentDelayNs:
						phaseDeg === undefined ? undefined : (-phaseDeg * 1e9) / (360 * hz),
					gainDeltaDb:
						savedGain === undefined || gainDb === undefined
							? undefined
							: gainDb - savedGain,
					phaseDeltaDeg:
						savedPhase === undefined || phaseDeg === undefined
							? undefined
							: ((phaseDeg - savedPhase + 540) % 360) - 180,
				};
			},
		),
	};
}

try {
	const [mode, file, ...args] = process.argv.slice(2);
	let result;
	if (mode === "plateau" && file && args.length === 3)
		result = plateau(adcTrace(file, args[0]), +args[1], +args[2]);
	else if (mode === "periodic" && file && args.length >= 3)
		result = periodic(
			adcTrace(file, args[0]),
			+args[1],
			args.slice(2).map(Number),
		);
	else if (mode === "sweep" && file) result = [file, ...args].map(sweep);
	else throw new Error(usage);
	console.log(JSON.stringify(result, null, 2));
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
