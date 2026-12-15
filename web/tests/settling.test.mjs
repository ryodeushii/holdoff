import assert from "node:assert/strict";
import test from "node:test";
import { settling } from "../src/settling.ts";

const config = {
	kind: "settling",
	channel: 4,
	source: 4,
	level: 0.5,
	target: 1,
	direction: "rising",
	holdUs: 2,
	tailUs: 2,
	tolerance: 0.1,
	percent: false,
	strict: false,
	maxUs: 100,
	faultsOnly: false,
};

function frame(values, reference, us = 1) {
	return {
		channels: reference ? [4, 3] : [4],
		values: reference
			? [Float64Array.from(values), Float64Array.from(reference)]
			: [Float64Array.from(values)],
		us,
	};
}

function near(actual, expected) {
	assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);
}

test("threshold recrossings during ringing do not restart the analog step", () => {
	const events = settling(frame([0, 0, 0.8, 0.2, 1.4, 0.3, 0.9, 1.1, 1]), {
		...config,
		direction: "both",
	});
	assert.equal(events.length, 1);
	const [event] = events;
	assert.equal(event.start, 2);
	assert.equal(event.end, 9);
	assert.equal(event.settled, 6);
	assert.equal(event.confirmed, 8);
	assert.equal(event.ringCount, 1);
	near(event.overshoot, 0.4);
	near(event.undershoot, 0.7);
});

test("same-source direction filtering still ends a gate at a real opposite step", () => {
	const input = frame([0, 1, 1, 1, 0, 0, 0, 1, 1, 1]);
	const events = settling(input, config);
	assert.deepEqual(
		events.map(({ start, end, settled, confirmed }) => [
			start,
			end,
			settled,
			confirmed,
		]),
		[
			[1, 4, 1, 3],
			[7, 10, 7, 9],
		],
	);
	assert.equal(settling(input, config, 1).at(0)?.end, 4);
});

test("a reference reset edge does not interrupt the measured response", () => {
	const input = frame([2, 2, 3, 5, 6.1, 6.1, 6.1], [0, 1, 0, 0, 0, 0, 0]);
	const [event] = settling(input, {
		...config,
		source: 3,
		target: 6,
		tolerance: 5,
		percent: true,
	});
	near(event.band, 0.2);
	assert.equal(event.start, 1);
	assert.equal(event.settled, 4);
	assert.equal(event.confirmed, 6);
});

test("auto target uses a full stable tail and rejects unstable or short tails", () => {
	const settings = { ...config, target: null };
	const [stable] = settling(frame([0, 0.6, 1.2, 0.97, 1, 1.03]), settings);
	near(stable.target, 1);
	assert.equal(stable.confirmed, 5);
	const [unstable] = settling(frame([0, 0.6, 1, 1.5, 1]), settings);
	assert.match(unstable.reason, /unstable/i);
	assert.equal(unstable.confirmed, undefined);
	const [short] = settling(frame([0, 1, 1]), settings);
	assert.match(short.reason, /tail/i);
	assert.equal(short.confirmed, undefined);
});

test("strict settling waits for final recovery; residual noise excludes the DC offset", () => {
	const input = frame([0, 1.02, 1.04, 1.06, 1.3, 1.4, 1.1, 1.02, 1.04, 1.06]);
	const [normal] = settling(input, config);
	assert.deepEqual([normal.settled, normal.confirmed, normal.late], [1, 3, 1]);
	assert.deepEqual([normal.noiseStart, normal.noiseEnd], [1, 4]);
	near(normal.rms, Math.sqrt(0.0008 / 3));
	near(normal.pkpk, 0.04);
	const [strict] = settling(input, { ...config, strict: true });
	assert.deepEqual([strict.settled, strict.confirmed, strict.late], [6, 8, 1]);
	assert.deepEqual([strict.noiseStart, strict.noiseEnd], [6, 10]);
	const [truncated] = settling(frame([0, 1, 1, 1, 1.3, 1]), {
		...config,
		strict: true,
	});
	assert.equal(truncated.confirmed, undefined);
	assert.equal(truncated.late, 1);
	assert.ok(truncated.reason);
});

test("gaps neither create starts nor establish uninterrupted settling", () => {
	assert.deepEqual(settling(frame([0, NaN, 1, 1, 1]), config), []);
	const [interrupted] = settling(frame([0, 1, 1, NaN, 1, 1, 1]), config);
	assert.equal(interrupted.end, 3);
	assert.equal(interrupted.confirmed, undefined);
	assert.match(interrupted.reason, /gap/i);
	const [confirmed] = settling(frame([0, 1, 1, 1, NaN]), config);
	assert.equal(confirmed.confirmed, 3);
	assert.match(confirmed.reason, /gap/i);
	assert.deepEqual(settling(frame([0, 1, 1]), { ...config, source: 3 }), []);
});

test("a truncated opposite step cannot become the preceding rising step's automatic target", () => {
	const input = frame([0, 2, 2, 2, 2, 2, 2, 0, 0, 0]);
	const auto = {
		...config,
		target: null,
		holdUs: 4,
		tailUs: 2,
		direction: "both",
	};
	const [rise, fall] = settling(input, auto);
	assert.deepEqual([rise.target, rise.confirmed, rise.end], [2, 5, 7]);
	assert.deepEqual(
		[fall.start, fall.target, fall.confirmed],
		[7, 0, undefined],
	);
	assert.match(fall.reason, /not confirmed/);
	assert.match(
		settling(input, { ...auto, strict: true })[0].reason,
		/excursion/,
	);
});
test("a brief late excursion across the threshold stays in the original gate", () => {
	const events = settling(frame([0, 1, 1, 1, 0.4, 1, 1, 1]), {
		...config,
		direction: "both",
		strict: true,
	});
	assert.equal(events.length, 1);
	const [event] = events;
	assert.deepEqual(
		[event.start, event.end, event.late, event.settled, event.confirmed],
		[1, 8, 1, 5, 7],
	);
});

test("falling responses use falling-oriented extrema and exact hold boundaries", () => {
	const [event] = settling(
		frame([2, 0.3, -0.5, 0.2, 0, 0, 0], undefined, 0.1),
		{ ...config, direction: "falling", target: 0, holdUs: 0.2 },
	);
	assert.equal(event.rising, false);
	assert.equal(event.settled, 4);
	assert.equal(event.confirmed, 6);
	near(event.overshoot, 0.5);
	near(event.undershoot, 0.2);
});
