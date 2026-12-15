import assert from "node:assert/strict";
import test from "node:test";
import { prepareWave } from "../src/arb.ts";
import {
	loadExperiment,
	maxExperimentBytes,
	saveExperiment,
} from "../src/experiment-file.ts";
import { defaults } from "../src/settings.ts";
import { defaultSwitching } from "../src/switching.ts";

const experiment = {
	acquisition: {
		...defaults,
		source: 2,
		auto: true,
		pretrigger: 25,
		channels: defaults.channels.map((channel, index) =>
			index === 2 ? { ...channel, bandwidth: true, position: 140 } : channel,
		),
		alternate: { source: 3, falling: true, level: 0.1 },
	},
	generator: {
		continuous: false,
		wave: {
			shape: "Arbitrary",
			hz: 1000,
			vpp: 2,
			offset: 0.25,
			cycles: 64,
			loopback: 4,
			phase: 90,
			table: prepareWave("Reference ramp", [0, 1, 3, 2]),
		},
	},
	sweep: {
		start: 20_000,
		end: 1000,
		count: 9,
		log: true,
		dwellMs: 120.5,
		minimumCycles: 6,
		reference: 3,
		response: 4,
		switching: true,
		thresholds: {
			...defaultSwitching,
			drive: { mode: "percent", low: 15, mid: 40, high: 85 },
			limits: {
				maxDelayUs: 15.5,
				maxRiseUs: 0,
				minDutyPct: 20,
				maxDutyPct: 80,
			},
		},
	},
};

test("portable setup preserves independent scope, arbitrary burst, and switching drafts", () => {
	const restored = loadExperiment(saveExperiment(experiment));
	assert.deepEqual(restored, experiment);
	assert.equal(restored.generator.wave.table.samples[2048], 1);
});

test("an exact descending grid survives setup transfer without interpolation", () => {
	const sweep = {
		...experiment.sweep,
		stepsHz: [20000, 15000, 10000, 5000, 1000],
		count: 5,
	};
	assert.deepEqual(
		loadExperiment(saveExperiment({ ...experiment, sweep })).sweep,
		sweep,
	);
	assert.throws(
		() => saveExperiment({ ...experiment, sweep: { ...sweep, count: 4 } }),
		/list/i,
	);
});
test("portable setup retains switching thresholds while measuring gain and phase", () => {
	const sweep = { ...experiment.sweep, switching: false };
	assert.deepEqual(
		loadExperiment(saveExperiment({ ...experiment, sweep })).sweep,
		sweep,
	);
});

test("opening a setup accepts a pulse trigger with an independent output-only plan", () => {
	const { alternate: _, ...acquisition } = experiment.acquisition;
	const setup = {
		...experiment,
		acquisition: {
			...acquisition,
			mode: { kind: "pulse", relation: "shorter than", widthNs: 128 },
		},
		sweep: {
			...experiment.sweep,
			switching: false,
			minimumCycles: 4,
			reference: null,
			response: null,
		},
	};
	assert.deepEqual(loadExperiment(saveExperiment(setup)), setup);
});

test("rejects malformed, oversized, and foreign files", () => {
	for (const text of [
		"{",
		"null",
		'{"format":"open-hantek/sweep-2"}',
		" ".repeat(maxExperimentBytes + 1),
	])
		assert.throws(() => loadExperiment(text), /setup/i);
});

test("rejects invalid acquisition, generator, and sweep settings", () => {
	const edits = [
		[(setup) => (setup.acquisition.roll = "false"), /acquisition/i],
		[(setup) => (setup.acquisition.alternate.source = 2), /different channel/i],
		[(setup) => (setup.generator.continuous = true), /loopback/i],
		[(setup) => (setup.generator.wave.table.samples[10] = 2), /table/i],
		[(setup) => (setup.sweep.log = "true"), /sweep/i],
		[(setup) => (setup.sweep.response = 3), /different channels/i],
		[
			(setup) => Object.assign(setup.sweep, { end: 20_000, count: 1 }),
			/points/i,
		],
		[
			(setup) =>
				Object.assign(setup.sweep, {
					switching: false,
					thresholds: { ...defaultSwitching, vil: 3 },
				}),
			/VIL/i,
		],
		[
			(setup) => (setup.sweep.thresholds.limits.maxDelayUs = -1),
			/nonnegative time/i,
		],
	];
	for (const [edit, error] of edits) {
		const invalid = JSON.parse(saveExperiment(experiment));
		edit(invalid);
		assert.throws(() => loadExperiment(JSON.stringify(invalid)), error);
	}
});
