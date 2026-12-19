import assert from "node:assert/strict";
import test from "node:test";
import { loadLayouts, presets, standard } from "../src/layout-data.ts";

const read = (layout) =>
	loadLayouts(JSON.stringify([{ name: "Power rail", layout }]), ["fft", "pwm"]);
test("named layouts preserve dimensions, physical aliases, choices and colors", () => {
	const layout = {
		...standard,
		width: 640,
		// Saved before the tools moved beside the plot; the value is ignored.
		height: 84,
		names: ["", "", "Rail", "Calibration"],
		colors: ["#ffffff", "#f28eae", "#66e1cc", "#f6bc68"],
		favorites: ["frequency", "rms"],
	};
	assert.deepEqual(read(layout)[0].layout, layout);
	assert.deepEqual(
		loadLayouts(JSON.stringify(presets), ["fft", "pwm"]),
		presets,
	);
});
test("unsafe targets, unusable dimensions and unreadable preferences cannot restore", () => {
	for (const patch of [
		{ mode: "generator" },
		{ mode: "__proto__" },
		{ pane: "run" },
		{ analysis: "invalid" },
		{ width: 641 },
		{ colors: ["#000000", ...standard.colors.slice(1)] },
		{ favorites: ["unknown"] },
		{ favorites: [] },
		{ names: ["only one"] },
	])
		assert.throws(() => read({ ...standard, ...patch }), /Invalid/);
});
