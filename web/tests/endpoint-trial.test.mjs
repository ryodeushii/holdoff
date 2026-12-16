import assert from "node:assert/strict";
import test from "node:test";
import { endpointPairValid, endpointTrial } from "../src/endpoint-trial.ts";
import { address, cells } from "../src/zero-model.ts";

const source = { lo: 12000, hi: 45000 };
const center = Math.trunc(source.lo + ((source.hi - source.lo) * 128) / 255);

function fixture(sample, onSample) {
	const offset = new DataView(new ArrayBuffer(1154));
	const gain = new DataView(new ArrayBuffer(578));
	offset.setUint16(1152, 0xfbcf, true);
	gain.setUint16(576, 0xfacf, true);
	for (let at = 0; at < 576; at += 2) gain.setUint16(at, 990, true);
	for (let cell = 0; cell < cells; cell++) {
		const { at } = address(cell);
		offset.setUint16(at, source.lo, true);
		offset.setUint16(at + 2, source.hi, true);
	}
	const commands = [];
	const dac = new Map();
	let trim;
	let progress;
	const device = {
		controlTransferOut({ request }) {
			assert.equal(request, 0xb3);
			return { status: "ok", bytesWritten: 10 };
		},
		controlTransferIn({ request }) {
			assert.equal(request, 0xb2);
			return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
		},
		transferOut(_ep, bytes) {
			commands.push([...bytes]);
			if (bytes.length === 4 && [0, 1, 2, 4].includes(bytes[0]))
				dac.set(bytes[0], bytes[2] + bytes[3] * 256);
			if (bytes[0] === 0x1e) trim = bytes[2] + bytes[3] * 256;
			return { status: "ok", bytesWritten: bytes.length };
		},
		transferIn(_ep, size) {
			const data = new DataView(new ArrayBuffer(size));
			const [command] = commands.at(-1);
			if (command === 12) data.setUint16(0, 0xe005, true);
			else if (command === 6) data.setUint16(0, 2, true);
			else if (command === 5) {
				assert.equal(size, 4096);
				const word = dac.get(0);
				const value = sample({ word, trim, progress });
				const bytes = new Uint8Array(data.buffer);
				if (value instanceof Uint8Array) bytes.set(value);
				else bytes.fill(value);
				onSample?.({ trim, word });
			} else assert.equal(command, 13);
			return { status: "ok", data };
		},
	};
	return {
		offset,
		commands,
		applied: () => ({ trim, word: dac.get(0) }),
		run: (signal) =>
			endpointTrial(device, offset, gain, signal, (text) => {
				progress = text;
			}),
	};
}

const rail = (word) => {
	if (word > center) return word >= 44920 ? 227 : 224;
	return word <= 11840 ? 28 : 31;
};

test("returns only measured group changes and leaves the original DAC and gain active", async () => {
	const f = fixture(({ word, trim, progress }) => {
		if (trim === 1024) return rail(word);
		const first = progress.startsWith("1/36 ·");
		const second = progress.startsWith("2/36 ·");
		if (!first && !second) return 128;
		// Derived ranges compress the position span around the midpoint;
		// the stored center at position 128 is not the base row's word.
		if (word >= (source.lo + source.hi) / 2) return 133;
		return second && progress.includes(" · 0.5 V/div · ") ? 136 : 128;
	});
	const original = new Uint8Array(f.offset.buffer).slice();
	const { offset, results, checks } = await f.run(new AbortController().signal);
	assert.equal(checks[0].reason, "Verified improvement");
	assert.equal(checks[1].reason, "No stable improvement across ranges");
	assert.equal(checks[2].reason, "Within half a code");
	assert.deepEqual(checks[0].points[0], {
		word: source.lo - 256,
		high: false,
		frames: [0, 0, 0, 0],
	});
	assert.equal(results.length, 1);
	const [result] = results;
	assert.equal(result.cell, 0);
	assert.deepEqual(result.original, source);
	assert.ok(result.proposed.lo <= 11840 && result.proposed.lo >= 11832);
	assert.ok(result.proposed.hi >= 44920 && result.proposed.hi <= 44928);
	assert.deepEqual(
		result.before.map(({ mean }) => mean),
		Array(6).fill(5),
	);
	assert.deepEqual(
		result.after.map(({ mean }) => mean),
		Array(6).fill(0),
	);
	const { at } = address(0);
	const expected = new DataView(original.buffer.slice(0));
	expected.setUint16(at, result.proposed.lo, true);
	expected.setUint16(at + 2, result.proposed.hi, true);
	assert.deepEqual(offset, expected);
	assert.deepEqual(new Uint8Array(f.offset.buffer), original);
	assert.deepEqual(f.applied(), { trim: 990, word: center });
	assert.ok(
		f.commands
			.filter((bytes) => bytes[0] === 0 && bytes.length === 4)
			.map(([, , lo, hi]) => lo + hi * 256)
			.every((word) =>
				[source.lo, center, source.hi].some((x) => Math.abs(x - word) <= 256),
			),
	);
});

test("a threshold tie requires unambiguous neighbors on both sides before continuing", async () => {
	const stop = new AbortController();
	let tied = 0;
	const f = fixture(({ word, trim, progress }) => {
		if (!progress.startsWith("1/36 ·")) {
			stop.abort();
			return 128;
		}
		if (trim !== 1024) return 133;
		if (word === 12085) {
			// Alternate exactly half a code and one sample below after trimming both ends.
			return new Uint8Array(4096).fill(28).fill(29, 2048 + (tied++ % 2));
		}
		if (word > center) {
			stop.abort();
			return 227;
		}
		return word < 12085 ? 28 : 31;
	});
	await assert.rejects(f.run(stop.signal), { name: "AbortError" });
	assert.equal(tied, 16);
	const words = f.commands
		.filter((b) => b.length === 4 && b[0] === 0)
		.map((b) => b[2] + 256 * b[3]);
	const tie = words.indexOf(12085);
	assert.deepEqual(words.slice(tie, tie + 4), [12085, 12081, 12089, 45256]);
});
test("cancellation during an endpoint capture disarms and restores normal gain and DAC", async () => {
	const stop = new AbortController();
	const f = fixture(
		({ word, trim }) => (trim === 1024 ? rail(word) : 133),
		({ trim }) => {
			if (trim === 1024) stop.abort();
		},
	);
	await assert.rejects(f.run(stop.signal), { name: "AbortError" });
	assert.deepEqual(f.applied(), { trim: 990, word: center });
	const lastArm = f.commands.findLastIndex(
		(bytes) => bytes.join() === "3,0,1,0",
	);
	const lastStop = f.commands.findLastIndex(
		(bytes) => bytes.join() === "3,0,4,0",
	);
	assert.ok(lastStop > lastArm && lastArm >= 0);
});

test("a rail that cannot be reproduced never reaches the proposal check", async () => {
	const stop = new AbortController();
	let measuredHigh = false;
	let repeatedLow = false;
	const f = fixture(({ word, trim, progress }) => {
		if (!progress.startsWith("1/36 ·")) {
			stop.abort();
			return 128;
		}
		assert.ok(!progress.endsWith("Proposed offset"));
		if (trim !== 1024) return 133;
		if (word > center) measuredHigh = true;
		if (measuredHigh && word <= 11840) {
			repeatedLow = true;
			return 31;
		}
		return rail(word);
	});
	await assert.rejects(f.run(stop.signal), { name: "AbortError" });
	assert.ok(repeatedLow);
	assert.equal(f.applied().trim, 990);
});

test("validation rejects unsafe source words before any command and bounds each proposed word", async () => {
	const f = fixture(() => 128);
	f.offset.setUint16(address(cells - 1).at, 511, true);
	await assert.rejects(
		f.run(new AbortController().signal),
		/outside trial limits/i,
	);
	assert.deepEqual(f.commands, []);
	assert.ok(endpointPairValid(source, { lo: 11744, hi: 45256 }));
	assert.ok(!endpointPairValid(source, { lo: 11743, hi: 45256 }));
	assert.ok(!endpointPairValid(source, { lo: 11744, hi: 45256.1 }));
	assert.ok(
		!endpointPairValid({ lo: 12000, hi: 22000 }, { lo: 12001, hi: 22000 }),
	);
});
