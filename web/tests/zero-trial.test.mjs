import assert from "node:assert/strict";
import test from "node:test";
import { changedCells } from "../src/offset-plan.ts";
import {
	address,
	cells,
	endpointStep,
	fingerprint,
	improved,
	observe,
	observeBlocks,
	shiftedTable,
	simulateEndpoints,
	stable,
} from "../src/zero-model.ts";
import { diagnoseOffsets } from "../src/zero-recovery.ts";
import {
	centerPreview,
	selectedCenterOffsets,
	zeroTrial,
} from "../src/zero-trial.ts";

function factory() {
	const table = new DataView(new ArrayBuffer(1154));
	table.setUint16(1152, 0xfbcf, true);
	for (let i = 0; i < 36; i++) {
		const { at } = address(i);
		table.setUint16(at, 12000 + i, true);
		table.setUint16(at + 2, 45000 + i, true);
	}
	return table;
}
const four = (mean) => observe(Array(4).fill(mean));
async function recoveryFixture(alter = () => undefined, sign = 1) {
	const original = factory(),
		stop = new AbortController(),
		steps = [];
	let visit = 0;
	const rows = await diagnoseOffsets(
		original,
		async (table, s, signal) => {
			if (s.source !== 0 || s.timeUs !== 0.25) return four(0);
			const volts = s.channels[0].volts;
			const delta = table.getUint16(address(0).at, true) - 12000;
			if (delta) steps.push(delta);
			const custom = alter({ volts, delta, visit, stop, signal });
			return custom ?? four(((sign * 10 + delta / 8) * 0.005) / volts);
		},
		stop.signal,
		(text) => {
			visit = Number(text[5]);
		},
	);
	assert.deepEqual(original, factory());
	return { row: rows[0], steps };
}
test("diagnostics estimate either polarity from 5 mV/div and retest a fixed shift across all ranges", async () => {
	for (const sign of [-1, 1]) {
		const { row, steps } = await recoveryFixture(undefined, sign);
		assert.equal(row.estimate, -80 * sign);
		assert.equal(row.failure, undefined);
		assert.deepEqual(
			steps.slice(0, 3),
			[32, 64, 96].map((n) => -n * sign),
		);
		assert.deepEqual(steps.slice(3), Array(18).fill(-80 * sign));
		assert.deepEqual(
			row.visits.map((v) => v.restored.mean),
			Array(3).fill(25 * sign),
		);
	}
});
test("reject nonmonotone response, missing crossing, unsafe reference and third-pass drift", async () => {
	const failure = async (alter) => (await recoveryFixture(alter)).row.failure;
	assert.match(
		await failure(({ delta }) => (delta ? four(11) : undefined)),
		/Unexpected/,
	);
	assert.match(
		await failure(({ volts, delta }) =>
			volts === 0.005 ? four(11 + delta * 0.08) : undefined,
		),
		/No zero crossing/,
	);
	assert.match(
		await failure(({ volts }) => (volts === 0.005 ? four(25) : undefined)),
		/outside limits/,
	);
	assert.match(
		await failure(({ volts, visit, delta }) =>
			visit === 3 && delta && volts === 0.002 ? four(1.5) : undefined,
		),
		/drifted/,
	);
	assert.match(
		await failure(({ volts, delta }) =>
			volts === 0.1 && delta ? four(2) : undefined,
		),
		/Insufficient/,
	);
});
test("recovery reports which trial range failed even if its mean is near zero", async () => {
	const { row } = await recoveryFixture(({ volts, delta }) =>
		volts === 0.002 && delta ? observe([-1, 1, 0, 0]) : undefined,
	);
	assert.match(row.failure, /2 mV\/div trial · spread 2\.000 > 1/);
	assert.equal(row.visits[0].restored.mean, 25);
});
test("abort during recovery sweep restores original center using a separate signal", async () => {
	let restored = false;
	await assert.rejects(
		recoveryFixture(({ delta, stop, signal, volts }) => {
			if (delta) {
				stop.abort();
				signal.throwIfAborted();
			}
			if (stop.signal.aborted) restored = !signal.aborted && volts === 0.002;
		}),
		{ name: "AbortError" },
	);
	assert.ok(restored);
});
test("block averaging separates frame scatter from drift without masking unsafe frames", () => {
	const frames = Array.from({ length: 64 }, (_, i) => (i % 2 ? 13 : 17));
	const clean = observeBlocks(frames);
	assert.equal(clean.mean, 15);
	assert.equal(clean.spread, 0);
	assert.ok(stable(clean));
	assert.equal(
		stable(observeBlocks(frames.map((x, i) => (i >= 48 ? x + 1.1 : x)))),
		false,
	);
	const spike = frames.slice();
	spike[0] = 25;
	assert.equal(stable(observeBlocks(spike)), false);
	spike[0] = -25;
	spike[1] = 55;
	assert.equal(stable(observeBlocks(spike)), false);
	assert.throws(() => observeBlocks(frames.slice(0, 63)), /Incomplete/);
	assert.throws(() => observeBlocks(frames.slice(0, 4)), /Incomplete/);
	assert.throws(() => observeBlocks(frames.with(5, NaN)));
});
test("center preview retests identical words, excluding drift and secondary range regressions", async () => {
	const t = factory(),
		attempts = [];
	let repeat = false;
	const preview = await centerPreview(
		t,
		async (table, s) => {
			const volts = s.channels[s.source].volts;
			if (s.timeUs !== 0.25) return four(0);
			if (volts === 0.005 && repeat && s.source === 2 && table !== t)
				return four(1);
			if (volts !== 0.002) return four(0);
			if (table === t) return four(repeat ? (s.source === 1 ? 6 : 4.4) : 4);
			if (!s.source) attempts.push(table.getUint16(address(0).at, true));
			return four(repeat && s.source === 3 ? 1.5 : 0);
		},
		new AbortController().signal,
		(text) => {
			repeat = text.startsWith("Pass 2/");
		},
	);
	assert.deepEqual(attempts, [11987, 11987, 11987]);
	const final = preview.at(-1);
	assert.deepEqual(
		final.filter((r) => r.accepted).map((r) => r.cell),
		[0],
	);
	const offset = selectedCenterOffsets(t, final, new Set([0]));
	assert.deepEqual(changedCells(t, offset), [0]);
	assert.equal(offset.getUint16(address(0).at + 2, true), 44987);
	assert.throws(
		() => selectedCenterOffsets(t, final, new Set([0, 9])),
		/Unverified/,
	);
	assert.deepEqual(t, factory());
});
test("opposite drift on later passes cannot hide behind the first reading; selection preserves other eligible pairs", async () => {
	const t = factory();
	let pass = 0;
	const runs = await centerPreview(
		t,
		async (table, s) => {
			if (s.timeUs !== 0.25 || s.channels[s.source].volts !== 0.002)
				return four(0);
			const drift = [0, 0.75, -0.75][pass];
			if (table === t) return four(4 + (s.source === 0 ? drift : 0));
			return four(s.source === 1 ? drift : 0);
		},
		new AbortController().signal,
		(text) => {
			pass = Number(text[5]) - 1;
		},
	);
	const final = runs.at(-1);
	assert.deepEqual(
		final.filter((r) => r.accepted).map((r) => r.cell),
		[18, 27],
	);
	assert.deepEqual(
		changedCells(t, selectedCenterOffsets(t, final, new Set([27]))),
		[27],
	);
	assert.deepEqual(selectedCenterOffsets(t, final, new Set()), t);
});
test("stopping the repeat pass restores the original words and yields no save plan", async () => {
	const t = factory(),
		stop = new AbortController();
	let repeat = false,
		restored = false;
	await assert.rejects(
		centerPreview(
			t,
			async (table, s, signal) => {
				if (repeat && table !== t) {
					stop.abort();
					signal.throwIfAborted();
				}
				if (stop.signal.aborted) restored = table === t && !signal.aborted;
				return four(
					table === t && s.channels[s.source].volts === 0.002 ? 4 : 0,
				);
			},
			stop.signal,
			(text) => {
				repeat = text.startsWith("Pass 2/");
			},
		),
		{ name: "AbortError" },
	);
	assert.ok(restored);
});
test("native search truncates, slows near rails and converges without storing words", () => {
	assert.equal(endpointStep(0.499, false), 0);
	assert.equal(endpointStep(0.5, false), -7);
	assert.equal(endpointStep(254.6, true), 6);
	assert.equal(endpointStep(254.61, true), 0);
	assert.equal(endpointStep(8, false), -576);
	const t = factory();
	for (let i = 0; i < cells; i++) {
		const [a, b] = simulateEndpoints(t, i);
		assert.ok(Math.abs(a.word - 12000 - i) < 66);
		assert.ok(Math.abs(b.word - 45000 - i) < 54);
	}
	assert.deepEqual(t, factory());
});
test("table snapshots preserve span and all untouched words and reject corrupt endpoints", async () => {
	const t = factory(),
		d = Array(36).fill(0);
	d[35] = -10;
	const c = shiftedTable(t, d);
	assert.equal(c.getUint16(address(35).at, true), 12025);
	assert.equal(c.getUint16(address(35).at + 2, true), 45025);
	assert.notEqual(await fingerprint(c), await fingerprint(t));
	assert.deepEqual(t, factory());
	d[35] = 257;
	assert.throws(() => shiftedTable(t, d));
	d[35] = 0;
	t.setUint16(1152, 0, true);
	assert.throws(() => shiftedTable(t, d));
});
test("disconnected or unstable channels cannot produce an accepted correction", async () => {
	assert.throws(() => observe([0, 0, 0, 70]));
	const t = factory();
	const result = await zeroTrial(
		t,
		async (_, s) => four(s.channels[s.source].volts === 0.005 ? 25 : 3),
		new AbortController().signal,
		() => {},
	);
	assert.equal(result[0].delta, 0);
	assert.equal(result[0].before[1].mean, 25);
	assert.throws(() => observe([0, 0, 0, NaN]));
	assert.equal(improved([four(4), four(0)], [four(0), four(1)]), false);
	assert.equal(improved([four(4)], [observe([-1, 1, -1, 1])]), false);
});
test("bounded trial checks all 144 combinations and rejects improvements that disappear on rollback", async () => {
	const t = factory(),
		seen = new Set();
	let visits = 0;
	const results = await zeroTrial(
		t,
		async (table, s) => {
			const range = s.channels[s.source].volts;
			seen.add(`${s.source}/${s.timeUs}/${range}`);
			if (range !== 0.002) return four(0);
			if (table !== t) return four(0.1);
			visits++;
			return four(visits === 2 ? 0 : 4);
		},
		new AbortController().signal,
		() => {},
	);
	assert.equal(seen.size, 144);
	assert.equal(results.length, 36);
	assert.equal(results[0].accepted, false);
	assert.equal(results[3].accepted, true);
	assert.equal(results[3].delta, -13);
	assert.deepEqual(t, factory());
});
test("cancellation while shifted uses the original table with an independent stop signal", async () => {
	const t = factory(),
		user = new AbortController();
	let restored = false;
	await assert.rejects(
		zeroTrial(
			t,
			async (table, _settings, signal) => {
				if (table !== t) {
					user.abort();
					signal.throwIfAborted();
				}
				if (user.signal.aborted) restored = table === t && !signal.aborted;
				return four(4);
			},
			user.signal,
			() => {},
		),
		{ name: "AbortError" },
	);
	assert.ok(restored);
});
