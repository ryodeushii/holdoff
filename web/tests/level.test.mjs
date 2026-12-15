import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVolts } from "../src/level.ts";

test("threshold accepts signed engineering voltages and preserves volts by default", () => {
	for (const [text, expected] of [
		["-500 mV", -0.5],
		["1e-3 V", 0.001],
		["+.5", 0.5],
		["2000µV", 0.002],
		["1kV", 1000],
		["0", 0],
	])
		assert.equal(parseVolts(text), expected);
	for (const text of ["", "1 MHz", "35 mA", "1 MV", "1.2.3", "1/3"])
		assert.ok(Number.isNaN(parseVolts(text)));
});
