import assert from "node:assert/strict";
import test from "node:test";
import { auditFrame, auditReport } from "../src/audit.ts";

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
