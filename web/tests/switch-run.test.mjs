import assert from "node:assert/strict";
import test from "node:test";
import { serialize } from "../src/record.ts";
import { encodeRun, framesRun, readRun } from "../src/switch-run.ts";

function csv(name, value, origin = 0) {
	return new File(
		[
			`time_ns,ch1_volts,ch4_volts\n${origin},99,${value}\n${origin + 20},98,\n${origin + 40},97,0`,
		],
		name,
	);
}

function frame(value = 2) {
	return {
		name: "/private/capture.json",
		setup: "device-serial-and-time",
		channels: [1, 3, 4],
		values: [
			Float64Array.of(99, 98, 97),
			Float64Array.of(4, 5, 6),
			Float64Array.of(value, NaN, -0),
		],
		us: 0.02,
		ranges: [1, 1, 1],
		triggered: false,
		trigger: { channel: 1, level: 1, falling: false, sample: 1 },
		raw: new DataView(
			Uint8Array.of(255, 0, 0, 20, 0, 0, 0, 255, 0, 0, 0, 200).buffer,
		),
	};
}

async function* history(...records) {
	yield* records;
}

function packageFile(blob) {
	return new File([blob], "export.switchlab");
}

test("imports mixed sessions in natural filename order on the selected physical channel", async () => {
	const session = new File(
		[
			serialize(frame(12), {
				first: 0,
				span: 3,
				cursor: 0,
				shifts: [0, 0, 0, 0, 0],
				math: "",
			}),
		],
		"tap12.json",
	);
	const first = csv("tap2.csv", 2, 9000000);
	const run = await readRun([session, first], 4);
	assert.equal(run.channel, 4);
	assert.deepEqual(
		run.traces.map((trace) => trace.values[0]),
		[2, 12],
	);
	assert.deepEqual(run.traces[0].values, Float64Array.of(2, NaN, 0));
	assert.equal(run.traces[0].us, 0.02);
	assert.deepEqual(
		run.traces.map((trace) => trace.review),
		["pending", "pending"],
	);
	assert.equal(run.traces[1].trigger, 1);
	assert.equal(run.traces[1].triggered, false);
	assert.equal(run.traces[1].clipped, false);
	const renamed = await readRun([csv("renamed.csv", 2)], 4);
	assert.equal(renamed.traces[0].id, run.traces[0].id);
});

test("round trips accepted traces and preserves IDs, gaps and signed zero without exporting source text", async () => {
	const run = await framesRun(history(frame(), frame(), frame(3)), 4);
	assert.notEqual(run.traces[0].id, run.traces[1].id);
	run.traces[1].review = "accepted";
	run.traces[1].note = "private note";
	run.traces[2].review = "excluded";
	run.maker = "Éxplicit maker";
	run.supplyV = 3.3;
	run.pullupOhms = 4700;
	run.started = "private timestamp";

	const blob = await encodeRun(run);
	assert.doesNotMatch(await blob.text(), /private|device-serial|capture\.json/);
	const imported = await readRun([packageFile(blob)], 1);
	const { started: _, ...metadata } = run;
	const { note: __, ...accepted } = run.traces[1];
	assert.deepEqual(imported, { ...metadata, traces: [accepted] });
	assert.deepEqual(imported.traces[0].values, Float64Array.of(2, NaN, -0));
});

test("arbitrary trace IDs are never copied to the package", async () => {
	const run = await framesRun(history(frame()), 4);
	run.traces[0].review = "accepted";
	run.traces[0].id = "private-path-and-device-id";
	const blob = await encodeRun(run);
	assert.doesNotMatch(await blob.text(), /private-path-and-device-id/);
	const reloaded = await readRun([packageFile(blob)], 4);
	assert.notEqual(reloaded.traces[0].id, run.traces[0].id);
	assert.deepEqual(reloaded.traces[0].values, run.traces[0].values);
});

test("rejects corrupted manifests, sample payloads, lengths and versions", async () => {
	const run = await framesRun(history(frame()), 4);
	run.traces[0].review = "accepted";
	const blob = await encodeRun(run);
	const original = new Uint8Array(await blob.arrayBuffer());
	for (const offset of [0, 8, original.indexOf(123), original.length - 1]) {
		const corrupted = original.slice();
		corrupted[offset] ^= 1;
		await assert.rejects(readRun([packageFile(corrupted)], 4), /SwitchLab/);
	}
	await assert.rejects(readRun([packageFile(blob.slice(0, -1))], 4), /length/i);
	await assert.rejects(
		readRun([packageFile(blob), csv("tap.csv", 2)], 4),
		/single|one/i,
	);
});

test("checks schema and sample budget even when the manifest checksum matches", async () => {
	const run = await framesRun(history(frame()), 4);
	run.traces[0].review = "accepted";
	const original = new Uint8Array(await (await encodeRun(run)).arrayBuffer());
	const prefix = original.slice(0, 44);
	const prefixView = new DataView(prefix.buffer);
	const end = prefix.length + prefixView.getUint32(8, true);
	const manifest = JSON.parse(
		new TextDecoder().decode(original.subarray(prefix.length, end)),
	);
	const payload = original.subarray(end);
	const forge = async (changed) => {
		const bytes = new TextEncoder().encode(JSON.stringify(changed));
		prefixView.setUint32(8, bytes.length, true);
		prefix.set(
			new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
			12,
		);
		return new File([prefix, bytes, payload], "forged.switchlab");
	};
	const [entry] = manifest.traces;
	const unknownMetadata = await forge({
		...manifest,
		run: { ...manifest.run, serial: "private" },
	});
	await assert.rejects(readRun([unknownMetadata], 4), /metadata/i);
	const oversized = await forge({
		...manifest,
		traces: [{ ...entry, samples: 8_388_608 }, entry],
	});
	await assert.rejects(readRun([oversized], 4), /sample count/i);
	const duplicate = await forge({ ...manifest, traces: [entry, entry] });
	const duplicatePackage = new File(
		[duplicate, payload],
		"duplicated.switchlab",
	);
	await assert.rejects(readRun([duplicatePackage], 4), /duplicate trace ID/i);
});

test("supports a history visitor and rejects interrupted history, even after a valid frame", async () => {
	const selected = frame();
	selected.raw.setUint8(3, 255);
	selected.acquisition = {
		profile: "not exported",
		sequence: 43,
		usbCompletedMs: 120,
		settings: {
			channels: Array.from({ length: 4 }, () => ({ volts: 0.5, probe: 10 })),
			timeUs: 200,
		},
	};
	const completed = await framesRun(async (visit) => visit(selected), 4);
	const [trace] = completed.traces;
	assert.equal(trace.clipped, true);
	assert.equal(trace.probe, 10);
	assert.ok(trace.voltsPerCode > 0);
	await assert.rejects(
		framesRun(async (visit) => {
			visit(selected);
			return false;
		}, 4),
		/history changed/i,
	);
});

test("rejects duplicate sessions, corrupt inputs, unavailable channels and empty exports", async () => {
	await assert.rejects(readRun([], 4), /session|run/i);
	await assert.rejects(
		readRun([csv("tap.csv", 2), csv("TAP.csv", 3)], 4),
		/duplicate/i,
	);
	await assert.rejects(
		readRun([csv("tap.csv", 2), csv("copy.csv", 2)], 4),
		/duplicate/i,
	);
	await assert.rejects(readRun([csv("tap.csv", 2)], 3), /CH3/);
	await assert.rejects(readRun([new File(["{}"], "bad.json")], 4), /session/i);
	await assert.rejects(
		readRun([new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big.csv")], 4),
		/8 MiB/,
	);
	await assert.rejects(framesRun(history(), 4), /trace|frame/i);
	const run = await framesRun(history(frame()), 4);
	await assert.rejects(encodeRun(run), /accepted/i);
	run.traces[0].review = "accepted";
	run.traces[0].values[1] = Infinity;
	await assert.rejects(encodeRun(run), /voltage|sample/i);
});

test("bounds session and history counts before reading or retaining a 129th trace", async () => {
	const repeated = Array.from({ length: 129 }, () => frame());
	await assert.rejects(framesRun(history(...repeated), 4), /128/);
	await assert.rejects(
		readRun(
			Array.from({ length: 129 }, (_, i) => csv(`tap${i}.csv`, i)),
			4,
		),
		/128/,
	);
});
