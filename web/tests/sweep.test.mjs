import assert from "node:assert/strict";
import test from "node:test";
import { defaults, intervalUs } from "../src/settings.ts";
import { frequencies, measureSweepPoint } from "../src/sweep.ts";

const output = {
	start: 1,
	end: 25_000_000,
	count: 2,
	log: false,
	dwellMs: 10,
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
