import assert from "node:assert/strict";
import test from "node:test";
import { acquire } from "../src/acquire.ts";
import {
	decode,
	defaults,
	intervalUs,
	triggerCode,
	validate,
} from "../src/settings.ts";

const offset = new DataView(new ArrayBuffer(1154));
const gain = new DataView(new ArrayBuffer(578));
for (let ch = 0; ch < 4; ch++) {
	for (const [row, lo, hi] of [
		[5, 2000, 6000],
		[8, 1000, 5000],
		[11, 3000, 7000],
	]) {
		for (const slot of [0, 1]) {
			const base = 2 * (2 * slot + 12 * (12 * ch + row));
			offset.setUint16(base, lo + 100 * (slot + 1), true);
			offset.setUint16(base + 2, hi + 100 * (slot + 1), true);
		}
		const index = 2 * (4 + 12 * (12 * ch + row));
		offset.setUint16(index, lo, true);
		offset.setUint16(index + 2, hi, true);
	}
	for (const row of [5, 7, 9]) {
		for (const slot of [0, 1])
			gain.setUint16(
				2 * ((ch * 12 + row) * 6 + slot),
				1000 + 10 * slot + ch,
				true,
			);
		gain.setUint16(
			2 * ((ch * 12 + row) * 6 + 2),
			1023 + ch + 16 * (row - 7),
			true,
		);
	}
}

function fixture({
	version = 0xe005,
	state = 3,
	length,
	sample,
	onRead,
	pointer,
	onWrite,
	onFrame,
} = {}) {
	const commands = [];
	const controller = new AbortController();
	const frames = [];
	const device = {
		controlTransferOut(setup) {
			assert.equal(setup.request, 0xb3);
			return { status: "ok", bytesWritten: 10 };
		},
		controlTransferIn(setup) {
			assert.equal(setup.request, 0xb2);
			return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
		},
		transferOut(ep, bytes) {
			assert.equal(ep, 2);
			commands.push([...bytes]);
			onWrite?.(bytes, controller);
			return { status: "ok", bytesWritten: bytes.length };
		},
		transferIn(ep, size) {
			assert.equal(ep, 6);
			const cmd = commands.at(-1)[0];
			onRead?.(cmd, controller);
			const data = new DataView(
				new ArrayBuffer(cmd === 5 ? (length ?? size) : size),
			);
			if (cmd === 12) data.setUint16(0, version, true);
			else if (cmd === 6)
				data.setUint16(0, typeof state === "function" ? state() : state, true);
			else if (cmd === 13) data.setUint16(2, pointer?.() ?? 0x1007, true);
			else if (cmd === 5) {
				const bytes = new Uint8Array(data.buffer);
				const values = sample ?? [0x80, 0xc0];
				for (let i = 0; i < bytes.length; i++)
					bytes[i] = values[i % values.length];
			} else assert.fail("unexpected read");
			return { status: "ok", data };
		},
	};
	return {
		commands,
		frames,
		run: (settings = defaults, beforeArm, report = () => {}) =>
			acquire(
				device,
				offset,
				gain,
				controller.signal,
				(frame, _elapsed, triggered, applied) => {
					frames.push({ frame, triggered, applied });
					if (onFrame) return onFrame(controller);
					controller.abort();
				},
				report,
				settings,
				beforeArm,
			),
	};
}

const stop = [3, 0, 4, 0];
const command = (f, id) => f.commands.find(([cmd]) => cmd === id);
const alternating = {
	...defaults,
	alternate: { source: 2, falling: true, level: -0.2 },
};

test("reject another FPGA before sending any configuration", async () => {
	const f = fixture({ version: 0xd001 });
	await assert.rejects(f.run(), /E005/);
	assert.deepEqual(f.commands, [[12, 0]]);
});

test("the default keeps the native CH3 and CH4 calibration and wraps triggered RAM", async () => {
	const f = fixture();
	await f.run(defaults, async () => {
		assert.equal(f.commands.at(-1)[0], 0x1e);
		assert.equal(command(f, 3), undefined);
	});
	assert.deepEqual(f.commands.slice(-6), [
		[3, 0, 0, 0],
		[6, 0],
		[13, 0],
		[14, 0, 0, 240],
		[5, 0, 0, 16],
		stop,
	]);
	assert.equal(f.frames.length, 1);
	const [{ frame, triggered }] = f.frames;
	assert.equal(triggered, true);
	assert.equal(frame.getUint16(0, true), 0xc080);
	assert.deepEqual(command(f, 7).slice(18), Array(8).fill(153));
	assert.deepEqual(command(f, 0x1e).slice(2, 10), [255, 3, 0, 4, 1, 4, 2, 4]);
	assert.deepEqual(command(f, 0x1e).slice(18, 22), [129, 255, 255, 1]);
	const pos = f.commands.indexOf(command(f, 18)) + 1;
	assert.deepEqual(f.commands.slice(pos, pos + 4), [
		[0, 0, 191, 11],
		[1, 0, 191, 11],
		[2, 0, 185, 11],
		[4, 0, 185, 11],
	]);
	const [ch3, ch4] = decode(frame, defaults, triggered);
	assert.equal(ch3[0], 0);
	assert.ok(Math.abs(ch4[0] - 1.28502) < 0.00001);
	assert.equal(intervalUs(defaults), 0.8);
});

test("1 GS/s routes CH3 into all converters and uses single-mode calibration", async () => {
	const s = {
		...defaults,
		timeUs: 0.25,
		source: 2,
		level: 0.2,
		channels: defaults.channels.map((c, i) => ({ ...c, enabled: i === 2 })),
	};
	const f = fixture({ sample: [128, 149] });
	await f.run(s);
	const reg = (id) =>
		f.commands.findLast((c) => c[0] === 8 && c[5] === id).slice(3, 5);
	assert.deepEqual(reg(0x55), [0x19, 0]);
	assert.deepEqual(reg(0x31), [1, 0]);
	assert.deepEqual(reg(0x3a), [4, 4]);
	assert.deepEqual(reg(0x3b), [4, 4]);
	assert.deepEqual(reg(0x2b), [0x55, 5]);
	assert.deepEqual(command(f, 18), [18, 0, 16, 0, 3, 0]);
	assert.equal(command(f, 7)[18], 153);
	assert.deepEqual(
		command(f, 30).slice(2, 10),
		[234, 3, 234, 3, 234, 3, 234, 3],
	);
	const pos = f.commands.indexOf(command(f, 18)) + 3;
	assert.deepEqual(f.commands[pos], [2, 0, 29, 12]);
	assert.equal(intervalUs(s), 0.001);
	const [ch3] = decode(f.frames[0].frame, s, true);
	assert.ok(Math.abs(ch3[1] - ch3[0] - (21 * 0.2) / 24.90234375) < 1e-10);
	assert.equal(
		new DataView(Uint8Array.from(command(f, 16)).buffer).getUint32(2, true),
		298,
	);
});
test("500 MS/s packs nonadjacent CH1 and CH4 with independent ranges and position corrections", async () => {
	const s = {
		...defaults,
		timeUs: 0.5,
		channels: defaults.channels.map((c, i) => ({
			...c,
			enabled: i === 0 || i === 3,
			position: i === 3 ? 64 : 128,
		})),
	};
	const f = fixture({ sample: [128, 130, 150, 152] });
	await f.run(s);
	const reg = (id) =>
		f.commands.findLast((c) => c[0] === 8 && c[5] === id).slice(3, 5);
	assert.deepEqual(reg(0x55), [0x30, 0]);
	assert.deepEqual(reg(0x31), [2, 1]);
	assert.deepEqual(reg(0x3a), [16, 16]);
	assert.deepEqual(reg(0x3b), [2, 2]);
	assert.deepEqual(reg(0x2b), [0x20, 0]);
	assert.deepEqual(command(f, 18), [18, 0, 36, 0, 2, 1]);
	const amp = new DataView(Uint8Array.from(command(f, 30)).buffer);
	assert.equal(amp.getUint16(8, true), 1010);
	assert.equal(amp.getUint32(10, true), 128 * 14);
	assert.equal(amp.getUint32(22, true), 78 * 14);
	assert.equal(intervalUs(s), 0.002);
	const [a, b] = decode(f.frames[0].frame, s, true);
	assert.ok(Math.abs(a[1] - a[0] - 22 / 24.90234375) < 1e-10);
	assert.ok(Math.abs(b[1] - b[0] - 11 / 24.90234375) < 1e-10);
});
test("500 MS/s on CH2 alone uses dual mode but reads one packed lane", async () => {
	const s = {
		...defaults,
		timeUs: 0.5,
		source: 1,
		channels: defaults.channels.map((c, i) => ({ ...c, enabled: i === 1 })),
	};
	const f = fixture();
	await f.run(s);
	assert.equal(f.frames[0].frame.byteLength, 4096);
	assert.deepEqual(command(f, 18), [18, 0, 9, 0, 2, 1]);
	assert.equal(command(f, 30)[2], 243);
	assert.equal(intervalUs(s), 0.002);
});
test("CH4 compensation step stays within 2% of the quad baseline across fast modes", () => {
	const swings = [];
	for (const [timeUs, paired, step] of [
		[1, false, 103],
		[0.5, false, 104],
		[0.5, true, 105],
		[0.25, false, 103],
	]) {
		const s = {
			...defaults,
			timeUs,
			channels: defaults.channels.map((c, i) => ({
				...c,
				enabled: i === 3 || (paired && i === 2),
			})),
		};
		const stride = paired ? 2 : 1;
		const raw = new DataView(new ArrayBuffer(stride * s.samples));
		raw.setUint8(stride - 1, 128);
		raw.setUint8(2 * stride - 1, 128 + step);
		const v = decode(raw, s, true).at(-1);
		swings.push(v[1] - v[0]);
	}
	for (const swing of swings) assert.ok(Math.abs(swing / swings[0] - 1) < 0.02);
});
test("shorted input travel and raw comparator remain aligned in every ADC mode", () => {
	for (const [timeUs, narrowTravel] of [
		[200, 20],
		[0.5, 18.5],
		[0.25, 16.5],
	]) {
		for (let source = 0; source < 4; source++)
			for (const volts of [0.2, 0.5])
				for (const position of [0, 64, 128, 192, 255]) {
					const s = {
						...defaults,
						timeUs,
						source,
						level: 0,
						channels: defaults.channels.map((c, i) => ({
							...c,
							enabled: i === source,
							position,
							volts,
						})),
					};
					const zero =
						128 + ((position - 128) * (volts === 0.2 ? 50 : narrowTravel)) / 64;
					const code = Math.round(zero);
					assert.equal(triggerCode(s), code);
					const raw = new DataView(new ArrayBuffer(s.samples));
					raw.setUint8(0, code);
					const [v] = decode(raw, s, true);
					assert.ok(Math.abs(v[0]) <= (0.5 * volts) / 24.90234375);
					s.level = v[0];
					assert.equal(triggerCode(s), code);
				}
	}
});

test("applied fit inverts the physical edge and keeps evidence and uncorrected replay intact", async () => {
	const calibration = {
		name: "Bench",
		date: "2026-03-01T10:00:00.000Z",
		reference: "DMM",
		entries: [
			{
				channel: 2,
				volts: 0.2,
				probe: 1,
				position: 128,
				ac: false,
				bandwidth: false,
				slot: 2,
				measured: [-0.5, 0.5],
				referenceVolts: [-0.25, 0.5],
			},
		],
	};
	const s = { ...defaults, calibration, source: 2, level: 0.275 };
	const f = fixture({ sample: [128, 128, 153, 153] });
	await f.run(s);
	assert.equal(command(f, 7)[18], 153);
	const raw = f.frames[0].frame;
	const [a, b] = decode(raw, s, true);
	assert.equal(a[0], 0.125);
	assert.ok(Math.abs(a[1] - s.level) < 0.001);
	const [normal, other] = decode(raw, defaults, true);
	assert.equal(normal[0], 0);
	assert.deepEqual(other, b);
	assert.equal(raw.getUint8(2), 153);
	await assert.rejects(
		fixture().run({ ...defaults, legacyScale: true }),
		/replay-only/,
	);
});

test("outlying gain words fall back to unity without modifying the trim table", async () => {
	const index = 2 * ((2 * 12 + 7) * 6 + 2);
	const original = gain.getUint16(index, true);
	try {
		for (const [stored, expected] of [
			[843, 1024],
			[844, 844],
			[1204, 1204],
			[1205, 1024],
			[65535, 1024],
		]) {
			gain.setUint16(index, stored, true);
			const f = fixture();
			await f.run();
			const packet = new DataView(Uint8Array.from(command(f, 30)).buffer);
			assert.equal(packet.getUint16(6, true), expected);
			assert.equal(gain.getUint16(index, true), stored);
		}
	} finally {
		gain.setUint16(index, original, true);
	}
});

test("incompatible input counts cannot arm or silently fall back", async () => {
	const f = fixture();
	await assert.rejects(f.run({ ...defaults, timeUs: 0.25 }), /at most 1 input/);
	await assert.rejects(
		f.run({
			...defaults,
			timeUs: 0.5,
			channels: defaults.channels.map((c) => ({ ...c, enabled: true })),
		}),
		/at most 2 inputs/,
	);
	assert.deepEqual(f.commands, []);
});
test("one input captures 8,192 packed samples at 1 µs/div using fast routing", async () => {
	const settings = {
		...defaults,
		channels: defaults.channels.map((channel, ch) => ({
			...channel,
			enabled: ch === 1,
		})),
		timeUs: 1,
		samples: 8192,
		source: 1,
		level: 0,
	};
	const f = fixture();
	await f.run(settings);
	assert.deepEqual(command(f, 15), [15, 0, 0, 0, 0, 0]);
	assert.deepEqual(command(f, 18), [18, 0, 10, 0, 1, 1]);
	assert.ok(
		f.commands.some(
			(bytes) =>
				bytes[0] === 8 && bytes[5] === 0x31 && bytes[3] === 4 && bytes[4] === 2,
		),
	);
	const horizontal = new DataView(Uint8Array.from(command(f, 16)).buffer);
	assert.equal(horizontal.getUint32(2, true), 2127);
	assert.equal(horizontal.getUint32(8, true), 2052);
	assert.deepEqual(command(f, 5), [5, 0, 0, 16]);
	const [{ frame, triggered }] = f.frames;
	assert.equal(frame.byteLength, 8192);
	const [ch2] = decode(frame, settings, triggered);
	assert.equal(ch2.length, 8192);
	assert.ok(Math.abs(ch2[0]) < 0.01);
	assert.ok(ch2[8191] > 2.5);
	assert.equal(intervalUs(settings), 0.004);
});

test("three inputs at 10 ms/div read all 64 KiB with per-range calibration and fixed lanes", async () => {
	const settings = {
		...defaults,
		channels: [
			{ enabled: true, volts: 0.01, probe: 1, ac: true },
			{ ...defaults.channels[1] },
			{ enabled: true, volts: 0.5, probe: 10, ac: false },
			{ enabled: true, volts: 2, probe: 1, ac: false },
		],
		timeUs: 10_000,
		samples: 16_384,
		source: 2,
		level: -2.5,
		falling: true,
	};
	const f = fixture({ sample: [150, 41, 176, 77] });
	await f.run(settings);
	assert.deepEqual(command(f, 15), [15, 0, 0x87, 0x13, 0, 0]);
	const horizontal = new DataView(Uint8Array.from(command(f, 16)).buffer);
	assert.equal(horizontal.getUint32(2, true), 41_460_028);
	assert.equal(horizontal.getUint32(8, true), 41_000_000);
	assert.deepEqual(command(f, 18), [18, 0, 53, 0, 0, 2]);
	assert.deepEqual(command(f, 17), [17, 0, 0, 1, 0, 0]);
	assert.deepEqual(command(f, 7).slice(2, 6), [120, 120, 112, 112]);
	assert.deepEqual(
		f.commands.filter((bytes) => bytes[0] === 8 && bytes[6] === 1),
		[
			[8, 0, 0x2a, 0x36, 0x36, 0x56, 1, 0],
			[8, 0, 2, 6, 6, 6, 1, 0],
		],
	);
	assert.deepEqual(
		f.commands.filter((bytes) => bytes[0] === 8 && bytes[5] === 0x2a),
		[
			[8, 0, 0, 7, 0x52, 0x2a, 4, 0],
			[8, 0, 0, 7, 0x52, 0x2a, 4, 0],
		],
	);
	assert.deepEqual(command(f, 0).slice(2), [160, 15]);
	assert.deepEqual(command(f, 4).slice(2), [137, 19]);
	// Quad calibration reads rows 5, 7, 7, 9; the fixture steps 16 per row.
	assert.deepEqual(command(f, 0x1e).slice(2, 10), [223, 3, 0, 4, 1, 4, 34, 4]);
	assert.deepEqual(command(f, 14), [14, 0, 8, 0x10]);
	assert.deepEqual(command(f, 5), [5, 0, 0, 0x80]);
	const [{ frame, triggered }] = f.frames;
	assert.equal(frame.byteLength, 65_536);
	const [ch1, ch3, ch4] = decode(frame, settings, triggered);
	assert.equal(ch1.length, 16_384);
	assert.ok(Math.abs(ch1[16_383] - 0.008835) < 0.00001);
	assert.ok(Math.abs(ch3[16_383] - 9.638) < 0.001);
	assert.ok(Math.abs(ch4[16_383] + 4.096) < 0.001);
	assert.equal(intervalUs(settings), 40);
});

test("full RAM Auto starts after the last word and leaves the first 16 time slots blank", async () => {
	const settings = {
		...defaults,
		channels: defaults.channels.map((channel) => ({
			...channel,
			enabled: true,
		})),
		auto: true,
		samples: 16_384,
	};
	const f = fixture({ state: 2, sample: [80, 100, 145, 180] });
	await f.run(settings);
	assert.deepEqual(command(f, 3), [3, 0, 1, 0]);
	assert.deepEqual(command(f, 14), [14, 0, 8, 0x10]);
	assert.deepEqual(command(f, 5), [5, 0, 0, 0x80]);
	const [{ frame, triggered }] = f.frames;
	assert.equal(triggered, false);
	const channels = decode(frame, settings, triggered);
	assert.equal(channels.length, 4);
	for (const samples of channels) {
		assert.equal(samples.length, 16_384);
		assert.ok(samples.subarray(0, 16).every(Number.isNaN));
		assert.ok(Number.isFinite(samples[16]));
	}
	assert.ok(channels[0][16] < channels[1][16]);
	assert.ok(channels[2][16] > 0 && channels[3][16] > 1);
});

test("Normal rejects an untriggered ready state and disarms", async () => {
	const f = fixture({ state: 2 });
	await assert.rejects(f.run(), /Normal frame triggered/);
	assert.equal(f.frames.length, 0);
	assert.equal(command(f, 5), undefined);
	assert.deepEqual(f.commands.at(-1), stop);
});

test("truncated RAM is never displayed and the engine is disarmed", async () => {
	const f = fixture({ length: 512 });
	await assert.rejects(f.run(), /Incomplete frame: 512\/8192 bytes/);
	assert.equal(f.frames.length, 0);
	assert.deepEqual(f.commands.at(-1), stop);
});

test("Stop during relay switching clears the drive bits without arming", async () => {
	const f = fixture({
		onWrite: (bytes, controller) => {
			if (bytes[0] === 8 && bytes[6] === 1 && bytes[2] & 0x30)
				controller.abort();
		},
	});
	await f.run();
	assert.deepEqual(f.commands.slice(-2), [
		[8, 0, 0x36, 0x36, 0x36, 0x36, 1, 0],
		[8, 0, 6, 6, 6, 6, 1, 0],
	]);
	assert.equal(command(f, 3), undefined);
});

test("positive pulse width uses 64 ns ticks and keeps both relay images bandwidth-limited", async () => {
	const f = fixture();
	const s = structuredClone(defaults);
	s.channels[0].bandwidth = true;
	s.channels[0].position = 0;
	s.pretrigger = 25;
	s.mode = { kind: "pulse", relation: "longer than", widthNs: 6400 };
	await f.run(s);
	const mode = f.commands.findIndex((c) => c[0] === 17 && c[2] === 1);
	assert.equal(f.commands[mode][3], 1);
	assert.deepEqual(
		f.commands[mode + 1],
		[19, 0, 100, 0, 0, 0, 105, 0, 0, 0, 95, 0, 0, 0, 4, 0],
	);
	assert.deepEqual(
		f.commands
			.filter((c) => c[0] === 8 && c.length === 8 && c[6] === 1)
			.slice(-2)
			.map((c) => c[2]),
		[0xb6, 0x86],
	);
	assert.throws(() => validate({ ...s, mode: { ...s.mode, widthNs: 63 } }));
	assert.throws(() => validate({ ...s, pretrigger: 101 }));
});
test("375 µs negative pulse uses rising termination and nearest tick", async () => {
	const f = fixture();
	await f.run({
		...defaults,
		falling: true,
		mode: { kind: "pulse", relation: "equal", widthNs: 375000 },
	});
	assert.deepEqual(command(f, 17), [17, 0, 1, 0, 0, 0]);
	assert.equal(
		new DataView(Uint8Array.from(command(f, 19)).buffer).getUint32(2, true),
		5859,
	);
});
test("video sync encodes NTSC line 525 and rejects line 526", async () => {
	const f = fixture();
	const mode = { kind: "video", standard: "ntsc", sync: "Line", line: 525 };
	await f.run({ ...defaults, mode, falling: false });
	const i = f.commands.findIndex((c) => c[0] === 17 && c[2] === 2);
	assert.deepEqual(f.commands[i + 1].slice(0, 4), [22, 0, 253, 72]);
	assert.throws(() => validate({ ...defaults, mode: { ...mode, line: 526 } }));
});
test("waiting for a Normal trigger keeps the first arm pending until Stop", async () => {
	let polls = 0;
	let armed = 0;
	const f = fixture({
		state: 0,
		onRead: (cmd, controller) => {
			if (cmd === 6 && ++polls === 2) controller.abort();
		},
	});
	await f.run(defaults, undefined, (message) => {
		if (!message.startsWith("Armed")) return;
		armed++;
		assert.deepEqual(f.commands.at(-1), [3, 0, 0, 0]);
	});
	assert.equal(armed, 1);
	assert.equal(polls, 2);
	assert.deepEqual(
		f.commands.filter(([cmd]) => cmd === 3),
		[[3, 0, 0, 0], stop],
	);
	assert.equal(f.frames.length, 0);
});

test("a stalled second Normal arm reports its actual alternate input only once", async () => {
	let polls = 0;
	const f = fixture({
		state: () => (f.frames.length ? 0 : 3),
		onFrame() {},
		onRead(cmd, controller) {
			if (cmd === 6 && f.frames.length && ++polls === 65) controller.abort();
		},
	});
	const waits = [];
	await f.run(alternating, undefined, (_, waiting) => {
		if (waiting) waits.push([waiting.source, waiting.level, waiting.falling]);
	});
	assert.deepEqual(waits, [[2, -0.2, true]]);
	assert.equal(f.frames.length, 1);
	assert.deepEqual(f.commands.at(-1), stop);
});
test("Stop during a USB read drains the response without delivering a frame", async () => {
	const f = fixture({
		onRead: (cmd, controller) => {
			if (cmd === 5) controller.abort();
		},
	});
	await f.run();
	assert.equal(f.frames.length, 0);
	assert.deepEqual(f.commands.at(-1), stop);
});

for (const auto of [false, true]) {
	const sweep = auto ? "Auto" : "Normal";
	test(`${sweep} alternates complete acquisitions and reports the applied edge`, async () => {
		const f = fixture({
			state: auto ? 2 : 3,
			onFrame(controller) {
				if (f.frames.length === 3) controller.abort();
			},
		});
		const messages = [];
		await f.run({ ...alternating, auto }, undefined, (m) => messages.push(m));
		const primary = { ...defaults, auto };
		assert.deepEqual(
			f.frames.map(({ applied }) => applied),
			[primary, { ...primary, ...alternating.alternate }, primary],
		);
		assert.deepEqual(
			f.frames.map(({ triggered }) => triggered),
			Array(3).fill(!auto),
		);
		const arm = [3, 0, Number(auto), 0];
		const start = f.commands.indexOf(command(f, 3));
		const ids = f.commands.slice(start).map(([id]) => id);
		assert.deepEqual(
			ids,
			[
				3, 6, 13, 14, 5, 3, 18, 7, 17, 3, 6, 13, 14, 5, 3, 18, 7, 17, 3, 6, 13,
				14, 5, 3,
			],
		);
		const [routeB, thresholdB, slopeB] = f.commands.slice(start + 6, start + 9);
		assert.deepEqual(routeB, [18, 0, 50, 0, 0, 2]);
		assert.deepEqual(thresholdB.slice(2, 6), [107, 107, 99, 99]);
		assert.deepEqual(thresholdB.slice(18), Array(8).fill(103));
		assert.deepEqual(slopeB, [17, 0, 0, 1, 0, 0]);
		assert.deepEqual(
			f.commands.slice(start + 15, start + 18),
			[18, 7, 17].map((id) => command(f, id)),
		);
		assert.deepEqual(
			f.commands.filter(([id]) => id === 3),
			[arm, stop, arm, stop, arm, stop],
		);
		assert.deepEqual(
			messages.filter((m) => m.startsWith("Armed")),
			[4, 3, 4].map(
				(ch) =>
					`Armed · ${sweep} sweep · Alternating acquisitions · CH${ch} ${ch === 4 ? "rising edge at 0.5" : "falling edge at -0.2"} V…`,
			),
		);
	});
}

test("Normal waits on the second edge until Stop without skipping it", async () => {
	let polls = 0;
	const f = fixture({
		state: () => (f.frames.length ? 0 : 3),
		onFrame(controller) {
			if (f.frames.length > 1) controller.abort();
		},
		onRead(cmd, controller) {
			if (cmd === 6 && f.frames.length && ++polls === 2) controller.abort();
		},
	});
	await f.run(alternating);
	assert.equal(polls, 2);
	assert.equal(f.frames.length, 1);
	assert.deepEqual(
		f.commands.filter(([id]) => id === 3),
		[[3, 0, 0, 0], stop, [3, 0, 0, 0], stop],
	);
	assert.deepEqual(f.commands.at(-1), stop);
});

test("Auto times out on the selected alternate edge and disarms", async () => {
	let secondArm = 0;
	const f = fixture({
		state: () => (f.frames.length ? 0 : 2),
		onFrame() {},
		onWrite(bytes) {
			if (bytes[0] === 3 && bytes[2] === 1 && f.frames.length)
				secondArm = performance.now();
		},
		onRead(cmd, controller) {
			if (cmd === 6 && secondArm && performance.now() - secondArm > 3000)
				controller.abort();
		},
	});
	await assert.rejects(
		f.run({ ...alternating, auto: true }),
		/Auto capture timed out.+Alternating acquisitions · CH3 falling/,
	);
	assert.equal(f.frames.length, 1);
	assert.deepEqual(f.commands.at(-1), stop);
});

for (const fail of [false, true]) {
	test(`${fail ? "USB failure" : "Stop"} during edge switching leaves the scope disarmed`, async () => {
		const f = fixture({
			onFrame(controller) {
				if (f.frames.length > 1) controller.abort();
			},
			onWrite(bytes, controller) {
				if (bytes[0] !== 7 || !f.frames.length) return;
				if (fail) throw new Error("USB write failed");
				controller.abort();
			},
		});
		const run = f.run(alternating);
		if (fail) await assert.rejects(run, /USB write failed/);
		else await run;
		assert.equal(f.frames.length, 1);
		assert.deepEqual(f.commands.at(-3), stop);
		assert.deepEqual(
			f.commands.slice(-2).map(([id]) => id),
			[18, 7],
		);
	});
}

test("acquisition does not switch the edge while the previous frame is being stored", async () => {
	const started = Promise.withResolvers();
	const saved = Promise.withResolvers();
	const f = fixture({
		async onFrame(controller) {
			started.resolve();
			await saved.promise;
			controller.abort();
		},
		onWrite(bytes, controller) {
			if (bytes[0] === 3 && bytes[2] === 0 && f.frames.length)
				controller.abort();
		},
	});
	const run = f.run(alternating);
	await Promise.race([started.promise, run]);
	await new Promise(setImmediate);
	saved.resolve();
	await run;
	assert.deepEqual(
		f.commands.filter(([cmd]) => cmd === 3),
		[[3, 0, 0, 0], stop],
	);
	assert.equal(f.commands.filter(([cmd]) => cmd === 18).length, 1);
});

const rolling = { ...defaults, roll: true, timeUs: 10000 };
test("Roll crosses RAM wrap, skips startup once and delivers adjacent blocks on one arm", async () => {
	const pointers = [0xfff8, 0x1ff8, 0x2020, 0x4020];
	const f = fixture({
		pointer: () => pointers.shift(),
		onFrame(controller) {
			if (f.frames.length === 2) controller.abort();
		},
	});
	await f.run(rolling);
	assert.deepEqual(
		f.commands.filter(([id]) => id === 3),
		[[3, 0, 3, 0], stop],
	);
	assert.deepEqual(
		f.commands.filter(([id]) => id === 14),
		[
			[14, 0, 24, 0],
			[14, 0, 24, 32],
		],
	);
	for (const { frame, triggered } of f.frames) {
		assert.equal(triggered, false);
		assert.ok(decode(frame, rolling, triggered)[0].every(Number.isFinite));
	}
});
test("Roll rejects a backlog near one lap without publishing ambiguous samples", async () => {
	const pointers = [0, 0xfff8];
	const f = fixture({ pointer: () => pointers.shift() });
	await assert.rejects(f.run(rolling), /overrun/);
	assert.equal(f.frames.length, 0);
	assert.deepEqual(f.commands.at(-1), stop);
});
test("invalid Roll profiles cannot arm", async () => {
	const f = fixture();
	for (const change of [{ auto: true }, { timeUs: 200 }, { samples: 8192 }])
		await assert.rejects(f.run({ ...rolling, ...change }), /Roll requires/);
	assert.deepEqual(f.commands, []);
});

test("one or two inputs can fill RAM but never exceed it", async () => {
	for (const n of [1, 2, 3]) {
		const channels = defaults.channels.map((c, i) => ({
			...c,
			enabled: i >= 4 - n,
		}));
		const f = fixture();
		if (n < 3) {
			const s = { ...defaults, channels, samples: 65536 / n };
			await f.run(s);
			assert.deepEqual(command(f, 5), [5, 0, 0, 128]);
			assert.equal(decode(f.frames[0].frame, s, true).at(-1).length, s.samples);
		}
		if (n > 1)
			assert.throws(
				() =>
					validate({ ...defaults, channels, samples: n === 2 ? 65536 : 32768 }),
				/at most/,
			);
	}
});
test("dual full-memory tail cannot introduce a false pulse in Normal or Auto", () => {
	const settings = { ...defaults, samples: 32768 };
	const raw = new DataView(new ArrayBuffer(65536));
	raw.setUint8(65529, 231);
	for (const triggered of [true, false]) {
		for (const v of decode(raw, settings, triggered)) {
			assert.ok(Number.isFinite(v[32763]));
			assert.ok(v.subarray(32764).every(Number.isNaN));
		}
	}
	assert.equal(raw.getUint8(65529), 231);
});
test("unsupported capture depth is rejected before sending USB commands", async () => {
	const f = fixture();
	for (const samples of [undefined, 0, 12_288, 16_385])
		await assert.rejects(f.run({ ...defaults, samples }), /sample depth/i);
	assert.deepEqual(f.commands, []);
});

test("invalid trigger settings cannot write configuration", async () => {
	const f = fixture();
	await assert.rejects(f.run({ ...defaults, source: 0 }), /enabled channel/);
	await assert.rejects(
		f.run({ ...defaults, level: Number.NaN }),
		/Trigger level/,
	);
	for (const [change, error] of [
		[{ source: 3 }, /different channel/],
		[{ source: 0 }, /Alternate trigger source/],
		[{ falling: 1 }, /alternate trigger slope/],
		[{ level: -2 }, /Alternate trigger level/],
	])
		await assert.rejects(
			f.run({
				...alternating,
				alternate: { ...alternating.alternate, ...change },
			}),
			error,
		);
	await assert.rejects(
		f.run({ ...rolling, alternate: alternating.alternate }),
		/Roll does not use alternating acquisitions/,
	);
	assert.deepEqual(f.commands, []);
	assert.throws(() => validate({ ...defaults, timeUs: 3 }), /timebase/);
});
