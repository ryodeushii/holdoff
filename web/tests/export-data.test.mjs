import assert from "node:assert/strict";
import test from "node:test";
import { voltageArray, voltagePlot } from "../src/export-data.ts";

const frame = {
	channels: [3, 4],
	us: 0.8,
	ranges: [1, 1],
	values: [Float64Array.of(9, 1, NaN, 2), Float64Array.of(8, -1, 0, 3)],
};
test("binary selection retains absolute time, physical input order and gaps", () => {
	const bytes = voltageArray(frame, 1, 3);
	const view = new DataView(bytes.buffer);
	const start = 10 + view.getUint16(8, true);
	assert.match(
		new TextDecoder().decode(bytes.subarray(10, start)),
		/'shape': \(2, 3\)/,
	);
	assert.deepEqual(
		Array.from({ length: 6 }, (_, i) => view.getFloat64(start + 8 * i, true)),
		[800, 1, -1, 1600, NaN, 0],
	);
});
test("vector export splits paths at missing samples", () => {
	const svg = voltagePlot(frame, 1, 4);
	assert.match(svg, /CH3/);
	assert.match(svg, /CH4/);
	assert.doesNotMatch(svg, /NaN/);
	assert.match(svg, /M96\.000 [\d.]+h0M816\.000/);
});
