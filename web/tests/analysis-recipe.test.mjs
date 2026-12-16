import assert from "node:assert/strict";
import test from "node:test";
import {
	captureRecipe,
	describeRecipe,
	recipeView,
	validateRecipe,
} from "../src/analysis-recipe.ts";
import { displayProcessing } from "../src/processing-data.ts";

function fixture() {
	const frame = {
		name: "Source capture",
		channels: [2, 4],
		us: 0.8,
		values: [new Float64Array(32).fill(7), new Float64Array(32).fill(8)],
		ranges: [0.2, 0.5],
		triggered: true,
		raw: new DataView(new ArrayBuffer(64)),
	};
	const processor = displayProcessing();
	processor.restore({
		mode: "envelope",
		depth: 4,
		persistence: 2,
		filterType: "bandpass",
		lowerHz: 500,
		upperHz: 2_500,
		overlay: true,
		channels: {
			2: {
				invert: true,
				deskewNs: 10,
				gain: 2,
				factor: 5,
				offset: -1,
				unit: "A",
			},
		},
	});
	const view = {
		decoder: {
			mode: "can",
			settings: { wire: "M2", rate: "", threshold: "1", dominant: "low" },
			filter: "frame",
			visible: false,
			second: {
				mode: "i2c",
				settings: { scl: "CH2", sda: "CH3", i2cThreshold: "2" },
			},
			timeline: {
				source: "B",
				address: "0x2a",
				direction: "write",
				response: "ack",
				can: { id: 21, extended: false },
			},
		},
		xy: ["CH4", "M3"],
		first: 4,
		span: 24,
		cursor: 19,
		region: { start: 5, end: 29 },
		gates: [
			{ channel: 2, metric: "rms", start: 0, end: 32 },
			{ channel: "M2", metric: "mean", start: 5, end: 23 },
		],
		voltage: { channel: "M3", y1: -0.5, y2: 2, locked: true },
		shifts: [0.1, -0.3, 0, 0.25, 0, 0, 0],
		math: "1-0",
		extraMath: ["rms(CH4, 2us)", "CH2 * CH4"],
		mathDivisions: [1, 0.2, 0],
		processing: processor.save(),
	};
	return { frame, view };
}

test("recipes round-trip analysis setup onto another capture without storing waveforms", () => {
	const { frame, view } = fixture();
	const recipe = captureRecipe(frame, {
		...view,
		reference: frame.values.map((row) => Array.from(row)),
		comparison: { frame },
		overlay: { ideal: true, difference: true },
	});
	const restored = JSON.parse(JSON.stringify(recipe));
	validateRecipe(restored);
	assert.deepEqual(restored, { channels: [2, 4], us: 0.8, samples: 32, view });
	const other = {
		...frame,
		name: "Target capture",
		values: frame.values.map((row) => row.map((sample) => -sample)),
		ranges: [1, 2],
		triggered: null,
		raw: undefined,
	};
	const applied = recipeView(restored, other);
	assert.deepEqual(applied, view);
	assert.equal(applied.math, "1-0");
	applied.gates[0].end = 3;
	applied.processing.channels[2].factor = 2;
	view.region.start = 7;
	assert.equal(restored.view.gates[0].end, 32);
	assert.equal(restored.view.processing.channels[2].factor, 5);
	assert.equal(recipe.view.region.start, 5);
	assert.match(describeRecipe(restored), /CH2.*CH4.*32.*0\.8/);
});

test("replay diagnoses channel order, sample timing and frame length separately", () => {
	const { frame, view } = fixture();
	const recipe = captureRecipe(frame, view);
	assert.throws(
		() => recipeView(recipe, { ...frame, channels: [4, 2] }),
		/channels.*CH2.*CH4/i,
	);
	assert.throws(
		() => recipeView(recipe, { ...frame, us: 0.4 }),
		/interval.*0\.8.*0\.4/i,
	);
	assert.throws(
		() =>
			recipeView(recipe, {
				...frame,
				values: [new Float64Array(64), new Float64Array(64)],
			}),
		/length.*32.*64/i,
	);
});

test("recipe validation rejects unknown fields and malformed nested analysis settings", () => {
	const { frame, view } = fixture();
	const recipe = captureRecipe(frame, view);
	const edits = [
		(r) => {
			r.commands = [];
		},
		(r) => {
			r.channels = [4, 2];
		},
		(r) => {
			r.us = Infinity;
		},
		(r) => {
			r.samples = 18;
		},
		(r) => {
			r.view.cursor = 28;
		},
		(r) => {
			r.view.reference = [];
		},
		(r) => {
			r.view.comparison = {};
		},
		(r) => {
			r.view.extraMath = new Array(2);
		},
		(r) => {
			r.view.shifts[2] = NaN;
		},
		(r) => {
			r.view.math = "1-1";
		},
		(r) => {
			r.view.region = { start: 5, end: 5 };
		},
		(r) => {
			r.view.voltage.channel = "CH3";
		},
		(r) => {
			r.view.xy[0] = "M4";
		},
		(r) => {
			r.view.gates[0].metric = "toString";
		},
		(r) => {
			r.view.gates[0].signal = [7];
		},
		(r) => {
			r.view.decoder.second.settings.raw = [7];
		},
		(r) => {
			r.view.decoder.timeline.can.signal = [7];
		},
		(r) => {
			r.view.decoder.signal = [7];
		},
		(r) => {
			r.view.processing.channels[2].samples = [7];
		},
		(r) => {
			r.view.processing.channels[2].factor = 0;
		},
		(r) => {
			r.view.processing.lowerHz = 0;
		},
		(r) => {
			delete r.view.processing.channels[2].gain;
		},
	];
	for (const edit of edits) {
		const invalid = structuredClone(recipe);
		edit(invalid);
		assert.throws(() => validateRecipe(invalid), /recipe/i, String(edit));
	}
});

test("reference-backed formulas cannot be saved or imported, but custom math can", () => {
	const { frame, view } = fixture();
	const custom = { ...view, math: "custom", expression: "CH2 + CH4" };
	const recipe = captureRecipe(frame, custom);
	assert.equal(recipeView(recipe, frame).expression, custom.expression);
	assert.throws(
		() => captureRecipe(frame, { ...custom, expression: "abs(ref2)" }),
		/reference/i,
	);
	recipe.view.extraMath[1] = "REF4 - CH4";
	assert.throws(() => validateRecipe(recipe), /reference/i);
});
