import { type AnalysisRecipe, validateRecipe } from "./analysis-recipe.ts";
import { validTable } from "./arb.ts";
import { durationMs, type Generator, maxCycles } from "./burst.ts";
import { maxInspectionBytes, parseInspection } from "./inspection.ts";
import { probeFactors, type Settings, validate } from "./settings.ts";
import {
	defaultMinimumCycles,
	frequencies,
	maxSweepPoints,
	type SweepPlan,
} from "./sweep.ts";
import { type SwitchingSpec, validateSwitching } from "./switching.ts";

type ExperimentGenerator = { wave: Generator; continuous: boolean };
export type ExperimentSweep = Omit<SweepPlan, "switching"> & {
	switching: boolean;
	thresholds: SwitchingSpec;
};
export type Experiment = {
	acquisition: Settings;
	generator: ExperimentGenerator;
	sweep: ExperimentSweep;
	analysis?: AnalysisRecipe;
	inspection?: string;
};

const legacy = "open-hantek/experiment-1";
const format = "open-hantek/experiment-2";
const setupLimit = 256 * 1024;
export const maxExperimentBytes = setupLimit + maxInspectionBytes;

function validateExperiment({
	acquisition,
	generator,
	sweep,
	analysis,
	inspection,
}: Experiment) {
	if (analysis !== undefined) validateRecipe(analysis);
	if (inspection !== undefined) {
		if (typeof inspection !== "string") throw Error("Invalid experiment test.");
		parseInspection(inspection);
	}
	if (
		!Array.isArray(acquisition?.channels) ||
		acquisition.legacyScale !== undefined ||
		acquisition.channels.some(
			(channel) => !probeFactors.includes(channel?.probe),
		) ||
		(acquisition.roll !== undefined && typeof acquisition.roll !== "boolean") ||
		(acquisition.pretrigger !== undefined &&
			!Number.isInteger(acquisition.pretrigger)) ||
		(acquisition.alternate !== undefined && !acquisition.alternate) ||
		(acquisition.mode !== undefined && !acquisition.mode) ||
		(acquisition.mode?.kind === "video" &&
			(!Number.isInteger(acquisition.mode.line) || acquisition.mode.line < 1))
	)
		throw new Error("Invalid acquisition or trigger settings.");
	validate(acquisition);

	if (!generator?.wave || typeof generator.continuous !== "boolean")
		throw new Error("Invalid generator settings.");
	const { wave, continuous } = generator;
	if (
		(wave.duty !== undefined && wave.shape !== "Square") ||
		(wave.symmetry !== undefined && wave.shape !== "Triangle") ||
		(wave.steps !== undefined && wave.shape !== "Staircase")
	)
		throw new Error("Waveform options do not match the generator shape.");
	if (
		continuous &&
		(!Number.isInteger(wave.cycles) ||
			wave.cycles < 1 ||
			wave.cycles > maxCycles)
	)
		throw new Error(`Use 1–${maxCycles} whole cycles in the generator draft.`);
	if (
		wave.shape !== "Arbitrary" &&
		wave.table !== undefined &&
		!validTable(wave.table)
	)
		throw new Error("Invalid arbitrary waveform table.");
	durationMs(wave, continuous);

	if (
		typeof sweep?.log !== "boolean" ||
		typeof sweep.switching !== "boolean" ||
		!sweep.thresholds?.drive ||
		!sweep.thresholds.output ||
		(sweep.reference === null &&
			sweep.response === null &&
			sweep.minimumCycles !== defaultMinimumCycles)
	)
		throw new Error("Invalid sweep settings or switching thresholds.");
	if (sweep.count < 2) throw new Error(`Use 2–${maxSweepPoints} whole points.`);
	const { switching, thresholds, ...plan } = sweep;
	if (!switching) validateSwitching(thresholds);
	frequencies({
		...plan,
		switching: switching
			? { spec: thresholds, duty: wave.duty ?? 50, phase: wave.phase ?? 0 }
			: undefined,
	});
}

export function saveExperiment(experiment: Experiment): string {
	validateExperiment(experiment);
	const { acquisition, generator, sweep, analysis, inspection } = experiment;
	const text = JSON.stringify({
		format: analysis || inspection ? format : legacy,
		acquisition,
		generator,
		sweep,
		analysis,
		inspection: inspection ? JSON.parse(inspection) : undefined,
	});
	checkSize(text, !!analysis || !!inspection);
	return text;
}

function checkSize(text: string, extended: boolean) {
	if (
		new TextEncoder().encode(text).length >
		(extended ? maxExperimentBytes : setupLimit)
	)
		throw Error(
			`Experiment setup exceeds ${extended ? "2.25 MiB" : "256 KiB"}.`,
		);
}

export function loadExperiment(text: string): Experiment {
	if (text.length > maxExperimentBytes)
		throw new Error("Experiment setup exceeds 2.25 MiB.");
	let data: Omit<Experiment, "inspection"> & {
		format: string;
		inspection?: unknown;
	};
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error("Invalid experiment setup JSON.");
	}
	if (data?.format !== format && data?.format !== legacy)
		throw new Error("Choose an Open Hantek experiment setup file.");
	checkSize(text, data.format === format);
	const { acquisition, generator, sweep, analysis, inspection } = data;
	const experiment: Experiment = { acquisition, generator, sweep };
	if (
		data.format === legacy &&
		(analysis !== undefined || inspection !== undefined)
	)
		throw Error("Analysis and tests require experiment format 2.");
	if (analysis !== undefined) experiment.analysis = analysis;
	if (inspection !== undefined)
		experiment.inspection = JSON.stringify(inspection);
	if (data.format === format && !analysis && !experiment.inspection)
		throw Error("Experiment setup lacks analysis or test definitions.");
	validateExperiment(experiment);
	return experiment;
}
