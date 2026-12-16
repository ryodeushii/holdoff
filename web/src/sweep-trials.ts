import { csvField } from "./lab-data.ts";
import { sameConversion, sameInput } from "./response.ts";
import type { SweepRecord, SweepTrial } from "./sweep-file.ts";

type TrialSummary = {
	trials: (SweepTrial & { excluded?: string })[];
	count: number;
	gainMean?: number;
	gainSigma?: number;
	phaseMean?: number;
	phaseSigma?: number;
};

const radiansPerDegree = Math.PI / 180;

export function trialSummary(
	original: SweepTrial,
	repeats: SweepTrial[],
): TrialSummary {
	const summary: TrialSummary = { trials: [], count: 0 };
	const settings = original.point.evidence;
	let gainMean = 0,
		gainM2 = 0,
		phaseOrigin = 0,
		sinSum = 0,
		cosSum = 0;

	function add(trial: SweepTrial) {
		const { evidence, issue, gainDb, phaseDeg } = trial.point;
		function exclude(excluded: string) {
			summary.trials.push({ ...trial, excluded });
		}
		if (issue) return exclude(issue);
		if (!evidence?.fittedSamples) return exclude("Missing fit evidence");
		if (trial.vpp !== original.vpp || trial.offset !== original.offset)
			return exclude("Requested Vpp or DC offset differs");
		if (!settings) return exclude("Missing original input settings");
		if (
			evidence.timeUs !== settings.timeUs ||
			!sameConversion(evidence, settings) ||
			!sameInput(evidence.reference, settings.reference) ||
			!sameInput(evidence.response, settings.response)
		)
			return exclude("Input settings or timebase differ");
		if (gainDb === undefined || phaseDeg === undefined)
			return exclude("Missing gain or phase measurement");

		summary.trials.push(trial);
		const count = ++summary.count;
		const delta = gainDb - gainMean;
		gainMean += delta / count;
		gainM2 += delta * (gainDb - gainMean);
		if (count === 1) phaseOrigin = phaseDeg;
		const phase = (phaseDeg - phaseOrigin) * radiansPerDegree;
		sinSum += Math.sin(phase);
		cosSum += Math.cos(phase);
	}

	add(original);
	for (const repeat of repeats)
		if (repeat.point.hz === original.point.hz) add(repeat);

	const { count } = summary;
	if (!count) return summary;
	summary.gainMean = gainMean;
	if (count > 1) summary.gainSigma = Math.sqrt(gainM2 / count);
	const resultant = Math.hypot(sinSum, cosSum) / count;
	// Opposing unit vectors can leave a floating-point residue after canceling.
	if (resultant > Number.EPSILON) {
		const mean = phaseOrigin + Math.atan2(sinSum, cosSum) / radiansPerDegree;
		summary.phaseMean =
			mean >= 180 ? mean - 360 : mean < -180 ? mean + 360 : mean;
		if (count > 1)
			summary.phaseSigma =
				resultant < 1
					? Math.sqrt(-2 * Math.log(resultant)) / radiansPerDegree
					: 0;
	}
	return summary;
}

export function trialsCsv({
	points,
	repeats = [],
	vpp,
	offset,
}: SweepRecord): string {
	const lines = [
		"frequency_hz,trial,requested_vpp,requested_offset_v,point_elapsed_ms,reference_vpp,response_vpp,gain_db,phase_deg,valid_count,gain_mean_db,gain_sigma_db,phase_mean_deg,phase_sigma_deg,exclusion",
	];
	for (const point of points) {
		const { trials, count, gainMean, gainSigma, phaseMean, phaseSigma } =
			trialSummary({ point, vpp, offset }, repeats);
		for (const [i, trial] of trials.entries()) {
			const { hz, elapsedMs, referenceVpp, responseVpp, gainDb, phaseDeg } =
				trial.point;
			lines.push(
				[
					hz,
					i + 1,
					trial.vpp,
					trial.offset,
					elapsedMs,
					referenceVpp,
					responseVpp,
					gainDb,
					phaseDeg,
					count,
					gainMean,
					gainSigma,
					phaseMean,
					phaseSigma,
					csvField(trial.excluded),
				].join(","),
			);
		}
	}
	return `${lines.join("\r\n")}\r\n`;
}
