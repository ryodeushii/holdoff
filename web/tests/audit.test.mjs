import assert from "node:assert/strict";
import test from "node:test";
import { auditFrame, auditLimit, auditReport } from "../src/audit.ts";
import { recordingTrend } from "../src/audit-trend.ts";

const frame = {
	channels: [4],
	name: "Frame 19",
	us: 0.1,
	ranges: [1],
	values: [Float64Array.from({ length: 100 }, (_, i) => (i % 20 < 10 ? 0 : 2))],
};
const spec = {
	channel: 4,
	metric: ["period", "Period", "µs"],
	startUs: 0,
	endUs: 10,
	lower: 2,
	upper: 2,
};
test("closed period bounds and a gap in a different record never produce a blanket pass", () => {
	const result = auditFrame(frame, spec);
	assert.equal(result.state, "pass");
	assert.equal(result.reading.value, 2);
	const report = auditReport(spec);
	report.visit(frame);
	report.visit({ ...frame, values: [frame.values[0].with(10, NaN)] });
	assert.match(report.summary(), /^INCOMPLETE · 2 checked · 1 passed/);
	assert.match(report.csv(), /Gap in gate/);
	report.visit({ ...frame, us: 0.2 });
	assert.match(
		report.summary(),
		/^FAIL · 3 checked · 1 passed · 1 failed · 1 incomplete/,
	);
});
test("absent input, missing phase reference and short source stay unresolved", () => {
	for (const source of [
		{ ...frame, channels: [3] },
		{ ...frame, us: 0.05 },
	])
		assert.equal(auditFrame(source, spec).state, "incomplete");
	assert.equal(
		auditFrame(frame, { ...spec, metric: ["phase", "Phase", "°"] }).state,
		"incomplete",
	);
});
test("whole-recording trend keeps duplicate labels, omitted intervals and unresolved gates at their playback positions", () => {
	const trend = recordingTrend(spec);
	const nominal = { ...frame, name: "same label" };
	for (let i = 0; i < 130; i++) trend.visit(nominal, i, 0);
	trend.visit(
		{ ...nominal, values: [nominal.values[0].with(10, NaN)] },
		130,
		9,
	);
	trend.visit({ ...nominal, us: 0.2 }, 131, 0);
	const result = trend.result();
	assert.equal(result.points.length, 132);
	assert.deepEqual(result.points[130], {
		index: 130,
		skipped: 9,
		estimate: "Gap in gate",
	});
	assert.equal(result.resolved, 131);
	assert.equal(result.gaps, 1);
	assert.equal(result.omitted, 9);
	assert.equal(result.min.index, 0);
	assert.equal(result.min.estimate.value, 2);
	assert.equal(result.max.index, 131);
	assert.equal(result.max.estimate.value, 4);
	assert.deepEqual(
		result.outliers.map((p) => p.index),
		[131],
	);
});

test("a mask failure preserves the CSV verdict but does not suppress the trend estimate", () => {
	const settings = {
		...spec,
		mask: { startUs: 0.94, endUs: 0.96, minV: 0.9, maxV: 1.1 },
	};
	const audit = auditReport(settings);
	const trend = recordingTrend(settings);
	audit.visit(frame, trend.visit(frame, 0, 0));
	assert.match(audit.summary(), /^FAIL · 1 checked/);
	assert.match(audit.csv(), /Mask contact/);
	assert.equal(trend.result().min.estimate.value, 2);
});

test("whole-recording trend never issues a partial result past the report limit", () => {
	const trend = recordingTrend(spec);
	const absent = { ...frame, channels: [1] };
	for (let i = 0; i < auditLimit; i++) trend.visit(absent, i, 0);
	assert.throws(() => trend.visit(absent, auditLimit, 0), /32,768/);
});

test("a mask alone can catch an interpolated crossing and missing data cannot pass", () => {
	const mask = {
		...spec,
		lower: undefined,
		upper: undefined,
		mask: { startUs: 0.94, endUs: 0.96, minV: 0.9, maxV: 1.1 },
	};
	assert.equal(auditFrame(frame, mask).state, "fail");
	assert.equal(
		auditFrame({ ...frame, values: [frame.values[0].with(10, NaN)] }, mask)
			.state,
		"incomplete",
	);
	assert.equal(auditFrame({ ...frame, us: 0.2 }, mask).state, "pass");
});
