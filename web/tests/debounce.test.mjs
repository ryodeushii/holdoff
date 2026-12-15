import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../src/debounce.ts";

// Compact trials carry timing and labels, not raw voltages. Even-positioned
// edges press the contact; odd-positioned edges release it.
function tap(
	edges,
	{ end = 12, press = edges[0], release = edges.at(-1), us = 1000 } = {},
) {
	return {
		trace: { us, values: { length: end + 1 } },
		edges,
		press: { start: press, end: release, rising: false },
		release: { start: release, end: end + 1, rising: true },
	};
}

const policy = (kind = "lockout", press = 0, release = press, hz = 1000) => ({
	kind,
	press,
	release,
	hz,
});
const clean = {
	missedPress: false,
	missedRelease: false,
	extraPress: 0,
	extraRelease: 0,
	wrongFinal: false,
};

test("a tap between scans is missed, but sampled at the edge it has zero latency", () => {
	const trial = tap([1, 2], { us: 250 });
	assert.deepEqual(simulate(trial, policy(), 0), {
		...clean,
		missedPress: true,
		missedRelease: true,
	});
	assert.deepEqual(simulate(trial, policy(), 0.25), {
		...clean,
		pressUs: 0,
		releaseUs: 750,
	});
	assert.deepEqual(simulate(trial, policy(), 0.25 - Number.EPSILON), {
		...clean,
		missedPress: true,
		missedRelease: true,
	});
});

test("a phase just before a later boundary does not round onto that edge", () => {
	const steps = [];
	simulate(tap([2, 3], { end: 4 }), policy(), 1 - Number.EPSILON / 2, steps);
	assert.deepEqual(
		steps.map(({ pressed }) => pressed),
		[false, false, true, false],
	);
});

test("the final captured sample is included only when the scan actually reaches it", () => {
	const trial = tap([1, 2], { end: 2 });
	assert.deepEqual(simulate(trial, policy(), 0), {
		...clean,
		pressUs: 0,
		releaseUs: 0,
	});
	const result = simulate(trial, policy(), 0.5);
	assert.equal(result.pressUs, 500);
	assert.equal(result.releaseUs, undefined);
	assert.equal(result.wrongFinal, true);
	assert.match(result.unresolved, /last contact transition/);
});

test("press and release chatter cannot satisfy later labels, and repeated releases count as extras", () => {
	const trial = tap([1, 2, 3, 5, 6, 8, 9, 10], { release: 5 });
	assert.deepEqual(simulate(trial, policy(), 0), {
		...clean,
		pressUs: 0,
		releaseUs: 0,
		extraPress: 3,
		extraRelease: 3,
	});
	const lostPress = tap([1, 2, 5, 7], { release: 2, us: 250 });
	assert.deepEqual(simulate(lostPress, policy(), 0.5), {
		...clean,
		missedPress: true,
		extraPress: 1,
		releaseUs: 2000,
	});
});

test("lockout uses the accepted direction and unlocks on the boundary scan", () => {
	const steps = [];
	const trial = tap([1, 2, 3, 5, 6, 7], { release: 5 });
	assert.deepEqual(simulate(trial, policy("lockout", 3, 2), 0, steps), {
		...clean,
		pressUs: 0,
		releaseUs: 0,
	});
	assert.deepEqual(steps.slice(1, 5), [
		{ us: 1000, pressed: true, output: true, state: 3 },
		{ us: 2000, pressed: false, output: true, state: 2 },
		{ us: 3000, pressed: true, output: true, state: 1 },
		{ us: 4000, pressed: true, output: true, state: 0 },
	]);
	const boundary = tap([1, 4], { end: 4 });
	assert.equal(simulate(boundary, policy("lockout", 3), 0).releaseUs, 0);
	assert.match(
		simulate(boundary, policy("lockout", 3.01), 0).unresolved,
		/before releasing/,
	);
});

test("deferred delays round up, reject sampled chatter, and start at the first differing scan", () => {
	const trial = tap([1, 2, 3, 7, 8, 9], { end: 15, release: 7 });
	assert.deepEqual(simulate(trial, policy("deferred", 1.1, 2), 0), {
		...clean,
		pressUs: 4000,
		releaseUs: 4000,
	});
	const decimal = tap([3, 15], { end: 18, us: 100 });
	const precise = simulate(
		decimal,
		policy("deferred", 0.1 + 0.2, 0.3, 10_000),
		0,
	);
	assert.equal(precise.pressUs, 300);
	assert.equal(precise.releaseUs, 300);
});

test("asymmetric makes press immediate but marks a release still waiting at the end unresolved", () => {
	const asymmetric = policy("asymmetric", 8, 2);
	const trial = tap([1, 4, 5, 6], { end: 7, release: 4 });
	const result = simulate(trial, asymmetric, 0);
	assert.equal(result.pressUs, 0);
	assert.equal(result.releaseUs, undefined);
	assert.equal(result.missedRelease, true);
	assert.match(result.unresolved, /before releasing/);
	assert.deepEqual(
		simulate(tap([1, 4, 5, 6], { end: 8, release: 4 }), asymmetric, 0),
		{
			...clean,
			pressUs: 0,
			releaseUs: 4000,
		},
	);
});

test("consecutive counts reset on a contrary sample; the integrator loses one unit instead", () => {
	const trial = tap([1, 3, 4, 9, 11, 12], { end: 17, release: 9 });
	assert.deepEqual(simulate(trial, policy("consecutive", 3, 4), 0), {
		...clean,
		pressUs: 5000,
		releaseUs: 6000,
	});
	assert.deepEqual(simulate(trial, policy("integrator", 3, 4), 0), {
		...clean,
		pressUs: 4000,
		releaseUs: 5000,
	});
	assert.deepEqual(simulate(tap([1, 2]), policy("consecutive", 1), 0), {
		...clean,
		pressUs: 0,
		releaseUs: 0,
	});
});

test("invalid phase, unsupported policy, impossible capture rate, and excessive scans are rejected", () => {
	const trial = tap([1, 2]);
	for (const phase of [-0.1, 1, 2, NaN, Infinity])
		assert.throws(() => simulate(trial, policy(), phase), RangeError);
	for (const p of [
		policy("unknown"),
		policy("lockout", -1),
		policy("lockout", 0, Infinity),
		policy("lockout", 0, 0, 0),
		policy("lockout", 0, 0, 1001),
		policy("consecutive", 0),
		policy("integrator", 1, 2.5),
	])
		assert.throws(() => simulate(trial, p, 0), RangeError);
	assert.equal(
		simulate(tap([1, 2], { end: 99_999 }), policy(), 0).releaseUs,
		0,
	);
	assert.throws(
		() => simulate(tap([1, 2], { end: 100_000 }), policy(), 0),
		/100000/,
	);
});
