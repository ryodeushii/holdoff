import assert from "node:assert/strict";
import test from "node:test";
import { describeInputs, suggest } from "../src/controls.ts";
import { assertProbeZeroMatches, observeProbeZero } from "../src/probe-zero.ts";
import {
	captureLayout,
	defaults,
	timing,
	voltsAtCode,
	voltsPerCode,
} from "../src/settings.ts";
import {
	addCalibrationFit,
	addProbeZero,
	correction,
	validateCalibration,
	withProbeZero,
} from "../src/voltage-calibration.ts";
import { fingerprint } from "../src/zero-model.ts";

const tableFingerprint = "a".repeat(64);

const input = { ...defaults.channels[2], position: 128, bandwidth: false };
const entry = {
	channel: 2,
	volts: input.volts,
	probe: input.probe,
	position: 128,
	ac: false,
	bandwidth: false,
	slot: timing(defaults.timeUs).slot,
	measured: [-0.5, 0.5],
	referenceVolts: [-0.25, 0.5],
};
const profile = {
	name: "Bench scope and probe",
	date: "2026-03-01T10:00:00.000Z",
	reference: "Bench DMM",
	entries: [entry],
};

test("a named two-point fit works in probe volts and can be disabled or restored", () => {
	const saved = JSON.parse(JSON.stringify(profile));
	validateCalibration(saved);
	const settings = { ...defaults, calibration: saved };
	assert.deepEqual(correction(settings, 2), { gain: 0.75, offset: 0.125 });
	assert.equal(correction(defaults, 2), undefined);
	assert.equal(correction({ ...settings, legacyScale: true }, 2), undefined);
	assert.deepEqual(correction(settings, 2), { gain: 0.75, offset: 0.125 });
});

test("fits match only their physical channel and exact acquisition conditions", () => {
	const settings = { ...defaults, calibration: profile };
	for (const override of [
		{ enabled: false },
		{ volts: 0.5 },
		{ probe: 10 },
		{ position: 127 },
		{ ac: true },
		{ bandwidth: true },
	]) {
		const channels = settings.channels.with(2, { ...input, ...override });
		assert.equal(correction({ ...settings, channels }, 2), undefined);
	}
	const channels = settings.channels.with(3, input);
	assert.equal(correction({ ...settings, channels }, 3), undefined);
	assert.equal(correction({ ...settings, timeUs: 0.25 }, 2), undefined);
	assert.deepEqual(correction({ ...settings, timeUs: 100 }, 2), {
		gain: 0.75,
		offset: 0.125,
	});
});

test("a saved probe zero corrects only the matching setup and preserves external gain", () => {
	const ground = voltsAtCode(defaults, 2, 132);
	const zero = addProbeZero(
		undefined,
		defaults,
		[[2, ground]],
		tableFingerprint,
	);
	const combined = withProbeZero(profile, zero);
	const saved = JSON.parse(JSON.stringify(combined));
	validateCalibration(saved);
	const settings = { ...defaults, calibration: saved };
	assert.ok(Math.abs(voltsAtCode(settings, 2, 132)) < 1e-12);
	assert.equal(
		voltsPerCode(settings, 2),
		voltsPerCode({ ...defaults, calibration: profile }, 2),
	);
	assert.match(describeInputs(settings)[0], /probe zero/);
	assert.deepEqual(correction({ ...settings, timeUs: 100 }, 2), {
		gain: 0.75,
		offset: 0.125,
	});
	for (const override of [
		{ ac: true },
		{ bandwidth: true },
		{ position: 127 },
		{ probe: 10 },
	]) {
		const channels = settings.channels.with(2, { ...input, ...override });
		assert.equal(correction({ ...settings, channels }, 2), undefined);
	}
	assert.equal(correction(settings, 3), undefined);
	assert.deepEqual(withProbeZero(combined, undefined), profile);
	assert.equal(
		withProbeZero(withProbeZero(undefined, zero), undefined),
		undefined,
	);
});

test("re-zeroing one selected channel retains another grounded input in the profile", () => {
	const first = addProbeZero(
		undefined,
		defaults,
		[
			[2, 0.02],
			[3, -0.03],
		],
		tableFingerprint,
	);
	const next = addProbeZero(first, defaults, [[2, 0.01]], tableFingerprint);
	assert.deepEqual(
		next.entries.map(({ channel, observed }) => [channel, observed]),
		[
			[2, 0.01],
			[3, -0.03],
		],
	);
	const channels = defaults.channels.with(2, { ...input, ac: true });
	assert.throws(
		() =>
			addProbeZero(
				first,
				{ ...defaults, channels },
				[[2, 0.02]],
				tableFingerprint,
			),
		/enabled DC/,
	);
	assert.throws(
		() => addProbeZero(first, defaults, [[2, 0.5]], tableFingerprint),
		/one division/,
	);
});

test("live probe zero cannot use different scope tables, even when currently unmatched", async () => {
	const offset = new DataView(new Uint8Array([0x40, 0x11]).buffer);
	const gain = new DataView(new Uint8Array([0x00, 0x04]).buffer);
	const zero = addProbeZero(
		undefined,
		defaults,
		[[2, 0.02]],
		await fingerprint(offset, gain),
	);
	const settings = { ...defaults, calibration: withProbeZero(undefined, zero) };
	await assertProbeZeroMatches(settings, offset, gain);
	gain.setUint8(0, 1);
	await assert.rejects(
		assertProbeZeroMatches(settings, offset, gain),
		/Clear probe zero/,
	);
	await assert.rejects(
		assertProbeZeroMatches({ ...settings, timeUs: 100 }, offset, gain),
		/Clear probe zero/,
	);
	assert.deepEqual(correction(settings, 2), { gain: 1, offset: -0.02 });
});

test("ground measurement reads selected physical lanes and rejects clipping, noise and drift", () => {
	const settings = { ...defaults, samples: 4096 };
	const { bytes, stride } = captureLayout(settings);
	const data = new Uint8Array(bytes);
	const frame = new DataView(data.buffer);
	function fill(ground, noisy = false) {
		for (let i = 16; i < settings.samples; i++) {
			data[i * stride] = 0; // Unselected CH3 may still carry a signal.
			data[i * stride + 1] = ground + (noisy ? (i % 2 ? 8 : -8) : 0);
		}
	}
	const observe = observeProbeZero(settings, [3]);
	fill(131);
	for (let i = 0; i < 3; i++) assert.equal(observe(frame, false), undefined);
	assert.deepEqual(observe(frame, false), [[3, voltsAtCode(settings, 3, 131)]]);
	assert.throws(
		() => observeProbeZero(settings, [3])(frame, true),
		/CH4.*clipping/,
	);
	fill(131, true);
	assert.throws(
		() => observeProbeZero(settings, [3])(frame, false),
		/CH4.*noisy/,
	);
	const observeDrift = observeProbeZero(settings, [3]);
	fill(131);
	observeDrift(frame, false);
	fill(133);
	assert.throws(() => observeDrift(frame, false), /CH4.*unstable/);
});

test("input summaries distinguish corrected and unmatched enabled channels", () => {
	const [calibrated, unmatched] = describeInputs({
		...defaults,
		calibration: profile,
	});
	assert.match(calibrated, /CH3 .*corrected/);
	assert.match(unmatched, /CH4 .*no fit/);
});

test("Autoset translates its center level when the proposed range loses a fit", () => {
	const settings = { ...defaults, calibration: profile };
	const next = suggest(
		{
			values: [new Float64Array([0.21875, 0.3125])],
			channels: [3],
			triggered: true,
			us: 0.8,
		},
		settings,
	);
	assert.equal(next.channels[2].volts, 0.1);
	assert.equal(next.level, 0.1875);
	assert.equal(correction(next, 2), undefined);
});

test("multiple entries cover separate ranges without using a neighboring fit", () => {
	const settings = {
		...defaults,
		channels: defaults.channels.with(2, { ...input, volts: 0.5 }),
		calibration: {
			...profile,
			entries: [entry, { ...entry, volts: 0.5, referenceVolts: [-1, 1] }],
		},
	};
	validateCalibration(settings.calibration);
	assert.deepEqual(correction(settings, 2), { gain: 2, offset: 0 });
});

test("replacing a fit in a draft leaves the applied profile unchanged", () => {
	const applied = { ...defaults, calibration: profile };
	const entries = addCalibrationFit(
		profile.entries,
		applied,
		2,
		[-0.5, 0.5],
		[-1, 1],
	);
	const updated = { ...profile, entries };
	validateCalibration(updated);
	assert.deepEqual(correction(applied, 2), { gain: 0.75, offset: 0.125 });
	assert.deepEqual(correction({ ...applied, calibration: updated }, 2), {
		gain: 2,
		offset: 0,
	});
});

test("invalid calibration metadata, conflicting entries and implausible fits are rejected", () => {
	for (const invalid of [
		null,
		{ ...profile, name: "" },
		{ ...profile, reference: "x".repeat(161) },
		{ ...profile, date: "2026-02-31T10:00:00.000Z" },
		{ ...profile, entries: [] },
		{ ...profile, entries: [entry, entry] },
		{ ...profile, extra: "unexpected" },
		...[
			{ measured: [0, 0] },
			{ measured: [0, 0.000001] },
			{ referenceVolts: [NaN, 0] },
			{ referenceVolts: [0, Infinity] },
			{ referenceVolts: [0, 1000] },
			{ referenceVolts: [0.5, -0.5] },
			{ position: 128.5 },
			{ slot: 99 },
			{ channel: 4 },
			{ probe: 0 },
			{ volts: 0.123 },
			{ bandwidth: 1 },
			{ ac: "false" },
			{ extra: "unexpected" },
		].map((override) => ({
			...profile,
			entries: [{ ...entry, ...override }],
		})),
	]) {
		assert.throws(() => validateCalibration(invalid), /calibration/i);
	}
});
