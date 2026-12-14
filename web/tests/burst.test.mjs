import assert from "node:assert/strict";
import test from "node:test";
import { burst } from "../src/burst.ts";

const off = [0x30, 0, 1, 0];
const launch = [0x34, 0, 0x45, 0];
const offset = new DataView(new ArrayBuffer(1154));
const gain = new DataView(new ArrayBuffer(578));
for (let i = 0; i < 288; i++) gain.setUint16(2 * i, 1024, true);
for (let i = 0; i < 576; i++)
	offset.setUint16(2 * i, i % 2 ? 5000 : 1000, true);
offset.setUint16(1152, 0xfbcf, true);
gain.setUint16(576, 0xfacf, true);

function fixture({
	version = 0xe005,
	trim = 1024,
	initialSignal = false,
	residual = false,
	missingTrigger = false,
	missingLoopback = false,
	cancelAtLaunch = false,
	stopFails = false,
	activeReadFails = false,
} = {}) {
	const controller = new AbortController();
	const commands = [];
	const captures = [];
	const reports = [];
	let output = false;
	let launched = false;
	let trimReads = 0;
	const device = {
		controlTransferOut(setup) {
			assert.equal(setup.request, 0xb3);
			return { status: "ok", bytesWritten: 10 };
		},
		controlTransferIn(setup, length) {
			if (setup.request === 0xb2)
				return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
			assert.deepEqual(setup, {
				requestType: "vendor",
				recipient: "device",
				request: 0xa2,
				value: 0x15e0,
				index: 0,
			});
			assert.equal(length, 4);
			trimReads++;
			const data = new DataView(new ArrayBuffer(4));
			data.setUint16(2, trim, true);
			return { status: "ok", data };
		},
		transferOut(endpoint, bytes) {
			assert.equal(endpoint, 2);
			const command = [...bytes];
			commands.push(command);
			if (command[0] === 0x30 && command[2] === 1) {
				if (launched && stopFails) return { status: "stall", bytesWritten: 0 };
				output = false;
			}
			if (command[0] === 0x34 && command[2] === 0x45) {
				output = launched = true;
				if (cancelAtLaunch) controller.abort();
			}
			return { status: "ok", bytesWritten: bytes.length };
		},
		transferIn(endpoint, length) {
			assert.equal(endpoint, 6);
			const command = commands.at(-1)[0];
			const data = new DataView(new ArrayBuffer(length));
			if (command === 12) data.setUint16(0, version, true);
			else if (command === 6)
				data.setUint16(0, output && !missingTrigger ? 3 : 2, true);
			else if (command === 13) data.setUint16(2, 0x1007, true);
			else if (command === 5) {
				if (output && activeReadFails) return { status: "stall" };
				const signal =
					(output && !missingLoopback) ||
					(!launched && initialSignal) ||
					(launched && residual);
				for (let i = 0; i < length; i += 2) {
					data.setUint8(i, signal ? (i % 4 ? 192 : 64) : 128);
					data.setUint8(i + 1, 128);
				}
				captures.push({ output, data });
			} else assert.fail(`unexpected read after command ${command}`);
			return { status: "ok", data };
		},
	};
	return {
		commands,
		captures,
		reports,
		get trimReads() {
			return trimReads;
		},
		get output() {
			return output;
		},
		run: () =>
			burst(device, offset, gain, controller.signal, (line) =>
				reports.push(line),
			),
	};
}

const dds = ({ commands }) =>
	commands.filter(([opcode]) => opcode >= 0x30 && opcode <= 0x35);

test("returns the CH4-triggered frame between verified idle captures and uses the finite native DDS settings", async () => {
	const f = fixture();
	const result = await f.run();
	assert.deepEqual(
		f.captures.map(({ output }) => output),
		[false, true, false],
	);
	assert.equal(result, f.captures[1].data);
	const commands = dds(f);
	assert.deepEqual(commands.slice(0, 2), [off, [0x34, 0, 5, 0]]);
	assert.deepEqual(
		commands[2],
		[
			0x35, 0, 0xce, 0x53, 0xed, 0x53, 0, 0, 0, 0, 64, 0, 36, 1, 63, 0, 0, 0,
			32, 0, 255, 3, 0, 0, 0, 0, 1, 0,
		],
	);
	assert.deepEqual(commands[3], [0x33, 0, 255, 15]);
	const wave = commands.slice(4, -4).flatMap(([op, count, ...samples]) => {
		assert.equal(op, 0x32);
		assert.equal(samples.length, count * 2);
		const data = new DataView(Uint8Array.from(samples).buffer);
		return Array.from({ length: count }, (_, i) => data.getInt16(i * 2, true));
	});
	assert.equal(wave.length, 4096);
	assert.deepEqual([wave[0], wave[1024], wave[3072]], [0, -2047, 2047]);
	assert.deepEqual(commands.slice(-4), [
		[0x30, 0, 0, 0],
		launch,
		[0x34, 0, 5, 0],
		off,
	]);
	assert.equal(f.output, false);
});

test("E005 is required before any DDS write or trim read", async () => {
	const f = fixture({ version: 0xe004 });
	await assert.rejects(f.run(), /E005/);
	assert.deepEqual(dds(f), []);
	assert.equal(f.trimReads, 0);
});

test("a non-idle CH3 or invalid trim prevents generator programming", async () => {
	for (const options of [
		{ initialSignal: true },
		{ trim: 819 },
		{ trim: 1229 },
	]) {
		const f = fixture(options);
		await assert.rejects(f.run(), /not idle|DDS trim/);
		assert.deepEqual(dds(f), [off]);
		assert.equal(f.trimReads, options.initialSignal ? 0 : 1);
	}
});

test("cancellation after launch still switches the output off", async () => {
	const f = fixture({ cancelAtLaunch: true });
	await assert.rejects(f.run(), { name: "AbortError" });
	assert.deepEqual(dds(f).slice(-2), [launch, off]);
	assert.equal(f.output, false);
});

test("an active capture failure still shuts down and checks idle", async () => {
	const f = fixture({ activeReadFails: true });
	await assert.rejects(f.run(), /frame/i);
	assert.deepEqual(dds(f).at(-1), off);
	assert.deepEqual(
		f.captures.map(({ output }) => output),
		[false, false],
	);
});

test("an untriggered active capture is rejected and the generator is shut down", async () => {
	const f = fixture({ missingTrigger: true });
	await assert.rejects(f.run(), /trigger|rising edge/i);
	assert.deepEqual(dds(f).at(-1), off);
	assert.equal(f.output, false);
});

test("a CH4 trigger with no active signal on CH3 is not a loopback result", async () => {
	const f = fixture({ missingLoopback: true });
	await assert.rejects(f.run(), /CH3 did not capture/);
	assert.deepEqual(
		f.captures.map(({ output }) => output),
		[false, true, false],
	);
});

test("a non-idle post-shutdown capture cannot confirm the burst", async () => {
	const f = fixture({ residual: true });
	await assert.rejects(f.run(), /After.*not idle/);
	assert.deepEqual(
		f.captures.map(({ output }) => output),
		[false, true, false],
	);
});

test("a failed shutdown overrides cancellation and reports the unknown output state", async () => {
	const f = fixture({ cancelAtLaunch: true, stopFails: true });
	await assert.rejects(f.run(), /output state unknown/i);
	assert.ok(f.reports.some((line) => /output state unknown/i.test(line)));
	assert.deepEqual(dds(f).at(-1), off);
});
