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
