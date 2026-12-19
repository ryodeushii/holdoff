import assert from "node:assert/strict";
import test from "node:test";
import { tickDigits } from "../src/axis-zoom.ts";

const labels = (low, high, ticks, least) => {
	const digits = tickDigits(low, high, ticks, least);
	return Array.from({ length: ticks + 1 }, (_, i) =>
		Number((low + ((high - low) * i) / ticks).toPrecision(digits)),
	);
};

test("a full-span axis keeps the default precision", () => {
	assert.equal(tickDigits(0, 625_000, 4), 4);
	assert.equal(tickDigits(-6, 6, 4, 3), 3);
});

test("a narrow span far from zero still gets distinct tick labels", () => {
	// Eight 305 Hz bins near 217 kHz: four digits would print 217.3 kHz twice.
	const ticks = labels(216_674.8, 219_116.2, 4);
	assert.equal(new Set(ticks).size, 5);
	assert.deepEqual(ticks, [216670, 217290, 217900, 218510, 219120]);
	assert.equal(new Set(labels(1.25001, 1.25009, 4)).size, 5);
	assert.equal(new Set(labels(-0.50004, -0.5, 4, 3)).size, 5);
});

test("an empty span falls back to the default", () => {
	assert.equal(tickDigits(3, 3, 4), 4);
	assert.equal(tickDigits(0, 0, 4, 3), 3);
});
