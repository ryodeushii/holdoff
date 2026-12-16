import assert from "node:assert/strict";
import test from "node:test";
import {
	describeCondition,
	matches,
	sequenceSamplingIssue,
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
const chain = {
	kind: "sequence",
	first: edge(1),
	second: edge(2),
	minUs: 2,
	maxUs: 2,
	third: { ...edge(3), minUs: 2, maxUs: 2 },
};
const chainFrame = (signals, us = 1) => ({
	channels: signals.map((_, i) => i + 1),
	values: signals.map((signal) => Float64Array.from(signal)),
	us,
});
const pulses = (length, ...at) =>
	Array.from({ length }, (_, i) => (at.includes(i) ? 2 : 0));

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

test("period timing interpolates at the hysteresis switching threshold", () => {
	const input = frame([0, 2, 0, 4, 0, 2], [], 2);
	assert.deepEqual(matches(input, { ...period, hysteresisV: 0.5 }), [
		{ start: 0, end: 4, detail: "Period 3.25 µs (below minimum)" },
		{ start: 2, end: 6, detail: "Period 4.75 µs (above maximum)" },
	]);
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

test("software hysteresis rearms outside the band and never bridges missing samples", () => {
	const c = { kind: "edge", ...edge(3), hysteresisV: 0.5 };
	const input = frame([0, 1.5, 0.8, 1.6, 0.5, 1.7, NaN, 1.5, 0.4, 1.5]);
	assert.deepEqual(matches(input, c), spans([1, 2], [9, 10]));
	assert.deepEqual(
		matches(frame([2, 0.5, 0.4, 1, 0.4, 1.5, 0.4]), {
			...c,
			slope: "falling",
		}),
		spans([2, 3], [6, 7]),
	);
	for (const hysteresisV of [-0.5, Infinity])
		assert.throws(
			() => validateCondition({ ...c, hysteresisV }, [3]),
			/hysteresis/i,
		);
});

test("AND logic detects entry into overlapping levels without inventing onset after a gap", () => {
	const c = {
		kind: "logic",
		operator: "and",
		first: { channel: 1, level: 1, state: "high", hysteresisV: 0.5 },
		second: { channel: 2, level: 1, state: "low" },
		additional: [{ channel: 3, level: 1, state: "high" }],
	};
	const input = chainFrame([
		[0, 2, 1, 1, NaN, 2, 2, 2],
		[2, 2, 0, 0, 0, 0, 2, 0],
		[2, 2, 2, 2, 2, 2, 2, 2],
	]);
	validateCondition(c, input.channels);
	assert.deepEqual(matches(input, c), spans([2, 3], [7, 8]));
	assert.throws(() => validateCondition(c, [1, 2]), /CH3.*available/);
	assert.throws(
		() => validateCondition({ ...c, additional: [c.first] }, input.channels),
		/different inputs/i,
	);
});

test("AND logic requires simultaneous edges and samples every qualifying level", () => {
	const input = chainFrame([
		[0, 2, 0, 2, 0, 2, 0, 2],
		[2, 0, 2, 2, 0, 0, 2, 0],
		[2, 1, 1, 1, 1, 1, 0, 1],
	]);
	const c = {
		kind: "logic",
		operator: "and",
		first: edge(1),
		second: edge(2, "falling"),
		additional: [{ channel: 3, level: 1, hysteresisV: 0.5, state: "high" }],
	};
	assert.deepEqual(matches(input, c), spans([1, 2]));
});

test("OR logic counts each edge or level entry once, even while another level stays active", () => {
	const c = {
		kind: "logic",
		operator: "or",
		first: { channel: 3, level: 1, state: "high" },
		second: edge(4),
	};
	const input = frame([0, 2, 2, 2, NaN, 2, 0, 2], [0, 2, 0, 2, 0, 0, 0, 0]);
	assert.deepEqual(matches(input, c), spans([1, 2], [3, 4], [7, 8]));
	assert.match(describeCondition(c), /CH3.*or.*CH4/);
});

test("software hysteresis carries into pulse width, timeout and ordered sequence", () => {
	const threshold = { channel: 3, level: 1, hysteresisV: 0.5 };
	const input = frame([0, 1, 1.5, 0.75, 0.4, 1, 1.5, 0.75, 0.75]);
	assert.deepEqual(
		matches(input, {
			...threshold,
			kind: "pulse",
			polarity: "positive",
			width: { comparison: "above", us: 1 },
		}),
		spans([2, 4]),
	);
	assert.deepEqual(
		matches(input, {
			...threshold,
			kind: "timeout",
			state: "high",
			durationUs: 2,
		}),
		spans([6, 9]),
	);
	const ordered = {
		kind: "sequence",
		first: { ...threshold, slope: "rising" },
		second: { ...threshold, slope: "falling" },
		minUs: 2,
		maxUs: 2,
	};
	assert.deepEqual(matches(input, ordered), spans([2, 5]));
	assert.deepEqual(matches(frame([0, 1, 1.5, NaN, 0.4]), ordered), []);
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

test("chain accepts inclusive boundaries and reports both sample delays", () => {
	const input = chainFrame(
		[pulses(15, 1, 8), pulses(15, 3, 11), pulses(15, 7, 14)],
		0.1,
	);
	const condition = {
		...chain,
		minUs: 0.2,
		maxUs: 0.3,
		third: { ...chain.third, minUs: 0.3, maxUs: 0.4 },
	};
	const wanted = [
		{ start: 1, end: 8, detail: "A→B 0.2 µs; B→C 0.4 µs" },
		{ start: 8, end: 15, detail: "A→B 0.3 µs; B→C 0.3 µs" },
	];
	assert.deepEqual(matches(input, condition), wanted);
	assert.deepEqual(matches(input, condition, 1), [wanted[0]]);
});

test("an early C does not lose a later B when an earlier B has expired", () => {
	const input = chainFrame([
		pulses(11, 1),
		pulses(11, 3, 7),
		pulses(11, 8, 10),
	]);
	const condition = {
		...chain,
		maxUs: 6,
		third: { ...chain.third, maxUs: 3 },
	};
	assert.deepEqual(matches(input, condition), [
		{ start: 1, end: 11, detail: "A→B 6 µs; B→C 3 µs" },
	]);
});

test("chain keeps overlapping alternatives and requires C strictly after B", () => {
	const input = chainFrame([
		pulses(12, 1, 3),
		pulses(12, 5, 7),
		pulses(12, 9, 11),
	]);
	const condition = {
		...chain,
		minUs: 4,
		maxUs: 4,
		third: { ...chain.third, minUs: 4, maxUs: 4 },
	};
	assert.deepEqual(matches(input, condition), [
		{ start: 1, end: 10, detail: "A→B 4 µs; B→C 4 µs" },
		{ start: 3, end: 12, detail: "A→B 4 µs; B→C 4 µs" },
	]);
	const sameSampleOrReversed = chainFrame([
		pulses(5, 1),
		pulses(5, 3),
		pulses(5, 1, 3),
	]);
	assert.deepEqual(
		matches(sameSampleOrReversed, {
			...chain,
			third: { ...chain.third, minUs: 0 },
		}),
		[],
	);
});

test("guard is tested at the final edge and does not consume an otherwise eligible chain", () => {
	const input = chainFrame([
		pulses(8, 1),
		pulses(8, 3),
		pulses(8, 5, 7),
		[0, 0, 0, 0, 0, 0, 0, 1],
	]);
	const guard = { channel: 4, level: 1, state: "high" };
	const condition = { ...chain, guard, third: { ...chain.third, maxUs: 4 } };
	assert.deepEqual(matches(input, condition), [
		{ start: 1, end: 8, detail: "A→B 2 µs; B→C 4 µs" },
	]);
	assert.deepEqual(
		matches(input, { ...condition, guard: { ...guard, state: "low" } }),
		[{ start: 1, end: 6, detail: "A→B 2 µs; B→C 2 µs" }],
	);
	assert.deepEqual(matches(input, { ...condition, third: undefined }), []);
	assert.deepEqual(
		matches(input, { kind: "edge", ...edge(3), guard }),
		spans([7, 8]),
	);
});

test("two-edge sequences retain their spans with guard and holdoff enabled", () => {
	const input = chainFrame([
		pulses(13, 1, 5, 8),
		pulses(13, 3, 5, 7, 10),
		pulses(13, 5, 7, 10),
	]);
	const condition = {
		...chain,
		third: undefined,
		maxUs: 4,
		guard: { channel: 3, level: 1, state: "high" },
		holdoffUs: 3,
	};
	assert.deepEqual(matches(input, condition), spans([1, 6], [8, 11]));
});

test("chain holdoff counts from accepted C to the next eligible A", () => {
	const input = chainFrame([
		pulses(15, 1, 5, 8, 10),
		pulses(15, 3, 7, 10, 12),
		pulses(15, 5, 9, 12, 14),
	]);
	assert.deepEqual(matches(input, { ...chain, holdoffUs: 3 }), [
		{ start: 1, end: 6, detail: "A→B 2 µs; B→C 2 µs" },
		{ start: 8, end: 13, detail: "A→B 2 µs; B→C 2 µs" },
	]);
});

test("gaps discard partial chains and clear holdoff, as do record boundaries", () => {
	const signals = [
		pulses(20, 1, 8, 14),
		pulses(20, 3, 10, 16),
		pulses(20, 5, 12, 18),
	];
	signals[0][6] = NaN;
	signals[1][11] = Infinity;
	const guard = Array(20).fill(2);
	guard[4] = NaN;
	assert.deepEqual(
		matches(chainFrame([...signals, guard]), {
			...chain,
			guard: { channel: 4, level: 1, state: "high" },
		}),
		[{ start: 14, end: 19, detail: "A→B 2 µs; B→C 2 µs" }],
	);
	const expected = [
		{ start: 1, end: 6, detail: "A→B 2 µs; B→C 2 µs" },
		{ start: 14, end: 19, detail: "A→B 2 µs; B→C 2 µs" },
	];
	const condition = { ...chain, holdoffUs: 100 };
	assert.deepEqual(matches(chainFrame(signals), condition), expected);
	const record = chainFrame(signals.map((samples) => samples.slice(0, 6)));
	assert.deepEqual(matches(record, condition), [expected[0]]);
	assert.deepEqual(matches(record, condition), [expected[0]]);
	assert.deepEqual(
		matches(
			chainFrame(signals.map((samples) => samples.slice(0, 3))),
			condition,
		),
		[],
	);
	assert.deepEqual(
		matches(
			chainFrame(signals.map((samples) => samples.slice(2, 6))),
			condition,
		),
		[],
	);
});

test("edge and compound holdoff use accepted matches, inclusive bounds and gaps", () => {
	const guard = { channel: 4, level: 1, state: "high" };
	const input = frame(
		pulses(13, 1, 3, 5, 7, 9, 11),
		[0, 2, 0, 2, 0, 0, 0, 2, NaN, 2, 0, 2, 0],
		0.1,
	);
	const options = { guard, holdoffUs: 0.3 };
	const expected = spans([1, 2], [7, 8], [9, 10]);
	assert.deepEqual(
		matches(input, { kind: "edge", ...edge(3), ...options }),
		expected,
	);
	assert.deepEqual(
		matches(input, {
			kind: "logic",
			operator: "or",
			first: edge(3),
			second: edge(4),
			...options,
		}),
		expected,
	);
	assert.deepEqual(
		matches(input, {
			kind: "logic",
			operator: "and",
			first: edge(3),
			second: guard,
			holdoffUs: 0.3,
		}),
		expected,
	);
	assert.deepEqual(
		matches(frame(pulses(8, 1, 3, 5, 7), [], 0.1), {
			kind: "edge",
			...edge(3),
			holdoffUs: 0.4,
		}),
		spans([1, 2], [5, 6]),
	);
});

test("chain, guard and holdoff descriptions and validation cover the new settings", () => {
	const guard = { channel: 4, level: 0.7, state: "low" };
	const condition = { ...chain, guard, holdoffUs: 4 };
	const description = describeCondition(condition);
	assert.match(description, /CH1 rising.*CH2 rising.*CH3 rising/);
	assert.match(description, /CH4 below 0\.7 V.*final edge/);
	assert.match(description, /holdoff 4 µs/i);
	validateCondition(condition, [1, 2, 3, 4]);
	validateCondition({ ...condition, holdoffUs: 0 }, [1, 2, 3, 4]);
	assert.throws(
		() => validateCondition(condition, [1, 2, 3]),
		/CH4.*available/,
	);
	assert.throws(
		() =>
			validateCondition(
				{ ...condition, guard: { ...guard, level: NaN } },
				[1, 2, 3, 4],
			),
		/finite voltage.*guard/,
	);
	assert.throws(
		() =>
			validateCondition(
				{ ...condition, guard: { ...guard, state: "any" } },
				[1, 2, 3, 4],
			),
		/guard.*high or low/,
	);
	for (const holdoffUs of [-1, NaN, Infinity])
		assert.throws(
			() => validateCondition({ ...condition, holdoffUs }, [1, 2, 3, 4]),
			/holdoff.*zero or more/,
		);
	assert.throws(() => validateCondition(chain, [1, 2]), /CH3.*available/);
	assert.throws(
		() =>
			validateCondition(
				{ ...chain, third: { ...chain.third, level: Infinity } },
				[1, 2, 3],
			),
		/finite voltage.*third/,
	);
	assert.throws(
		() =>
			validateCondition(
				{ ...chain, third: { ...chain.third, minUs: 3 } },
				[1, 2, 3],
			),
		/maximum B→C delay.*minimum B→C delay/,
	);
});

test("sequence sampling distinguishes impossible delays from short records", () => {
	const pair = { ...chain, third: undefined };
	assert.match(
		sequenceSamplingIssue(pair, 3, 100),
		/No sample delay.*delay window/,
	);
	assert.match(
		sequenceSamplingIssue({ ...chain, minUs: 1.1, maxUs: 1.9 }, 1, 100),
		/No sample delay.*A→B delay window/,
	);
	assert.match(
		sequenceSamplingIssue(
			{ ...chain, third: { ...chain.third, minUs: 0, maxUs: 0.9 } },
			1,
			100,
		),
		/No sample delay.*B→C delay window/,
	);
	assert.match(sequenceSamplingIssue(pair, 1, 3), /at least 4 samples/);
	assert.match(sequenceSamplingIssue(chain, 1, 5), /at least 6 samples/);
	assert.equal(sequenceSamplingIssue(pair, 1, 4), undefined);
	assert.equal(sequenceSamplingIssue(chain, 1, 6), undefined);
	assert.equal(
		sequenceSamplingIssue(
			{
				...chain,
				minUs: 0.3,
				maxUs: 0.3,
				third: { ...chain.third, minUs: 0.1, maxUs: 0.1 },
			},
			0.1,
			6,
		),
		undefined,
	);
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
