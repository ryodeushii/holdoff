import assert from "node:assert/strict";
import test from "node:test";
import { printColors } from "../src/plot-export.ts";
import { plotMetadata } from "../src/plot-export-data.ts";

const frame = {
	name: "Pulse",
	channels: [3, 4],
	values: [new Float64Array(9), new Float64Array(9)],
	us: 0.125,
	ranges: [0.2, 0.5],
	setup: "CH3 0.2 V/div DC ×10 · CH4 0.5 V/div AC ×1",
	triggered: true,
	trigger: { channel: 4, sample: 4, falling: false, level: 0.3 },
};

const view = {
	first: 2,
	span: 5,
	cursor: 5,
	shifts: [0, 0, 0, 0, 0],
	math: "",
	processing: { channels: { 3: { gain: 2, factor: -5, offset: 2 } } },
	region: { start: 5, end: 9 },
	voltage: { channel: 3, y1: 8, y2: -4, locked: false },
};

const display = {
	interval: "5 pts · 625 ns · 125 ns/div",
	processing: "Envelope (4/8 aligned) · Persistence 2/4 · Display IIR low-pass",
	channels: [
		{
			label: "CH3",
			unit: "kPa",
			cursor: "2.100",
			a: "2.100",
			b: "—",
			delta: "—",
		},
		{
			label: "CH4",
			unit: "V",
			cursor: "3.100",
			a: "3.100",
			b: "—",
			delta: "—",
		},
	],
};

test("plot evidence keeps the visible interval distinct from a selection extending past it", () => {
	const { timing, details } = plotMetadata(frame, view, display);
	assert.match(timing, /Visible 0\.25–0\.875 µs · 125 ns\/div/);
	assert.match(
		details.join("\n"),
		/A 0\.625 µs · B 1\.125 µs · Δt 0\.5 µs · 1\/Δt 2 MHz · 4 samples/,
	);
	assert.match(details.join("\n"), /CH4 rising at 0\.3 V · nominal T 0\.5 µs/);
});

test("plot evidence preserves transformed readings, cursor units, and recorded probe factors", () => {
	const { details } = plotMetadata(frame, view, display);
	const evidence = details.join("\n");
	assert.match(evidence, /CH3 0\.2 V\/div DC ×10 · CH4 0\.5 V\/div AC ×1/);
	assert.match(
		evidence,
		/Envelope \(4\/8 aligned\) · Persistence 2\/4 · Display IIR low-pass/,
	);
	assert.match(
		evidence,
		/CH3 · 0\.5 kPa\/div · Cursor 2\.100 kPa · A 2\.100 kPa · B — · B − A —/,
	);
	assert.match(evidence, /Y1 8 kPa · Y2 -4 kPa · Δ 12 kPa/);
});

test("sparse math cursor gets units from its trace, not its ordinal position", () => {
	const channels = [
		...display.channels,
		{ label: "M3", cursor: "0", a: "0", b: "—", delta: "—", unit: "J" },
	];
	const plot = plotMetadata(
		frame,
		{ ...view, voltage: { ...view.voltage, channel: "M3" } },
		{ ...display, channels },
	);
	assert.match(plot.details.join("\n"), /M3 · Y1 8 J · Y2 -4 J · Δ 12 J/);
});
test("plot evidence does not turn the visible extent into a measurement selection", () => {
	const { details } = plotMetadata(
		frame,
		{ ...view, region: undefined },
		display,
	);
	assert.match(details.join("\n"), /Time cursor 0\.625 µs/);
	assert.doesNotMatch(details.join("\n"), /Δt| · A |B − A/);
});

test("light print darkens trace ink more than the graticule without flattening channel color or opacity", () => {
	const pixels = Uint8ClampedArray.of(
		48,
		47,
		43,
		255, // Graticule.
		102,
		225,
		204,
		255, // CH3.
		246,
		188,
		104,
		255, // CH4.
		174,
		151,
		255,
		38, // Selection fill.
	);
	printColors(pixels);
	const [grid, , , , tealR, tealG, tealB, , amberR, amberG, amberB] = pixels;
	assert.ok(grid >= 190);
	assert.ok(tealG > tealB && tealB > tealR && tealG < 135);
	assert.ok(amberR > amberG && amberG > amberB && amberR < 135);
	assert.equal(pixels[15], 38);
});
