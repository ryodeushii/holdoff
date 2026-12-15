import assert from "node:assert/strict";
import test from "node:test";
import { preset } from "../src/burst.ts";
import { defaults, intervalUs } from "../src/settings.ts";
import {
	frequencies,
	measureSweepPoint,
	sweep,
	sweepCapture,
} from "../src/sweep.ts";

const output = {
	start: 1,
	end: 25_000_000,
	count: 2,
	log: false,
	dwellMs: 10,
	minimumCycles: 4,
	reference: null,
	response: null,
};
const measured = {
	...output,
	start: 32,
	end: 12_000_000,
	reference: 4,
	response: 2,
};

test("stepped sweeps include both limits and preserve direction", () => {
	assert.deepEqual(frequencies(output), [1, 25_000_000]);
	assert.deepEqual(frequencies(measured), [32, 12_000_000]);
	assert.deepEqual(
		frequencies({ ...output, start: 11, end: 1, count: 4 }),
		[11, 8, 4, 1],
	);
	assert.deepEqual(
		frequencies({ ...output, start: 1, end: 1000, count: 4, log: true }),
		[1, 10, 100, 1000],
	);
	assert.deepEqual(
		frequencies({ ...output, start: 1000, end: 1, count: 4, log: true }),
		[1000, 100, 10, 1],
	);
});

test("invalid sweep bounds, counts, dwell and channels are rejected", () => {
	for (const patch of [
		{ start: 0 },
		{ end: 25_000_001 },
		{ start: 1.5 },
		{ end: NaN },
		{ count: 1 },
		{ count: 129 },
		{ count: 2.5 },
		{ dwellMs: 9 },
		{ dwellMs: 10_001 },
		{ dwellMs: NaN },
		{ reference: 1 },
		{ response: 2 },
		{ reference: 0, response: 2 },
		{ reference: 1, response: 5 },
		{ reference: 1, response: 1 },
	])
		assert.throws(() => frequencies({ ...output, ...patch }));
	assert.throws(() => frequencies({ ...measured, start: 31 }), /32 Hz/);
	assert.throws(() => frequencies({ ...measured, end: 12_000_001 }), /12 MHz/);
	assert.throws(
		() => frequencies({ ...output, start: 100, end: 100 }),
		/repeat/i,
	);
	assert.throws(
		() => frequencies({ ...output, start: 100, end: 101, count: 3 }),
		/repeat/i,
	);
	assert.throws(
		() => frequencies({ ...output, start: 1, end: 100, count: 20, log: true }),
		/repeat/i,
	);
});

test("exact lists preserve measured frequencies and direction, rejecting ambiguous plans", () => {
	const stepsHz = [
		1000, 2000, 5000, 10000, 15000, 20000, 25000, 30000, 40000, 50000, 75000,
		100000,
	];
	const plan = {
		...measured,
		stepsHz,
		start: 1000,
		end: 100000,
		count: stepsHz.length,
		log: true,
	};
	assert.deepEqual(frequencies(plan), stepsHz);
	const reverse = stepsHz.toReversed();
	assert.deepEqual(
		frequencies({ ...plan, start: 100000, end: 1000, stepsHz: reverse }),
		reverse,
	);
	for (const steps of [
		null,
		{},
		[],
		reverse,
		stepsHz.with(3, 5000),
		stepsHz.with(4, 1234),
		stepsHz.with(5, 20000.1),
		stepsHz.with(0, 2000),
		stepsHz.with(-1, 500000),
	])
		assert.throws(() => frequencies({ ...plan, stepsHz: steps }));
});
test("single-frequency plans are reserved for measured repeats", () => {
	assert.deepEqual(
		frequencies({ ...measured, start: 100, end: 100, count: 1 }),
		[100],
	);
	assert.throws(() => frequencies({ ...measured, count: 1 }));
	assert.throws(() => frequencies({ ...output, end: 1, count: 1 }));
});

test("a measured sweep requires an explicit whole cycle minimum independent of dwell", () => {
	for (const minimumCycles of [undefined, 3, 33, 4.5, NaN])
		assert.throws(
			() => frequencies({ ...measured, minimumCycles }),
			/4–32.*cycles/i,
		);
	assert.deepEqual(
		frequencies({ ...measured, minimumCycles: 32, dwellMs: 10 }),
		[32, 12_000_000],
	);
});

test("capture depth adapts to resolve the requested cycles at both sweep limits", () => {
	for (const hz of [32, 937, 6_000_000, 12_000_000]) {
		const capture = sweepCapture(hz, 32);
		const sampleUs = intervalUs(capture);
		const sampleSpan =
			capture.samples - 17 - (capture.samples === 32768 ? 4 : 0);
		assert.ok((sampleSpan * sampleUs * hz) / 1e6 >= 32);
		assert.ok(1e6 / (sampleUs * hz) >= 12);
		assert.ok(capture.samples <= 32768);
	}
	assert.ok(sweepCapture(32, 32).samples > sweepCapture(32, 4).samples);
});

const settings = {
	...defaults,
	channels: defaults.channels.map((channel, i) => ({
		...channel,
		enabled: i === 1 || i === 3,
		volts: i === 3 ? 0.2 : 0.1,
		probe: i === 3 ? 2 : 1,
	})),
	source: 3,
	samples: 4096,
	timeUs: 1000,
	auto: true,
};
const hz = 930;
const reference = (angle) => 143 + 24 * Math.sin(angle + (170 * Math.PI) / 180);
const response = (angle) => 93 + 48 * Math.sin(angle - (165 * Math.PI) / 180);

function frame(injectReference = reference, injectResponse = response) {
	const raw = new DataView(new ArrayBuffer(settings.samples * 2));
	for (let i = 16; i < settings.samples; i++) {
		const angle = 2 * Math.PI * hz * intervalUs(settings) * 1e-6 * i;
		const code = (value) => Math.round(Math.max(0, Math.min(255, value)));
		raw.setUint8(i * 2, code(injectResponse(angle, i)));
		raw.setUint8(i * 2 + 1, code(injectReference(angle, i)));
	}
	return raw;
}

function near(actual, expected, tolerance) {
	assert.ok(
		Math.abs(actual - expected) < tolerance,
		`${actual} should be within ${tolerance} of ${expected}`,
	);
}

test("a repeat cancelled before startup does not touch the device or report output", async () => {
	const stopped = new DOMException("Stopped", "AbortError");
	const device = new Proxy(
		{},
		{
			get() {
				throw new Error("A cancelled repeat touched the device.");
			},
		},
	);
	await assert.rejects(
		sweep(
			device,
			undefined,
			undefined,
			{ ...measured, start: 100, end: 100, count: 1 },
			preset,
			settings,
			AbortSignal.abort(stopped),
			() => assert.fail("Cancelled repeat reported a point."),
			() => assert.fail("Cancelled repeat reported output."),
		),
		(error) => error === stopped,
	);
});

test("a 32 Hz measurement can fit the 32-cycle minimum without fitting the unreliable RAM tail", () => {
	const capture = { ...settings, ...sweepCapture(32, 32) };
	const raw = new DataView(new ArrayBuffer(capture.samples * 2));
	for (let i = 16; i < capture.samples - 4; i++) {
		const angle = 2 * Math.PI * 32 * intervalUs(capture) * 1e-6 * i;
		const code = Math.round(128 + 32 * Math.sin(angle));
		raw.setUint8(i * 2, code);
		raw.setUint8(i * 2 + 1, code);
	}
	const result = measureSweepPoint(raw, capture, false, 32, 32);
	assert.equal(result.issue, undefined);
	near(result.gainDb, -12.0412, 0.01);
	near(result.phaseDeg, 0, 0.01);
	assert.equal(result.evidence.endSample, 32764);
	assert.ok(
		((result.evidence.fittedSamples - 1) * intervalUs(capture) * 32) / 1e6 >=
			32,
	);
});

test("one Auto frame gives probe-scaled gain and wrapped phase despite DC offsets and stale slots", () => {
	const raw = frame();
	const result = measureSweepPoint(raw, settings, false, hz);
	assert.equal(result.issue, undefined);
	near(result.gainDb, -6.0206, 0.05);
	near(result.phaseDeg, 25, 0.3);
	near(result.referenceVpp, 0.795, 0.01);
	near(result.responseVpp, 0.398, 0.005);

	const reversed = measureSweepPoint(
		raw,
		{ ...settings, source: 1 },
		false,
		hz,
	);
	near(reversed.gainDb, 6.0206, 0.05);
	near(reversed.phaseDeg, -25, 0.3);
});

test("unresolved or incomplete frames are flagged rather than fitted", () => {
	const raw = frame();
	assert.match(measureSweepPoint(raw, settings, false, 1).issue, /resolve/);
	assert.match(
		measureSweepPoint(raw, settings, false, 1_000_000).issue,
		/resolve/,
	);
	assert.match(
		measureSweepPoint(new DataView(new ArrayBuffer(16)), settings, false, hz)
			.issue,
		/incomplete/i,
	);
});

test("the minimum uses the elapsed span of valid samples, not dwell or stale slots", () => {
	const raw = frame();
	const short = measureSweepPoint(raw, settings, false, hz, 16);
	assert.match(short.issue, /16.*cycles/);
	assert.equal(short.gainDb, undefined);
	assert.equal(short.evidence.firstSample, 16);
	assert.equal(short.evidence.fittedSamples, 0);

	const boundaryHz = 16 / (intervalUs(settings) * 1e-6 * 4079);
	assert.equal(
		measureSweepPoint(raw, settings, false, boundaryHz, 16).evidence
			.fittedSamples,
		4080,
	);
});

test("an invalid point retains its simultaneous ADC samples and capture settings", () => {
	const raw = frame(() => 143);
	const mutable = {
		...settings,
		channels: settings.channels.map((channel) => ({ ...channel })),
	};
	const result = measureSweepPoint(raw, mutable, false, hz, 4);
	assert.match(result.issue, /reference.*weak/i);
	const evidence = result.evidence;
	mutable.channels[3].probe = 10;
	mutable.timeUs = 2;
	assert.equal(evidence.timeUs, 1000);
	assert.equal(evidence.reference.probe, 2);
	assert.equal(evidence.triggered, false);
	assert.equal(evidence.raw.getUint8(33), 143);
	assert.equal(evidence.raw.getUint8(32), raw.getUint8(32));
	assert.equal(evidence.fittedSamples, 4080);
});

test("relative phase drift invalidates an otherwise clean response", () => {
	const unstable = frame(
		reference,
		(angle, i) =>
			93 +
			48 * Math.sin(angle - (165 * Math.PI) / 180 + (i < 2056 ? -0.22 : 0.22)),
	);
	const result = measureSweepPoint(unstable, settings, false, hz, 4);
	assert.match(result.issue, /phase.*unstable/i);
	assert.equal(result.gainDb, undefined);
	assert.equal(result.phaseDeg, undefined);
	assert.equal(result.evidence.fittedSamples, 4080);
});

test("weak, clipped and contaminated inputs do not produce gain or phase", () => {
	for (const [raw, message] of [
		[frame(() => 143), /reference.*weak/i],
		[frame(reference, () => 93), /response.*weak/i],
		[
			frame(reference, (angle) => 128 + 180 * Math.sin(angle)),
			/response.*clip/i,
		],
		[
			frame((angle, i) => reference(angle) + (i % 2 ? 18 : -18)),
			/reference.*noisy/i,
		],
	]) {
		const result = measureSweepPoint(raw, settings, false, hz);
		assert.match(result.issue, message);
		assert.equal(result.gainDb, undefined);
		assert.equal(result.phaseDeg, undefined);
	}
});
