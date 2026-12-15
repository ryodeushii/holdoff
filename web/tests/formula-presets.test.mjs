import assert from "node:assert/strict";
import test from "node:test";
import {
	decodeFormulaPresets,
	presetLimit,
	withFormulaPreset,
} from "../src/formula-presets.ts";

test("named formulas survive reload, update in place and may share an expression", () => {
	const first = withFormulaPreset([], "  Shunt current  ", " CH1 / 4R7 ");
	const both = withFormulaPreset(first.presets, "Motor current", "CH1 / 4R7");
	const updated = withFormulaPreset(
		both.presets,
		"Bench shunt",
		"CH2 / 4R7",
		0,
	);
	assert.deepEqual(decodeFormulaPresets(JSON.stringify(updated.presets)), [
		{ name: "Bench shunt", expression: "CH2 / 4R7" },
		{ name: "Motor current", expression: "CH1 / 4R7" },
	]);
	assert.equal(first.presets[0].name, "Shunt current");
	assert.match(
		withFormulaPreset(updated.presets, "bench shunt", "CH3").error,
		/already/,
	);
});

test("long legacy formulas with the same opening remain distinct", () => {
	const prefix = "CH1 + ".repeat(9);
	const original = [`${prefix}CH2`, `${prefix}CH3`];
	const presets = decodeFormulaPresets(JSON.stringify(original));
	assert.deepEqual(
		presets.map(({ expression }) => expression),
		original,
	);
	assert.notEqual(presets[0].name, presets[1].name);
});

test("the library restores old formulas but skips unsafe, malformed and duplicate entries", () => {
	const payload = JSON.stringify([
		"CH2 - CH1",
		{ name: "Timing", expression: "delay(CH1, 50ns)" },
		{ name: "timing", expression: "CH3" },
		{ name: "Incompatible", expression: "CH1 + 1s" },
		{ name: "Unsafe", expression: "(CH1).constructor" },
		{ name: "Wrong type", expression: 5 },
	]);
	assert.deepEqual(decodeFormulaPresets(payload), [
		{ name: "CH2 - CH1", expression: "CH2 - CH1" },
		{ name: "Timing", expression: "delay(CH1, 50ns)" },
	]);
	assert.deepEqual(decodeFormulaPresets("[{"), []);
	assert.deepEqual(decodeFormulaPresets(" ".repeat(100_000)), []);
});

test("new presets need a plain name and a valid expression; a full library still allows updates", () => {
	const presets = decodeFormulaPresets(
		JSON.stringify(
			Array.from({ length: presetLimit + 1 }, (_, index) => ({
				name: `Preset ${index + 1}`,
				expression: "CH1",
			})),
		),
	);
	assert.equal(presets.length, presetLimit);
	assert.match(withFormulaPreset(presets, "Another", "CH2").error, /Limit/);
	assert.match(withFormulaPreset(presets, "", "CH2", 0).error, /name/);
	assert.match(
		withFormulaPreset(presets, "Line\nbreak", "CH2", 0).error,
		/name/,
	);
	assert.match(
		withFormulaPreset(presets, "Good name", "CH2 + 1s", 0).error,
		/Cannot add/,
	);
	assert.deepEqual(
		withFormulaPreset(presets, "First preset", "CH2", 0).presets[0],
		{
			name: "First preset",
			expression: "CH2",
		},
	);
});
