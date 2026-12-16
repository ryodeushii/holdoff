import assert from "node:assert/strict";
import test from "node:test";
import { defaults, voltsAtCode, voltsPerCode } from "../src/settings.ts";
import { triggerLevels, triggerWait } from "../src/trigger-wait.ts";

const frame = {
	acquisition: { settings: defaults },
	channels: [3, 4],
	values: [Float64Array.of(-0.2, 0.2), Float64Array.of(NaN, -0.1, 0.4, NaN)],
};

test("trigger preview maps the programmed code band through the source range and probe scale", () => {
	const settings = structuredClone(defaults);
	settings.channels[3].position = 60;
	settings.channels[3].probe = 10;
	settings.level = voltsAtCode(settings, 3, 227.2);
	const { code, center, comparator, minV, maxV } = triggerLevels(settings);
	assert.equal(code, 227);
	assert.equal(center, voltsAtCode(settings, 3, 227));
	assert.deepEqual([comparator.low, comparator.high], [223, 228]);
	assert.equal(comparator.maxV, maxV);
	assert.equal(minV, voltsAtCode(settings, 3, 0));
	const codes = (comparator.maxV - comparator.minV) / voltsPerCode(settings, 3);
	assert.ok(Math.abs(codes - 5) < 1e-12);
});

test("video uses separate sync threshold registers and restricts the level near zero code", () => {
	const settings = {
		...defaults,
		level: voltsAtCode(defaults, 3, 2),
		mode: { kind: "video", standard: "pal", sync: "Line", line: 15 },
	};
	const { code, comparator, video, minCode } = triggerLevels(settings);
	assert.equal(code, 2);
	assert.equal(minCode, 2);
	assert.deepEqual([video.low, video.high], [0, 4]);
	assert.deepEqual([comparator.low, comparator.high], [0, 6]);
});

test("Normal compares the requested edge with the right physical trace, ignoring gaps", () => {
	assert.match(
		triggerWait(defaults, frame),
		/CH4 rising at 0.5 V.*Above.*max .*0.4 V/,
	);
	assert.match(
		triggerWait({ ...defaults, source: 2, falling: true, level: -0.3 }, frame),
		/CH3 falling at -0.3 V.*Below.*min .*-0.2 V/,
	);
	assert.match(
		triggerWait({ ...defaults, level: 0.4 }, frame),
		/Last capture did not span the programmed hysteresis band.*Check source and slope/,
	);
});
test("missing, differently scaled or incompatible inputs do not supply a prior extreme", () => {
	for (const source of [
		undefined,
		{ ...frame, channels: [3] },
		{ ...frame, values: [frame.values[0], Float64Array.of(NaN)] },
	])
		assert.doesNotMatch(triggerWait(defaults, source), /last capture/);
	for (const change of [{ probe: 10 }, { ac: true }, { bandwidth: true }]) {
		const s = structuredClone(defaults);
		Object.assign(s.channels[3], change);
		assert.doesNotMatch(triggerWait(s, frame), /last capture/);
	}
	assert.match(
		triggerWait({
			...defaults,
			mode: { kind: "pulse", relation: "longer than", widthNs: 1000 },
		}),
		/longer than 1 µs.*pulse width/,
	);
	assert.match(
		triggerWait({
			...defaults,
			mode: { kind: "video", standard: "pal", sync: "Line", line: 15 },
		}),
		/PAL.*Line 15.*video standard/,
	);
});
