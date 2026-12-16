import assert from "node:assert/strict";
import test from "node:test";
import { loadSweep, saveSweep } from "../src/sweep-file.ts";
import { trialSummary, trialsCsv } from "../src/sweep-trials.ts";
import { trialFixture } from "./fixture-sweep-trials.mjs";

function near(actual, expected, tolerance) {
	assert.ok(
		Math.abs(actual - expected) < tolerance,
		`${actual} should be within ${tolerance} of ${expected}`,
	);
}

test("same-frequency ADC trials report gain spread and circular phase spread", () => {
	const { points, repeats, vpp, offset } = loadSweep(saveSweep(trialFixture()));
	const original = { point: points[0], vpp, offset };
	const summary = trialSummary(original, [
		{ ...original, point: points[1] },
		...repeats,
	]);
	assert.equal(summary.count, 2);
	assert.deepEqual(
		summary.trials.map(({ point }) => point),
		[original.point, ...repeats.map(({ point }) => point)],
	);
	assert.ok(summary.trials[0].point.phaseDeg > 178);
	assert.ok(summary.trials[1].point.phaseDeg < -178);
	near(summary.gainMean, -3.0103, 0.03);
	near(summary.gainSigma, 3.0103, 0.03);
	near(Math.abs(summary.phaseMean), 180, 0.1);
	near(summary.phaseSigma, 1, 0.1);
	assert.match(summary.trials[2].excluded, /reference.*weak/i);
	assert.match(summary.trials[3].excluded, /response.*clip/i);
	assert.ok(summary.trials[2].point.evidence.raw.byteLength);
	assert.ok(summary.trials[3].point.evidence.raw.byteLength);
});

test("trial eligibility requires evidence, the same levels and matching input settings", () => {
	const { points, repeats, vpp, offset } = trialFixture();
	const original = { point: points[0], vpp, offset };
	const good = repeats[0];
	const { evidence } = good.point;
	const withEvidence = (patch) => ({
		...good,
		point: { ...good.point, evidence: { ...evidence, ...patch } },
	});
	const settingsCases = [
		{ timeUs: evidence.timeUs / 2 },
		{ reference: { ...evidence.reference, channel: 3 } },
		{ response: { ...evidence.response, volts: 0.5 } },
		{ reference: { ...evidence.reference, probe: 10 } },
		{ response: { ...evidence.response, ac: true } },
		{ reference: { ...evidence.reference, bandwidth: true } },
		{ response: { ...evidence.response, position: 127 } },
	];
	const summary = trialSummary(original, [
		{ ...good, point: { ...good.point, evidence: undefined } },
		{ ...good, vpp: 2 },
		{ ...good, offset: 0.25 },
		...settingsCases.map(withEvidence),
		withEvidence({
			reference: { ...evidence.reference, bandwidth: false, position: 128 },
		}),
	]);
	assert.equal(summary.count, 2);
	assert.equal(summary.trials[0].excluded, undefined);
	assert.match(summary.trials[1].excluded, /evidence/i);
	assert.match(summary.trials[2].excluded, /Vpp/i);
	assert.match(summary.trials[3].excluded, /offset/i);
	for (const trial of summary.trials.slice(4, -1))
		assert.match(trial.excluded, /settings|timebase/i);
	assert.equal(summary.trials.at(-1).excluded, undefined);
});

test("opposing phases cancel and a single eligible fit has no spread", () => {
	const { points, vpp, offset } = trialFixture();
	const original = { point: { ...points[0], phaseDeg: 90 }, vpp, offset };
	const opposite = { ...original, point: { ...original.point, phaseDeg: -90 } };
	const canceled = trialSummary(original, [opposite]);
	assert.equal(canceled.count, 2);
	assert.equal(canceled.gainSigma, 0);
	assert.equal(canceled.phaseMean, undefined);
	assert.equal(canceled.phaseSigma, undefined);

	const single = trialSummary(original, []);
	assert.equal(single.count, 1);
	assert.equal(single.gainMean, original.point.gainDb);
	assert.equal(single.phaseMean, 90);
	assert.equal(single.gainSigma, undefined);
	assert.equal(single.phaseSigma, undefined);

	const noFit = trialSummary(
		{ ...original, point: { ...original.point, evidence: undefined } },
		[opposite],
	);
	assert.equal(noFit.count, 0);
	assert.match(noFit.trials[0].excluded, /evidence/i);
	assert.match(noFit.trials[1].excluded, /original input settings/i);
	assert.equal(noFit.gainMean, undefined);
	assert.equal(noFit.phaseMean, undefined);
});

test("CSV preserves base point order, flags and unit-labeled trial measurements", () => {
	const record = trialFixture();
	const csv = trialsCsv(record);
	const [header, original, repeat, weak, clipped, next, end] =
		csv.split("\r\n");
	const columns = header.split(",");
	function fields(row) {
		const values = row.split(",");
		return Object.fromEntries(columns.map((key, i) => [key, values[i]]));
	}
	const first = fields(original);
	assert.equal(first.frequency_hz, String(record.points[0].hz));
	assert.equal(first.trial, "1");
	assert.equal(first.requested_vpp, "1");
	assert.equal(first.requested_offset_v, "0");
	assert.equal(first.point_elapsed_ms, String(record.points[0].elapsedMs));
	assert.equal(first.reference_vpp, String(record.points[0].referenceVpp));
	assert.equal(first.response_vpp, String(record.points[0].responseVpp));
	assert.equal(first.gain_db, String(record.points[0].gainDb));
	assert.equal(first.phase_deg, String(record.points[0].phaseDeg));
	assert.equal(first.valid_count, "2");
	assert.equal(fields(repeat).trial, "2");
	near(Number(first.gain_mean_db), -3.0103, 0.03);
	near(Number(first.gain_sigma_db), 3.0103, 0.03);
	near(Math.abs(Number(first.phase_mean_deg)), 180, 0.1);
	near(Number(first.phase_sigma_deg), 1, 0.1);
	assert.match(
		weak,
		/"Reference CH1 tone is too weak\. Check the connection, range, and signal level\."/,
	);
	assert.match(clipped, /Response CH2 is clipped/);
	assert.equal(fields(next).frequency_hz, String(record.points[1].hz));
	assert.equal(fields(next).valid_count, "1");
	assert.equal(fields(next).gain_sigma_db, "");
	assert.equal(fields(next).phase_sigma_deg, "");
	assert.equal(end, "");
});
