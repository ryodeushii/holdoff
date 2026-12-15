import assert from "node:assert/strict";
import test from "node:test";
import { acquire } from "../src/acquire.ts";
import { prepareWave } from "../src/arb.ts";
import {
	burst,
	cycleLimits,
	durationMs,
	preset,
	voltage,
} from "../src/burst.ts";
import { continuousOutput } from "../src/output.ts";
import { probe } from "../src/probe.ts";
import { defaults } from "../src/settings.ts";
import { sweep } from "../src/sweep.ts";
import { defaultSwitching } from "../src/switching.ts";

const loopback = { ...preset, loopback: 3 };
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
	const states = [];
	let output = false;
	let launched = false;
	let trimReads = 0;
	const configuration = {
		configurationValue: 1,
		interfaces: [
			{
				interfaceNumber: 0,
				alternates: [
					{
						alternateSetting: 0,
						endpoints: [
							{ direction: "in", endpointNumber: 6 },
							{ direction: "out", endpointNumber: 2 },
						].map((e) => ({ ...e, type: "bulk", packetSize: 512 })),
					},
				],
			},
		],
	};
	const device = {
		vendorId: 0x04b5,
		productId: 0x6cde,
		configuration,
		configurations: [configuration],
		opened: false,
		open() {
			assert.equal(this.opened, false);
			this.opened = true;
		},
		claimInterface(n) {
			assert.equal(n, 0);
		},
		close() {
			this.opened = false;
		},
		controlTransferOut(setup) {
			assert.equal(setup.request, 0xb3);
			return { status: "ok", bytesWritten: 10 };
		},
		controlTransferIn(setup, length) {
			if (setup.request === 0xb2)
				return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
			if (setup.value === 0x1580) {
				const data = new DataView(new ArrayBuffer(length));
				const bytes = new Uint8Array(data.buffer);
				bytes.set(Buffer.from("6000"), 6);
				bytes.set(Buffer.from("V1.00"), 14);
				return { status: "ok", data };
			}
			if (setup.value === 0x1600) return { status: "ok", data: offset };
			if (setup.value === 0x1b00) return { status: "ok", data: gain };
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
			if (
				command[0] === 0x30 &&
				command[2] === 0 &&
				commands.some((c) => c[0] === 0x34 && c[2] === 1)
			)
				output = launched = true;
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
		device,
		captures,
		reports,
		states,
		get trimReads() {
			return trimReads;
		},
		get output() {
			return output;
		},
		run: (settings = loopback) =>
			burst(
				device,
				offset,
				gain,
				controller.signal,
				(line) => reports.push(line),
				settings,
				(state) => states.push(state),
			),
	};
}

const sweepPlan = {
	start: 100,
	end: 1000,
	count: 2,
	dwellMs: 10,
	minimumCycles: 4,
	log: false,
	reference: null,
	response: null,
};
test("stepped output is stopped before advancing and on cancellation", async () => {
	for (const cancel of [false, true]) {
		const f = fixture(),
			abort = new AbortController(),
			points = [];
		const result = sweep(
			f.device,
			offset,
			gain,
			sweepPlan,
			preset,
			defaults,
			abort.signal,
			(p) => points.push(p.hz),
			(state) => {
				if (cancel && state === "Active") abort.abort();
			},
		);
		if (cancel) await assert.rejects(result, { name: "AbortError" });
		else await result;
		assert.deepEqual(points, cancel ? [] : [100, 1000]);
		assert.equal(f.output, false);
		assert.deepEqual(f.commands.at(-1), off);
	}
});
test("two-channel sweep disarms after capture failures and never advances to the next frequency", async () => {
	const f = fixture({ activeReadFails: true }),
		states = [];
	const plan = { ...sweepPlan, reference: 3, response: 4 };
	await assert.rejects(
		sweep(
			f.device,
			offset,
			gain,
			plan,
			preset,
			defaults,
			new AbortController().signal,
			() => {},
			(state) => states.push(state),
		),
		/read|frame|sample|RAM/i,
	);
	assert.equal(f.output, false);
	assert.equal(states.filter((s) => s === "Active").length, 1);
	assert.equal(states.at(-1), "Off");
	assert.equal(f.commands.filter((c) => c[0] === 5).length, 1);
});
test("square sweep completes measurement only after shutdown, including cancellation and read errors", async () => {
	const plan = {
		...sweepPlan,
		start: 1000,
		end: 2000,
		reference: 3,
		response: 4,
		switching: { spec: defaultSwitching, phase: 0, duty: 50 },
	};
	const wave = { ...preset, shape: "Square", offset: 1.5, vpp: 3 };
	const settings = {
		...defaults,
		channels: defaults.channels.map((c) => ({ ...c, volts: 1 })),
	};
	for (const scenario of ["success", "cancel", "read", "stop", "invalid"]) {
		const f = fixture({
			activeReadFails: scenario === "read",
			stopFails: scenario === "stop",
		});
		const abort = new AbortController(),
			points = [],
			states = [];
		const job = sweep(
			f.device,
			offset,
			gain,
			plan,
			scenario === "invalid" ? preset : wave,
			settings,
			abort.signal,
			(p) => {
				assert.equal(f.output, false);
				points.push(p);
			},
			(state) => {
				states.push(state);
				if (state === "Active" && scenario === "cancel") abort.abort();
			},
		);
		if (scenario === "success") {
			await job;
			assert.deepEqual(
				points.map((p) => p.hz),
				[1000, 2000],
			);
			assert.ok(
				points.every(
					(p) =>
						p.evidence.raw.byteLength === 65536 &&
						!p.switching &&
						/drive/.test(p.issue),
				),
			);
		} else {
			await assert.rejects(job);
			assert.equal(points.length, 0);
			assert.equal(
				states.filter((s) => s === "Active").length,
				scenario === "invalid" ? 0 : 1,
			);
		}
		if (scenario === "invalid") assert.equal(f.commands.length, 0);
		else if (scenario === "stop") assert.equal(states.at(-1), "Unknown");
		else {
			assert.equal(f.output, false);
			assert.equal(states.at(-1), "Off");
		}
	}
});
test("failed output-off aborts the sweep and reports unknown state", async () => {
	const f = fixture({ stopFails: true }),
		states = [];
	await assert.rejects(
		sweep(
			f.device,
			offset,
			gain,
			sweepPlan,
			preset,
			defaults,
			new AbortController().signal,
			() => {},
			(state) => states.push(state),
		),
		/off|shutdown|disconnect|unplug/i,
	);
	assert.equal(states.at(-1), "Unknown");
	assert.equal(states.filter((s) => s === "Active").length, 1);
});
test("arbitrary upload follows normalized stored voltage and never launches corrupt tables", async () => {
	const f = fixture();
	const wave = {
		...preset,
		shape: "Arbitrary",
		table: prepareWave("tri", [0, 1]),
	};
	await f.run(wave);
	const bytes = Uint8Array.from(
		f.commands.filter((c) => c[0] === 0x32).flatMap((c) => c.slice(2)),
	);
	const payload = new DataView(bytes.buffer);
	assert.ok(payload.getInt16(0, true) > 0);
	assert.equal(payload.getInt16(2048, true), 0);
	assert.ok(payload.getInt16(4096, true) < 0);
	const bad = fixture();
	wave.table.samples[15] = NaN;
	await assert.rejects(bad.run(wave), /table/);
	assert.equal(bad.commands.length, 0);
});

const dds = ({ commands }) =>
	commands.filter(([opcode]) => opcode >= 0x30 && opcode <= 0x35);

test("returns the selected loopback frame between verified idle captures and uses finite DDS settings", async () => {
	const f = fixture();
	const result = await f.run();
	assert.deepEqual(
		f.captures.map(({ output }) => output),
		[false, true, false],
	);
	assert.equal(result.raw, f.captures[1].data);
	assert.deepEqual(f.states, ["Off", "Active", "Off"]);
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

test("unsafe levels, short or unbounded bursts and invalid frequencies cannot touch USB", async () => {
	for (const change of [
		{ vpp: 7.001 },
		{ vpp: 0.099 },
		{ vpp: 4, offset: 1.501 },
		{ vpp: 6, offset: -0.501 },
		{ offset: NaN },
		{ vpp: NaN },
		{ shape: "Unknown" },
		{ hz: 0 },
		{ hz: 25000001 },
		{ hz: 501.5 },
		{ cycles: 0 },
		{ loopback: 2, cycles: 47 },
		{ hz: 25000000, cycles: 65536 },
		{ cycles: 251 },
		{ cycles: Infinity },
		{ hz: 500, cycles: 126 },
	]) {
		const f = fixture();
		await assert.rejects(
			f.run({ ...preset, ...change }),
			/peaks|cycles|amplitude|frequency|waveform/i,
		);
		assert.deepEqual(f.commands, []);
	}
});

test("expanded gain keeps positive and negative peaks in the signed 12-bit table", async () => {
	for (const [vpp, offset, low, high] of [
		[7, 0, -2047, 2047],
		[4, 1.5, -2047, 292],
		[4, -1.5, -293, 2047],
		[0.1, 0, -205, 204],
	]) {
		const f = fixture();
		await f.run({ ...preset, vpp, offset, hz: 25000000, cycles: 65535 });
		const cmds = dds(f);
		const params = new DataView(Uint8Array.from(cmds[2]).buffer);
		assert.equal(params.getUint16(12, true), vpp === 0.1 ? 292 : 2048);
		assert.equal(params.getUint16(14, true), 65534);
		assert.equal(
			params.getBigUint64(2, true) & ((1n << 48n) - 1n),
			((25000000n << 48n) * 2048n) / 409400000000n,
		);
		const bytes = Uint8Array.from(
			cmds.filter((c) => c[0] === 0x32).flatMap((c) => c.slice(2)),
		);
		const samples = new Int16Array(bytes.buffer);
		assert.equal(Math.min(...samples), low);
		assert.equal(Math.max(...samples), high);
	}
});
test("duration and pulse limits distinguish continuous, burst and input capture", () => {
	assert.equal(durationMs({ ...preset, hz: 1 }, true), 0);
	assert.equal(durationMs({ ...preset, hz: 4, cycles: 1 }), 250);
	assert.deepEqual(cycleLimits(100000, true), { min: 4800, max: 25000 });
	assert.throws(() => durationMs({ ...loopback, hz: 25000000 }), /cycle/);
	assert.throws(
		() =>
			durationMs({ ...preset, shape: "Square", duty: 1, hz: 25000000 }, true),
		/DAC/,
	);
	assert.throws(
		() =>
			durationMs(
				{ ...preset, shape: "Staircase", steps: 64, hz: 25000000 },
				true,
			),
		/DAC/,
	);
	for (const invalid of [
		{ phase: 360 },
		{ phase: -1 },
		{ shape: "Triangle", symmetry: 0 },
		{ shape: "Staircase", steps: 65 },
	])
		assert.throws(
			() => durationMs({ ...preset, ...invalid }),
			/Phase|Triangle|steps/,
		);
	assert.equal(voltage({ ...preset, phase: 90 }, 0), 0.5);
	assert.equal(
		voltage({ ...preset, shape: "Triangle", symmetry: 25 }, 0.25),
		0.5,
	);
	assert.equal(voltage({ ...preset, shape: "Falling ramp" }, 0), 0.5);
	assert.equal(voltage({ ...preset, shape: "Staircase", steps: 5 }, 0.41), 0);
});
test("signed tables encode offset, amplitude and shape while the DDS times the burst", async () => {
	for (const [shape, quarterCodes] of [
		["Square", [-1536, -1536, 511, 511]],
		["Triangle", [511, -512, -1536, -512]],
		["Ramp", [511, 0, -512, -1024]],
	]) {
		const f = fixture();
		await f.run({
			...preset,
			shape,
			hz: 2000,
			cycles: 96,
			vpp: 0.5,
			offset: 0.125,
		});
		const cmds = dds(f);
		const params = new DataView(Uint8Array.from(cmds[2]).buffer);
		assert.equal(params.getUint16(14, true), 95);
		assert.equal(
			params.getUint32(2, true),
			Number(((2000n << 48n) * 2048n) / 409400000000n),
		);
		const table = new DataView(
			Uint8Array.from(
				cmds.filter((c) => c[0] === 0x32).flatMap((c) => c.slice(2)),
			).buffer,
		);
		assert.deepEqual(
			[0, 2048, 4096, 6144].map((pos) => table.getInt16(pos, true)),
			quarterCodes,
		);
		assert.equal(f.output, false);
	}
});

test("each return channel is the only enabled input and triggers at the waveform midpoint", async () => {
	for (const input of [1, 2, 3, 4]) {
		const f = fixture();
		const result = await f.run({
			...preset,
			loopback: input,
			vpp: 0.5,
			offset: -0.125,
		});
		assert.deepEqual(
			result.settings.channels.flatMap((c, i) => (c.enabled ? [i + 1] : [])),
			[input],
		);
		assert.equal(result.settings.source, input - 1);
		assert.equal(result.settings.level, -0.125);
		assert.equal(result.raw.byteLength, 4096);
		assert.ok(
			f.reports.some((line) => line.startsWith(`After: CH${input} idle`)),
		);
		assert.equal(f.output, false);
	}
});
test("invalid return inputs cannot program the generator", async () => {
	for (const input of [0, 5, 1.5, true, undefined]) {
		const f = fixture();
		await assert.rejects(
			f.run({ ...preset, loopback: input }),
			/loopback input/,
		);
		assert.deepEqual(f.commands, []);
	}
});

function driveFixture(opts) {
	const f = fixture(opts);
	const ready = Promise.withResolvers(),
		applied = Promise.withResolvers();
	const drive = continuousOutput(
		async () => f.device,
		() => {
			if (drive.state === "Active")
				(drive.active.hz === 1000 ? ready : applied).resolve();
		},
		(line) => f.reports.push(line),
	);
	const done = drive.start(preset);
	return {
		...f,
		drive,
		done,
		ready: ready.promise,
		applied: applied.promise,
		isOn: () => f.output,
	};
}
test("continuous DDS shares one connection with acquisition, mutes on Apply and stops independently", async () => {
	const f = driveFixture();
	await f.ready;
	assert.equal(f.drive.state, "Active");
	assert.equal(f.isOn(), true);
	assert.deepEqual(dds(f)[1], [0x34, 0, 1, 0]);
	assert.ok(!dds(f).some((c) => c[0] === 0x34 && c[2] === 0x45));
	const scope = new AbortController();
	await probe(
		f.device,
		() => {},
		async (o, g) => {
			await acquire(
				f.device,
				o,
				g,
				scope.signal,
				() => scope.abort(),
				() => {},
				defaults,
			);
		},
	);
	assert.equal(f.captures[0].output, true);
	assert.equal(f.device.opened, true);
	await f.drive.start({
		...preset,
		shape: "Square",
		hz: 2000,
		duty: 30,
		vpp: 0.5,
	});
	await f.applied;
	assert.equal(f.drive.active.hz, 2000);
	assert.equal(f.commands.filter((c) => c[0] === 12).length, 1);
	assert.equal(f.isOn(), true);
	const hold = Promise.withResolvers();
	const acquisition = probe(
		f.device,
		() => {},
		() => hold.promise,
	);
	f.drive.stop();
	await f.done;
	assert.equal(f.isOn(), false);
	assert.equal(f.device.opened, true);
	assert.equal(f.drive.state, "Off");
	hold.resolve();
	await acquisition;
	assert.equal(f.device.opened, false);
});
test("failed shutdown prevents the queued waveform and reports unknown output", async () => {
	const f = driveFixture({ stopFails: true });
	await f.ready;
	await f.drive.start({ ...preset, hz: 1200 });
	await assert.rejects(f.done, /unknown/);
	assert.equal(f.drive.state, "Unknown");
	assert.equal(dds(f).filter((c) => c[0] === 0x35).length, 1);
	assert.equal(f.device.opened, false);
});
test("Stop cancels a pending connection without enabling continuous output", async () => {
	const f = driveFixture();
	f.drive.stop();
	await f.done;
	assert.deepEqual(f.commands, []);
	assert.equal(f.drive.state, "Off");
});
test("Stop during Apply cannot start the replacement", async () => {
	const f = driveFixture();
	await f.ready;
	const request = f.drive.start({ ...preset, hz: 1200 });
	f.drive.stop();
	await request;
	await f.done;
	assert.equal(f.isOn(), false);
	assert.equal(dds(f).filter((c) => c[0] === 0x35).length, 1);
});
test("output only never arms inputs or requires a loopback signal", async () => {
	const f = fixture({
		initialSignal: true,
		missingTrigger: true,
		missingLoopback: true,
	});
	assert.equal(await f.run(preset), undefined);
	assert.deepEqual(f.captures, []);
	assert.deepEqual(
		f.commands.filter(([op]) => op < 0x30),
		[[12, 0]],
	);
	assert.deepEqual(f.states, ["Off", "Active", "Off"]);
	assert.deepEqual(dds(f).at(-1), off);
});
test("standalone output checks the FPGA and shuts down on cancellation", async () => {
	const g = preset;
	const wrong = fixture({ version: 0xe004 });
	await assert.rejects(wrong.run(g), /E005/);
	assert.deepEqual(dds(wrong), []);
	const f = fixture({ cancelAtLaunch: true });
	await assert.rejects(f.run(g), { name: "AbortError" });
	assert.deepEqual(dds(f).slice(-2), [launch, off]);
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

test("a trigger with no active signal on the return input is not a loopback result", async () => {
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
	assert.equal(f.states.at(-1), "Unknown");
	assert.deepEqual(dds(f).at(-1), off);
});
