import assert from "node:assert/strict";
import test from "node:test";
import { pinchView } from "../src/pinch.ts";

const start = { first: 1000, span: 2000 };
const from = { middle: 0.25, distance: 100 };

test("spreading the fingers zooms in around the sample under them", () => {
	const view = pinchView(
		start,
		from,
		{ middle: 0.25, distance: 200 },
		8192,
		32,
	);
	assert.deepEqual(view, { span: 1000, first: 1250 });
	// Sample 1500 was at a quarter of the plot and still is.
	assert.equal(view.first + 0.25 * view.span, 1500);
});

test("moving both fingers without changing their distance pans", () => {
	assert.deepEqual(
		pinchView(start, from, { middle: 0.5, distance: 100 }, 8192, 32),
		{ span: 2000, first: 500 },
	);
});

test("the view stays inside the record and above the minimum span", () => {
	assert.deepEqual(
		pinchView(start, from, { middle: 0.25, distance: 1 }, 8192, 32),
		{ span: 8192, first: 0 },
	);
	assert.deepEqual(
		pinchView(start, from, { middle: 0.25, distance: 100_000 }, 8192, 32),
		{ span: 32, first: 1492 },
	);
	assert.deepEqual(
		pinchView(start, from, { middle: -3, distance: 100 }, 8192, 32),
		{ span: 2000, first: 6192 },
	);
});
