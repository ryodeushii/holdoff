import assert from "node:assert/strict";
import test from "node:test";
import { selectedInputs, selectedView } from "../src/input-view.ts";
import { plotMetadata } from "../src/plot-export-data.ts";
import {
	conversionProfile,
	csvText,
	demo,
	load,
	serialize,
} from "../src/record.ts";
import { defaults, intervalUs } from "../src/settings.ts";

const view = {
	first: 0,
	span: 4096,
	cursor: 97,
	shifts: [0.5, -0.5, 0, 0, 0],
	math: "0-1",
	region: { start: 0, end: 4096 },
	voltage: { channel: 4, y1: -0.125, y2: 2, locked: true },
};

test("input edits hide disabled channels before the next trigger and preserve the original frame", () => {
	const frame = {
		...demo(),
		raw: new DataView(new ArrayBuffer(8192)),
		triggered: true,
		trigger: { channel: 4, level: 0.5, falling: false, sample: 2048 },
	};
	const only = (id) =>
		selectedInputs(frame, {
			channels: defaults.channels.map((c, i) => ({
				...c,
				enabled: i + 1 === id,
			})),
		});
	const three = only(3);
	assert.deepEqual(three.channels, [3]);
	assert.equal(three.values[0], frame.values[0]);
	assert.deepEqual(three.ranges, [0.2]);
	assert.equal(three.raw, undefined);
	assert.equal(three.trigger, undefined);
	assert.equal(three.triggered, null);
	const gates = [{ channel: 4, metric: "rms", start: 20, end: 300 }];
	const subset = selectedView(frame, { ...view, gates }, three);
	assert.equal(subset.voltage, undefined);
	assert.equal(subset.math, "");
	assert.deepEqual(subset.region, view.region);
	const saved = load(serialize(three, subset), "subset.json");
	assert.deepEqual(saved.frame.channels, [3]);
	assert.deepEqual(saved.view.gates, gates);
	const four = only(4);
	assert.equal(four.trigger, frame.trigger);
	assert.equal(four.values[0], frame.values[1]);
	assert.equal(selectedView(frame, view, four).shifts[0], -0.5);
	assert.equal(selectedView(frame, view, four).voltage.channel, 4);
	assert.equal(only(1), undefined);
	assert.equal(selectedInputs(frame, defaults), frame);
	assert.deepEqual(frame.channels, [3, 4]);
	assert.equal(frame.raw.byteLength, 8192);
});
test("decoder replay keeps roles by label, including math, missing inputs and disabled SPI lines", () => {
	const frame = demo();
	const decoder = {
		mode: "spi",
		filter: "0x2a",
		visible: true,
		settings: {
			sclk: "CH4",
			mosi: "M",
			miso: "",
			cs: "CH1",
			spiMode: "3",
			spiOrder: "lsb",
			spiCs: "high",
			spiThreshold: "-2.25e-3",
		},
	};
	const roundTrip = (d) =>
		load(serialize(frame, { ...view, decoder: d }), "spi.json");
	const restored = roundTrip(decoder);
	assert.deepEqual(restored.view.decoder, decoder);
	assert.deepEqual(restored.frame.values, frame.values);
	assert.equal(roundTrip(undefined).view.decoder, undefined);
	for (const patch of [
		{ spiMode: "4" },
		{ spiThreshold: "1e999" },
		{ spiOrder: "bad" },
		{ cs: "CH5" },
		{ sclk: "" },
		{ extra: "0" },
		{ mosi: undefined },
	]) {
		assert.throws(
			() =>
				roundTrip({ ...decoder, settings: { ...decoder.settings, ...patch } }),
			/decoder/,
		);
	}
	for (const patch of [
		{ mode: "constructor" },
		{ visible: 1 },
		{ filter: "x".repeat(4097) },
		{ settings: null },
	])
		assert.throws(() => roundTrip({ ...decoder, ...patch }), /decoder/);
});
test("two decoder slots and typed searches survive sessions without nesting decoders", () => {
	const second = {
		mode: "i2c",
		settings: { scl: "CH3", sda: "CH4", i2cThreshold: "1.25" },
	};
	const timeline = {
		source: "B",
		address: "0x50",
		direction: "write",
		response: "data-nack",
	};
	const decoder = {
		mode: "uart",
		settings: { uart: "CH3", baud: "9600", uartThreshold: "1" },
		filter: "0x",
		second,
		timeline,
	};
	const reopen = (patch) =>
		load(
			serialize(demo(), { ...view, decoder: { ...decoder, ...patch } }),
			"buses.json",
		);
	assert.deepEqual(reopen({}).view.decoder, decoder);
	for (const patch of [
		{ second: null },
		{ second: undefined },
		{ second: { ...second, second } },
		{ second: { ...second, settings: { ...second.settings, sda: "CH6" } } },
		{ timeline: { ...timeline, response: "bad" } },
		{ timeline: { ...timeline, source: "C" } },
	])
		assert.throws(() => reopen(patch), /decoder/);
});
test("independent comparisons preserve raw samples and timing without nesting sessions", () => {
	const frame = demo(),
		source = demo();
	source.name = "Recorded frame 9";
	source.us = 2;
	source.values[1][32] = NaN;
	source.raw = new DataView(new ArrayBuffer(8192));
	source.raw.setUint8(100, 111);
	const comparison = {
		frame: source,
		mode: "delta",
		input: 3,
		reference: 4,
		alignment: "fall",
		shiftUs: -5,
		tolerance: 0.02,
		envelope: [
			{ us: 0, below: 0.1, above: 0.5 },
			{ us: 64, below: 0.3, above: 0.01 },
		],
		count: 3,
		post: 2,
	};
	const text = serialize(frame, { ...view, comparison });
	const restored = load(text, "saved.json").view.comparison;
	assert.equal(restored.frame.raw.getUint8(100), 111);
	assert.deepEqual(restored.frame.values, source.values);
	assert.equal(restored.frame.us, 2);
	assert.deepEqual({ ...restored, frame: source }, comparison);
	for (const patch of [
		{ reference: 1 },
		{ count: 33 },
		{ post: -1 },
		{ mode: "bad" },
		{ alignment: "bad" },
		{ tolerance: -1 },
		{ envelope: [...comparison.envelope].reverse() },
		{ envelope: [...comparison.envelope, { us: 1e6, below: 0, above: 0 }] },
		{ frame: { ...JSON.parse(text).view.comparison.frame, view } },
	]) {
		const bad = JSON.parse(text);
		Object.assign(bad.view.comparison, patch);
		assert.throws(
			() => load(JSON.stringify(bad), "invalid.json"),
			/comparison/,
		);
	}
});
test("session preserves applied pulse settings, clock quality and calibrated scale semantics", () => {
	const settings = {
		...defaults,
		mode: { kind: "pulse", relation: "longer than", widthNs: 100000 },
	};
	const acquisition = {
		profile: conversionProfile,
		settings,
		sequence: 31,
		usbCompletedMs: 123456.75,
	};
	const frame = {
		...demo(),
		acquisition,
		us: intervalUs(settings),
		ranges: [0.2, 0.5],
		raw: new DataView(new ArrayBuffer(8192)),
		triggered: true,
		trigger: { channel: 4, level: 0.5, falling: false, sample: 2048 },
	};
	const saved = load(serialize(frame, view), "pulse.json").frame;
	assert.deepEqual(saved.acquisition, acquisition);
	const old = JSON.parse(serialize(frame, view));
	old.acquisition.profile = "6204BD V1.00/E005 · estimated volts";
	old.acquisition.settings.level = 2.05;
	old.trigger.level = 2.05;
	const original = load(JSON.stringify(old), "legacy.json").frame;
	assert.equal(original.acquisition.settings.legacyScale, true);
	assert.deepEqual(original.values, saved.values);
	assert.deepEqual(original.raw, saved.raw);
	assert.match(
		plotMetadata(saved, view, { interval: "", channels: [], processing: "" })
			.details[0],
		/CH4 positive pulse longer than 100 µs/,
	);
	for (const patch of [
		{ us: 1 },
		{ ranges: [2, 5] },
		{ trigger: { ...frame.trigger, sample: 45 } },
		{ acquisition: { ...acquisition, sequence: 0 } },
		{ acquisition: { ...acquisition, profile: "calibrated" } },
	]) {
		assert.throws(
			() => load(serialize({ ...frame, ...patch }, view), "bad.json"),
			/metadata/,
		);
	}
});
test("sessions preserve up to eight gates in original sample coordinates", () => {
	const frame = demo();
	const gates = [
		{ channel: 3, start: 0, end: 800, metric: "period" },
		{ channel: 4, start: 900, end: 2300, metric: "duty" },
		{ channel: 1, start: 2600, end: 4096, metric: "rms" },
		{ channel: 2, start: 4095, end: 4096, metric: "rms" },
		{ channel: 3, start: 2300, end: 4096, metric: "period" },
		{ channel: 4, start: 100, end: 4000, metric: "duty" },
		{ channel: "CH4", start: 50, end: 800, metric: "stdev" },
		{ channel: "M3", start: 700, end: 1000, metric: "frequency" },
	];
	const zoomed = { ...view, first: 90, span: 40, gates };
	assert.deepEqual(load(serialize(frame, zoomed), "gates.json").view, zoomed);
});
test("older sessions without a gate list still open", () => {
	const frame = demo();
	assert.deepEqual(load(serialize(frame, view), "old.json").view, view);
	const empty = { ...view, gates: [] };
	assert.deepEqual(load(serialize(frame, empty), "empty.json").view, empty);
});
test("sessions reject malformed or out-of-bounds gates", () => {
	const saved = JSON.parse(serialize(demo(), view));
	const gate = { channel: 3, start: 0, end: 4096, metric: "period" };
	for (const gates of [
		null,
		gate,
		[null],
		[{ ...gate, channel: 0 }],
		[{ ...gate, channel: 5 }],
		[{ ...gate, channel: 2.5 }],
		[{ ...gate, start: -1 }],
		[{ ...gate, start: 0.5 }],
		[{ ...gate, start: "0" }],
		[{ ...gate, end: null }],
		[{ ...gate, end: 1.5 }],
		[{ ...gate, end: 4097 }],
		[{ ...gate, start: 5, end: 5 }],
		[{ ...gate, start: 5, end: 4 }],
		[{ ...gate, metric: undefined }],
		[{ ...gate, metric: "toString" }],
		[{ ...gate, metric: ["frequency"] }],
		[{ ...gate, channel: "CH5" }],
		[{ ...gate, channel: "M1" }],
		[{ ...gate, channel: "3" }],
		[{ ...gate, label: "unknown field" }],
		Array(9).fill(gate),
	]) {
		saved.view.gates = gates;
		assert.throws(
			() => load(JSON.stringify(saved), "invalid.json"),
			/measurement gates/,
			JSON.stringify(gates),
		);
	}
});
test("XY axes restore a physical channel against math and reject absent signals", () => {
	const save = (xy, math = view.math) =>
		load(serialize(demo(), { ...view, xy, math }), "xy.json");
	assert.deepEqual(save(["CH4", "M"]).view.xy, ["CH4", "M"]);
	assert.throws(() => save(["CH4", "M"], ""), /Invalid/);
	assert.throws(() => save(["CH1", "CH4"]), /Invalid/);
});
test("sparse derived trace sessions keep axis, Y cursor and scale identities", () => {
	const saved = {
		...view,
		math: "",
		extraMath: ["", "integrate(CH4 * (CH3 / 1Ω))"],
		mathDivisions: [0, 0, 0.001],
		shifts: [0, 0, 0.3, 0, 0, 0, 0],
		voltage: { ...view.voltage, channel: "M3" },
		xy: ["CH4", "M3"],
	};
	const open = (patch) =>
		load(serialize(demo(), { ...saved, ...patch }), "traces.json").view;
	assert.deepEqual(open({}), saved);
	for (const patch of [
		{ extraMath: ["CH4", ""] },
		{ extraMath: ["", "invalid()"] },
		{ extraMath: ["", "CH3", "CH4"] },
		{ mathDivisions: [0, -1, 0] },
		{ xy: ["CH4", "M2"] },
		{ voltage: { ...saved.voltage, channel: "M" } },
	])
		assert.throws(() => open(patch), /Invalid/);
});
test("offline session restores voltage gaps, raw view bytes, math and one-past-end cursors", () => {
	const frame = demo();
	frame.values[0][0] = NaN;
	frame.raw = new DataView(new ArrayBuffer(8196), 4, 8192);
	frame.raw.setUint8(0, 37);
	const restored = load(serialize(frame, view), "saved.json");
	assert.deepEqual(restored.view, view);
	assert.deepEqual(restored.frame.values, frame.values);
	assert.equal(restored.frame.raw.getUint8(0), 37);
	assert.equal(restored.frame.raw.byteLength, 8192);
});
test("voltage cursors require a recorded input and finite levels, older sessions still open", () => {
	const frame = demo();
	for (const override of [{ channel: 2 }, { y1: Infinity }, { y2: "0" }]) {
		assert.throws(
			() =>
				load(
					serialize(frame, {
						...view,
						voltage: { ...view.voltage, ...override },
					}),
					"invalid.json",
				),
			/Invalid/,
		);
	}
	assert.equal(
		load(serialize(frame, { ...view, voltage: undefined }), "old.json").view
			.voltage,
		undefined,
	);
});
test("sessions preserve references, notes and trigger position only inside the record", () => {
	const frame = demo();
	frame.notes = [{ start: 4095, end: 4096, text: "End" }];
	frame.trigger = { channel: 3, level: 0.1, falling: false, sample: 1024 };
	const saved = {
		...view,
		reference: frame.values.map((row) => Array.from(row)),
		math: "custom",
		expression: "CH3 - REF3",
	};
	const restored = load(serialize(frame, saved), "capture.json");
	assert.deepEqual(restored.view, saved);
	assert.deepEqual(restored.frame.notes, frame.notes);
	assert.deepEqual(restored.frame.trigger, frame.trigger);
	assert.throws(() =>
		load(serialize(frame, { ...saved, reference: [[1], [2]] }), "short.json"),
	);
	assert.throws(() =>
		load(
			serialize(
				{ ...frame, trigger: { ...frame.trigger, sample: 4096 } },
				saved,
			),
			"trigger.json",
		),
	);
	assert.throws(() =>
		load(
			serialize(
				{ ...frame, notes: [{ start: 0, end: 4097, text: "Outside" }] },
				saved,
			),
			"note.json",
		),
	);
});
test("fast records retain single nanosecond timing in session and CSV replay", () => {
	const frame = { ...demo(), us: 0.001 };
	const imported = load(serialize(frame, view), "fast.json").frame;
	assert.equal(imported.us, 0.001);
	const csv = load(csvText(imported, 0, 20), "fast.csv").frame;
	assert.equal(csv.us, 0.001);
	assert.deepEqual(csv.values[0], frame.values[0].slice(0, 20));
});
test("selected CSV round-trips timing, physical lanes and missing samples", () => {
	const frame = demo();
	frame.values[1][21] = NaN;
	const csv = csvText(frame, 20, 30);
	const restored = load(csv, "saved.csv").frame;
	assert.equal(restored.us, 0.8);
	assert.deepEqual(restored.channels, [3, 4]);
	assert.deepEqual(
		restored.values,
		frame.values.map((row) => row.slice(20, 30)),
	);
});
test("16,384-sample records round-trip in both session and CSV", () => {
	const size = 16_384;
	const frame = {
		...demo(),
		channels: [1, 2, 3, 4],
		ranges: [1, 1, 1, 1],
		values: [1, 2, 3, 4].map((v) => {
			const samples = new Float64Array(size);
			samples[size - 1] = v;
			return samples;
		}),
		raw: new DataView(new ArrayBuffer(65_536)),
	};
	frame.raw.setUint8(65_535, 252);
	const restored = load(
		serialize(frame, { ...view, span: size, cursor: size - 1 }),
		"deep.json",
	);
	assert.equal(restored.view.cursor, size - 1);
	assert.deepEqual(restored.frame.values, frame.values);
	assert.equal(restored.frame.raw.getUint8(65_535), 252);
	assert.deepEqual(load(csvText(frame), "deep.csv").frame.values, frame.values);
});

test("one lane retains the last sample of a full 64 KiB session and CSV", () => {
	const values = new Float64Array(65536);
	values[65535] = 1.25;
	const frame = {
		...demo(),
		channels: [4],
		ranges: [0.5],
		values: [values],
		raw: undefined,
	};
	assert.equal(
		load(serialize(frame, view), "long.json").frame.values[0][65535],
		1.25,
	);
	assert.equal(load(csvText(frame), "long.csv").frame.values[0][65535], 1.25);
});
test("two-input sessions and CSV reject more than 32,768 samples per input", () => {
	const oversized = {
		...demo(),
		values: [new Float64Array(32_769), new Float64Array(32_769)],
	};
	assert.throws(
		() => load(serialize(oversized, view), "oversized.json"),
		/Invalid/,
	);
	assert.throws(() => load(csvText(oversized), "oversized.csv"), /32,768/);
});

test("native voltage and ADC column pairs preserve channel numbers", () => {
	const csv =
		"time_ns,ch1_adc,ch1_volts,ch2_adc,ch2_volts\n0,128,0,130,0.3\n800,127,-0.1,129,0.2";
	const frame = load(csv, "pair.csv").frame;
	assert.deepEqual(frame.channels, [1, 2]);
	assert.equal(frame.values[0][1], -0.1);
	assert.equal(frame.values[1][0], 0.3);
});
test("out-of-bounds views, invalid samples and discontinuous time are refused", () => {
	const frame = demo();
	assert.throws(
		() => load(serialize(frame, { ...view, cursor: 4096 }), "bad.json"),
		/Invalid/,
	);
	assert.throws(
		() => load("time_ns,ch4_volts\n0,0\n20,1\n80,0", "bad.csv"),
		/timing/,
	);
	assert.throws(
		() => load("time_ns,ch4_volts\n0,0\n20,abc", "bad.csv"),
		/voltage/,
	);
});
