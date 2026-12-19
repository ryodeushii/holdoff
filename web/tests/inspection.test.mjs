import assert from "node:assert/strict";
import test from "node:test";
import { auditFrame, auditLimit } from "../src/audit.ts";
import { compareSignals } from "../src/compare-data.ts";
import {
	inspectionLog,
	maxInspectionBytes,
	parseInspection,
	serializeInspection,
} from "../src/inspection.ts";
import { conversionProfile } from "../src/record.ts";
import { defaults } from "../src/settings.ts";

const sample = (values, sequence = 1, us = 1) => ({
	name: "Live frame",
	channels: [4],
	values: [Float64Array.from(values)],
	us,
	ranges: [1],
	triggered: false,
	acquisition: {
		profile: conversionProfile,
		settings: defaults,
		sequence,
		usbCompletedMs: 1_767_225_600_000 + sequence,
	},
});
const gate = {
	channel: 4,
	metric: ["period", "Period", "µs"],
	startUs: 0,
	endUs: 6,
};
const comparison = (frame, overrides = {}) => ({
	frame,
	input: 4,
	reference: 4,
	alignment: "start",
	shiftUs: 0,
	tolerance: 0.25,
	...overrides,
});

test("live and serialized replay keep verdicts and CSV identical despite renamed frames", () => {
	const check = {
		spec: gate,
		settings: defaults,
		comparison: comparison(sample([0, 0, 0, 0, 0, 0]), {
			mode: "overlay",
			count: 3,
			post: 2,
		}),
	};
	const frames = [
		sample([0, 0, 0, 0, 0, 0], 38),
		sample([NaN, 0, 0, 0, 0, 0], 39),
		sample([NaN, 0, 0.75, 0, 0, 0], 40),
	];
	const live = inspectionLog(check);
	const replay = inspectionLog(parseInspection(serializeInspection(check)));
	const actual = frames.map((frame) => live.visit(frame));
	assert.deepEqual(
		actual.map(({ state }) => state),
		["pass", "incomplete", "fail"],
	);
	assert.deepEqual(
		frames.map((frame) => replay.visit({ ...frame, name: "Offline #1" })),
		actual,
	);
	assert.equal(live.firstFailure, 2);
	assert.equal(replay.firstFailure, 2);
	assert.equal(replay.count, 3);
	assert.equal(replay.summary(), live.summary());
	assert.match(
		live.summary(),
		/^FAIL · 3 checked · 1 passed · 1 failed · 1 incomplete$/,
	);
	assert.equal(replay.csv(), live.csv());
	assert.match(live.csv(), /"Reference delta",0\.75,"V"/);
	assert.match(live.csv(), /,40,"2026-01-01T00:00:00\.040Z",2,/);
	assert.doesNotMatch(live.csv(), /Live frame|Offline #1/);
});

test("comparison honors the half-open gate, interpolation, and partial reference coverage", () => {
	const reference = sample([0, 2, NaN, 6], 1, 2);
	const frame = sample([50, 1, 2, 3, 4, 50]);
	const options = comparison(reference);
	assert.equal(compareSignals(frame, reference, options).firstFailure, 0);
	const spec = { ...gate, startUs: 1, endUs: 3 };
	assert.equal(
		inspectionLog({ spec, comparison: options }).visit(frame).state,
		"pass",
	);
	assert.equal(
		inspectionLog({ spec: { ...spec, endUs: 5 }, comparison: options }).visit(
			frame,
		).state,
		"incomplete",
	);
	assert.equal(
		inspectionLog({ spec: { ...spec, endUs: 8 }, comparison: options }).visit(
			frame,
		).state,
		"incomplete",
	);
});

test("metric and mask parity, with a mask hit winning over a gap", () => {
	const frame = sample(
		Array.from({ length: 60 }, (_, i) => (i % 20 < 10 ? 0 : 2)),
		1,
		0.1,
	);
	const spec = { ...gate, lower: 2, upper: 2 };
	assert.equal(
		inspectionLog({ spec }).visit(frame).state,
		auditFrame(frame, spec).state,
	);
	const mask = { startUs: 0.94, endUs: 0.96, minV: 0.9, maxV: 1.1 };
	const masked = { ...spec, mask };
	const gapped = { ...frame, values: [frame.values[0].with(15, NaN)] };
	const log = inspectionLog({ spec: masked });
	const result = log.visit(gapped);
	assert.equal(result.state, auditFrame(gapped, masked).state);
	assert.equal(result.state, "fail");
	assert.equal(result.sample, 9);
	assert.equal(log.firstDisplayReason, "Mask contact near 900 ns (sample 9)");
	assert.equal(log.firstReason, "Mask contact near 0.9 µs (sample 9)");
	assert.equal(
		inspectionLog({
			spec: { ...gate, mask: { ...mask, minV: 5, maxV: 6 } },
		}).visit(gapped).state,
		"incomplete",
	);
});

test("independent failures outrank unresolved checks, and earlier sampled violations win", () => {
	const frame = sample(
		Array.from({ length: 60 }, (_, i) => (i % 20 < 10 ? 0 : 2)),
		1,
		0.1,
	);
	const reference = { ...frame, values: [frame.values[0].with(1, NaN)] };
	const spec = { ...gate, lower: 3 };
	const limit = inspectionLog({ spec, comparison: comparison(reference) });
	assert.equal(limit.visit(frame).reason, "Outside limits");
	assert.match(limit.csv(), /"Period",2,"µs"/);
	const mismatch = { ...reference, values: [reference.values[0].with(2, 1)] };
	const masked = {
		...spec,
		mask: { startUs: 0.94, endUs: 0.96, minV: 0.9, maxV: 1.1 },
	};
	const log = inspectionLog({ spec: masked, comparison: comparison(mismatch) });
	assert.deepEqual(log.visit(frame), {
		state: "fail",
		reason: "Outside reference tolerance",
		sample: 2,
	});
});

test("imported trigger alignment ignores setup defaults and does not infer a missing trigger", () => {
	const ref = {
		...sample([0, 0, 0, 1, 1, 1]),
		triggered: true,
		trigger: { channel: 4, falling: false, level: 0.5, sample: 3 },
	};
	const frame = {
		...sample([0, 0, 1, 1, 1, 1]),
		triggered: true,
		trigger: { ...ref.trigger, sample: 2 },
	};
	const spec = { ...gate, endUs: 5 };
	const restored = parseInspection(
		serializeInspection({
			spec,
			comparison: comparison(ref, { alignment: "trigger" }),
			settings: defaults,
		}),
	);
	const log = inspectionLog(restored);
	assert.equal(log.visit(frame).state, "pass");
	assert.equal(log.visit({ ...frame, triggered: false }).state, "incomplete");
});

test("test files validate the full contract and preserve reference gaps", () => {
	const check = {
		spec: gate,
		settings: defaults,
		comparison: comparison(sample([0, NaN, 1])),
	};
	const text = serializeInspection(check);
	const restored = parseInspection(text);
	assert.deepEqual(restored.settings, defaults);
	assert.deepEqual(
		restored.comparison.frame.values[0],
		Float64Array.of(0, NaN, 1),
	);
	assert.equal(serializeInspection(restored), text);
	for (const corrupt of [
		(data) => {
			data.spec.metric[1] = "Forged label";
		},
		(data) => {
			data.spec.lower = 2;
			data.spec.upper = 1;
		},
		(data) => {
			data.spec.mask = { startUs: 1, endUs: 0, minV: 0, maxV: 1 };
		},
		(data) => {
			data.spec.startUs = -1;
		},
		(data) => {
			data.settings.roll = "true";
		},
		(data) => {
			data.settings.alternate = null;
		},
		(data) => {
			data.comparison.frame.values[0][0] = "0";
		},
		(data) => {
			data.comparison.frame.values[0] = Array(65537).fill(0);
		},
		(data) => {
			data.comparison.reference = 3;
		},
		(data) => {
			data.comparison.tolerance = -1;
		},
		(data) => {
			delete data.comparison;
		},
	]) {
		const invalid = JSON.parse(text);
		corrupt(invalid);
		assert.throws(() => parseInspection(JSON.stringify(invalid)));
	}
	assert.throws(() => serializeInspection({ spec: gate }), /at least one/i);
	assert.throws(
		() => parseInspection("é".repeat(maxInspectionBytes / 2 + 1)),
		/size limit/i,
	);
});

test("an asymmetric envelope round trips and uses aligned time inside the frozen gate", () => {
	const envelope = [
		{ us: 0, below: 0.125, above: 0.75 },
		{ us: 4, below: 0.625, above: 0.25 },
	];
	const reference = sample([0, 0, 0, 0, 0]);
	const check = {
		spec: { ...gate, startUs: 1, endUs: 5 },
		comparison: comparison(reference, { envelope, shiftUs: 1, tolerance: 0 }),
	};
	const text = serializeInspection(check);
	const restored = parseInspection(text);
	assert.deepEqual(restored.comparison.envelope, envelope);
	assert.equal(serializeInspection(restored), text);

	const log = inspectionLog(restored);
	const passing = sample([50, 0.75, -0.25, 0.5, 0.375, 50]);
	assert.equal(log.visit(passing).state, "pass");
	assert.equal(
		log.visit(sample([50, NaN, -0.25, 0.5, 0.375, 50])).state,
		"incomplete",
	);
	const failing = sample([50, NaN, -0.3125, 0.625, 0.375, 50]);
	assert.equal(
		compareSignals(failing, reference, check.comparison).firstFailure,
		2,
	);
	assert.deepEqual(log.visit(failing), {
		state: "fail",
		reason: "Outside reference envelope",
		sample: 2,
	});
	assert.match(log.csv(), /"envelope","Below at 0 µs",0\.125,"V"/);
	assert.match(log.csv(), /"envelope","Above at 4 µs",0\.25,"V"/);
	assert.match(log.csv(), /"fail","Signed reference delta",-0\.3125,"V"/);
	assert.doesNotMatch(log.csv(), /"maximum","Reference delta"/);
});

test("inspection rejects malformed reference envelopes on export and import", () => {
	const check = {
		spec: gate,
		comparison: comparison(sample([0, 0, 0])),
	};
	const p = { us: 0, below: 0, above: 0 };
	const q = { ...p, us: 2 };
	for (const envelope of [
		null,
		[p],
		[q, p],
		[q, q],
		[p, { ...q, us: 2.001 }],
		[p, { ...q, above: -1 }],
		[p, { ...q, below: "0" }],
	]) {
		const invalid = { ...check, comparison: { ...check.comparison, envelope } };
		assert.throws(() => serializeInspection(invalid), /reference envelope/i);
		const data = JSON.parse(serializeInspection(check));
		data.comparison.envelope = envelope;
		assert.throws(
			() => parseInspection(JSON.stringify(data)),
			/reference envelope/i,
		);
	}
});

test("frozen extra limits share the half-open gate and keep independent coverage", () => {
	const square = Array.from({ length: 60 }, (_, i) => (i % 20 < 10 ? 0 : 2));
	const capture = sample(square, 1, 0.1);
	const frame = {
		...capture,
		channels: [1, 4],
		values: [Float64Array.from(square), capture.values[0]],
		ranges: [1, 1],
	};
	const amplitude = {
		channel: 1,
		metric: ["amplitude", "Amplitude", "V"],
		upper: 2,
	};
	const period = { channel: 4, metric: gate.metric, lower: 2 };
	const check = {
		spec: { ...gate, endUs: 5, lower: 2, upper: 2 },
		extraLimits: [amplitude, period],
	};
	const text = serializeInspection(check);
	const restored = parseInspection(text);
	assert.deepEqual(restored.extraLimits, [amplitude, period]);
	assert.equal(serializeInspection(restored), text);

	const log = inspectionLog(restored);
	assert.equal(
		log.visit({
			...frame,
			values: [frame.values[0].with(50, NaN), frame.values[1]],
		}).state,
		"pass",
	);
	assert.equal(log.visit(capture).state, "incomplete");
	const unresolved = Float64Array.from({ length: 60 }, () => NaN);
	const largeSwing = Float64Array.from(square, (value) => value * 2);
	assert.deepEqual(log.visit({ ...frame, values: [largeSwing, unresolved] }), {
		state: "fail",
		reason: "CH1 Amplitude: Outside limits",
	});
	assert.match(log.csv(), /"maximum","CH1 Amplitude",2,"V"/);
	assert.match(log.csv(), /"fail","CH1 Amplitude",4,"V"/);

	// An unresolved extra limit does not short-circuit a later observed failure.
	const extraOnly = inspectionLog({
		spec: gate,
		extraLimits: [
			{ ...amplitude, channel: 2 },
			{ ...period, upper: 1, lower: undefined },
		],
	});
	assert.equal(extraOnly.visit(frame).reason, "CH4 Period: Outside limits");
});

test("a sampled mask or envelope failure takes precedence over extra measurement limits", () => {
	const square = Array.from({ length: 60 }, (_, i) => (i % 20 < 10 ? 0 : 2));
	const frame = sample(square, 1, 0.1);
	const spec = {
		...gate,
		mask: { startUs: 0.94, endUs: 0.96, minV: 0.9, maxV: 1.1 },
	};
	const envelope = [
		{ us: 0, below: 0.25, above: 0.25 },
		{ us: 5.9, below: 0.25, above: 0.25 },
	];
	const extraLimits = [{ channel: 4, metric: gate.metric, lower: 3 }];
	for (const [changedAt, first] of [
		[2, 2],
		[9, 9],
		[15, 9],
	]) {
		const ref = sample(square, 1, 0.1);
		ref.values[0][changedAt] += 1;
		const log = inspectionLog({
			spec,
			extraLimits,
			comparison: comparison(ref, { envelope }),
		});
		const verdict = log.visit(frame);
		assert.equal(verdict.sample, first);
		assert.match(
			verdict.reason,
			changedAt < 9 ? /reference envelope/ : /Mask contact/,
		);
	}
});

test("extra limits reject malformed bounds, targets, and per-limit gates", () => {
	const check = { spec: { ...gate, lower: 1 } };
	const text = serializeInspection(check);
	const limit = { channel: 4, metric: gate.metric, lower: 2 };
	for (const extraLimits of [
		null,
		[null],
		[{ ...limit, lower: undefined }],
		[{ ...limit, upper: 1 }],
		[{ ...limit, startUs: 0 }],
		[{ ...limit, channel: 5 }],
		[{ ...limit, metric: ["phase", "Phase", "°"], reference: 4 }],
		Array(17).fill(limit),
	]) {
		assert.throws(() => serializeInspection({ ...check, extraLimits }));
		assert.throws(() =>
			parseInspection(JSON.stringify({ ...JSON.parse(text), extraLimits })),
		);
	}
});

test("the log stops at the audit limit without changing earlier results", () => {
	const log = inspectionLog({ spec: { ...gate, lower: 1 } });
	assert.match(log.summary(), /^INCOMPLETE · 0 checked/);
	const absent = { ...sample([0, 1]), channels: [1] };
	for (let i = 0; i < auditLimit; i++) log.visit(absent);
	assert.throws(() => log.visit(absent), /32,768/);
	assert.equal(log.count, auditLimit);
	assert.equal(log.firstFailure, undefined);
});
