import assert from "node:assert/strict";
import test from "node:test";
import {
	describeCondition,
	matches,
	validateCondition,
} from "../src/events.ts";

const frame = (ch3, ch4 = [], us = 1) => ({
	channels: ch4.length ? [3, 4] : [3],
	values: (ch4.length ? [ch3, ch4] : [ch3]).map((v) => Float64Array.from(v)),
	us,
});
const edge = (channel, slope = "rising", level = 1) => ({
	channel,
	slope,
	level,
});
const spans = (...pairs) => pairs.map(([start, end]) => ({ start, end }));
const period = { kind: "period", ...edge(3), minUs: 3.75, maxUs: 4.25 };

test("edges use the first sample on the new side of the threshold", () => {
	const input = frame([9, 0, 1, 1, 0, NaN, 2, 0, 3]);
	const rising = { kind: "edge", ...edge(3) };
	assert.deepEqual(matches(input, rising), spans([2, 3], [8, 9]));
	assert.deepEqual(
		matches(input, { ...rising, slope: "falling" }, 2),
		spans([1, 2], [4, 5]),
	);
	assert.deepEqual(matches(input, { ...rising, channel: 4 }), []);
	assert.deepEqual(matches(input, rising, 0), []);
	const train = frame(Array.from({ length: 1100 }, (_, i) => i % 2));
	assert.equal(matches(train, rising).length, 512);
});

test("pulse width requires both edges and compares sample durations", () => {
	const input = frame([2, 0, 2, 2, 0, 2, NaN, 0, 2, 2, 2, 0, 2], [], 0.1);
	const pulse = { kind: "pulse", channel: 3, level: 1, polarity: "positive" };
	assert.deepEqual(
		matches(input, {
			...pulse,
			width: { comparison: "range", minUs: 0.2, maxUs: 0.3 },
		}),
		spans([2, 4], [8, 11]),
	);
	assert.deepEqual(
		matches(input, { ...pulse, width: { comparison: "above", us: 0.2 } }),
		spans([8, 11]),
	);
	assert.deepEqual(
		matches(input, { ...pulse, width: { comparison: "below", us: 0.3 } }),
		spans([2, 4]),
	);
	assert.deepEqual(
		matches(frame([2, 0, 0, 2, 0]), {
			...pulse,
			polarity: "negative",
			width: { comparison: "above", us: 1 },
		}),
		spans([1, 3]),
	);
});

test("period faults report interpolated periods and include both crossing brackets", () => {
	const input = frame([0, 2, 0, 4, 0, 2], [], 2);
	const expected = [
		{ start: 0, end: 4, detail: "Period 3.5 µs (below minimum)" },
		{ start: 2, end: 6, detail: "Period 4.5 µs (above maximum)" },
	];
	assert.deepEqual(matches(input, period), expected);
	assert.deepEqual(matches(input, period, 1), expected.slice(0, 1));
	assert.deepEqual(matches(input, { ...period, channel: 4 }), []);
});

test("period limits are inclusive and each detected crossing starts the next period", () => {
	const input = frame([0, 2, 0, 0, 2, 0, 0, 0, 0, 0, 0, 2, 0, 2], [], 0.1);
	assert.deepEqual(matches(input, { ...period, minUs: 0.3, maxUs: 0.7 }), [
		{ start: 10, end: 14, detail: "Period 0.2 µs (below minimum)" },
	]);
});

test("period details do not round a small violation back inside the limits", () => {
	const input = frame([0, 2, 0, 2], [], 1.0000000005);
	assert.deepEqual(matches(input, { ...period, minUs: 1, maxUs: 2 }), [
		{ start: 0, end: 4, detail: "Period 2.000000001 µs (above maximum)" },
	]);
});

test("period matching supports falling edges and counts a threshold plateau once", () => {
	const input = frame([4, 2, 2, 0, 4, 4, 0, 4]);
	const condition = { ...period, ...edge(3, "falling", 2) };
	assert.deepEqual(matches(input, condition), [
		{ start: 2, end: 7, detail: "Period 3.5 µs (below minimum)" },
	]);
	assert.deepEqual(
		matches(input, { ...condition, minUs: 3.5, maxUs: 3.5 }),
		[],
	);
});

test("period matching starts over after missing samples or a record boundary", () => {
	const input = frame([0, 2, 0, NaN, 2, 0, 2, 0, -Infinity, 2, 0, 2, 0, 2]);
	assert.deepEqual(matches(input, period), [
		{ start: 10, end: 14, detail: "Period 2 µs (below minimum)" },
	]);
	assert.deepEqual(matches(frame([0, 2, 0]), period), []);
	assert.deepEqual(matches(frame([2, 0, 0, 2, 2]), period), []);
});

test("period validation requires an available input, finite threshold and ordered time limits", () => {
	validateCondition({ ...period, minUs: 0 }, [3]);
	assert.match(
		describeCondition(period),
		/CH3 rising through 1 V.*period outside 3\.75–4\.25 µs/i,
	);
	assert.throws(() => validateCondition(period, [4]), /CH3.*available/);
	assert.throws(
		() => validateCondition({ ...period, level: NaN }, [3]),
		/finite voltage.*threshold/,
	);
	assert.throws(
		() => validateCondition({ ...period, minUs: -1 }, [3]),
		/minimum period.*zero or more/,
	);
	assert.throws(
		() => validateCondition({ ...period, minUs: 0, maxUs: 0 }, [3]),
		/maximum period.*greater than zero/,
	);
	assert.throws(
		() => validateCondition({ ...period, maxUs: Infinity }, [3]),
		/maximum period/,
	);
	assert.throws(
		() => validateCondition({ ...period, minUs: 5 }, [3]),
		/maximum period.*at least the minimum period/,
	);
});

test("AND samples the other level at the edge; OR reports each edge sample once", () => {
	const input = frame([0, 2, 0, 2, 0, 2, 0], [2, 0, 2, 0, 2, NaN, 0]);
	const and = {
		kind: "logic",
		operator: "and",
		first: edge(3),
		second: { channel: 4, level: 1, state: "low" },
	};
	assert.deepEqual(matches(input, and), spans([1, 2], [3, 4]));
	assert.deepEqual(
		matches(input, {
			...and,
			first: edge(3, "falling"),
			second: { ...and.second, state: "high" },
		}),
		spans([2, 3], [4, 5]),
	);
	const or = {
		kind: "logic",
		operator: "or",
		first: edge(3),
		second: edge(4, "falling"),
	};
	assert.deepEqual(matches(input, or), spans([1, 2], [3, 4], [5, 6]));
});

test("sequence matches both time bounds, refuses reversed order and gaps", () => {
	const input = frame(
		[0, 0, 2, 0, 0, 2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 0, 0],
		[0, 2, 0, 0, 2, 0, NaN, 2, 0, 0, 0, 2, 0, 0, 0, 0, 2],
		0.1,
	);
	const condition = {
		kind: "sequence",
		first: edge(3),
		second: edge(4),
		minUs: 0.2,
		maxUs: 0.3,
	};
	assert.deepEqual(matches(input, condition), spans([2, 5], [8, 12]));
	const wide = { ...condition, minUs: 0, maxUs: 10 };
	assert.deepEqual(
		matches(frame([0, 2, 0, NaN, 0, 0], [0, 0, 0, 0, 2, 0]), wide),
		[],
	);
	assert.deepEqual(matches(frame([0, 2], [0, 2]), wide), []);
});

test("sequence can skip an expired first edge without losing a later eligible one", () => {
	const input = frame([0, 2, 0, 2, 0, 2, 0], [0, 0, 0, 0, 0, 0, 2]);
	const condition = {
		kind: "sequence",
		first: edge(3),
		second: edge(4),
		minUs: 2,
		maxUs: 4,
	};
	assert.deepEqual(matches(input, condition), spans([3, 7]));
});

test("window entry and exit use inclusive thresholds and adjacent finite samples", () => {
	const input = frame([-1, 0, 1, 2, 3, -1, NaN, 1, -1]);
	const window = { kind: "window", channel: 3, low: 0, high: 2 };
	assert.deepEqual(
		matches(input, { ...window, direction: "entry" }),
		spans([1, 2]),
	);
	assert.deepEqual(
		matches(input, { ...window, direction: "exit" }),
		spans([4, 5], [8, 9]),
	);
});

test("runt detection excludes full swings and incomplete excitations", () => {
	const input = frame([-1, 1, -1, 2, -1, 1, NaN, -1, 1]);
	const runt = {
		kind: "runt",
		channel: 3,
		low: 0,
		high: 2,
		polarity: "positive",
	};
	assert.deepEqual(matches(input, runt), spans([1, 2]));
	assert.deepEqual(
		matches(frame([3, 1, 3, 0, 3]), { ...runt, polarity: "negative" }),
		spans([1, 2]),
	);
});

test("timeout confirms a continuous hold at a sample, once per run", () => {
	const input = frame([2, 2, NaN, 2, 2, 2, 2, 2, 0, 2, 2, 0, 0, 0], [], 0.5);
	const timeout = {
		kind: "timeout",
		channel: 3,
		level: 1,
		state: "high",
		durationUs: 1,
	};
	const low = { ...timeout, state: "low" };
	assert.deepEqual(matches(input, timeout), spans([3, 6]));
	assert.deepEqual(matches(input, low), spans([11, 14]));
	assert.deepEqual(matches(frame([0, 0, 0, 0], [], 0.4), low), spans([0, 4]));
});

test("validation identifies unavailable channels and invalid voltage or time bounds", () => {
	const condition = {
		kind: "sequence",
		first: edge(3),
		second: edge(4, "falling", 0.7),
		minUs: 0,
		maxUs: 100,
	};
	validateCondition(condition, [3, 4]);
	assert.match(
		describeCondition(condition),
		/CH4 falling.*0\.7 V.*CH3 rising.*0.*100 µs/,
	);
	assert.throws(
		() => validateCondition(condition, []),
		/enable a physical input/i,
	);
	assert.throws(() => validateCondition(condition, [3]), /CH4.*available/);
	assert.throws(
		() => validateCondition({ ...condition, first: edge(5) }, [3, 4, 5]),
		/CH1.*CH4/,
	);
	assert.throws(
		() =>
			validateCondition(
				{ ...condition, second: edge(4, "falling", NaN) },
				[3, 4],
			),
		/finite voltage.*second threshold/i,
	);
	assert.throws(
		() => validateCondition({ ...condition, minUs: 110 }, [3, 4]),
		/maximum delay.*minimum delay/i,
	);
	assert.throws(
		() =>
			validateCondition(
				{ kind: "window", channel: 3, low: 2, high: 2, direction: "entry" },
				[3],
			),
		/upper.*lower/i,
	);
	assert.throws(
		() =>
			validateCondition(
				{ kind: "timeout", channel: 3, level: 1, state: "low", durationUs: 0 },
				[3],
			),
		/hold time.*greater than zero/i,
	);
});
