import assert from "node:assert/strict";
import test from "node:test";
import {
	captureWindow,
	decode,
	defaults,
	intervalUs,
} from "../src/settings.ts";
import { defaultSwitching, measureSwitching } from "../src/switching.ts";
import slow from "./fixtures/pc817-5msps.json" with { type: "json" };
import fast from "./fixtures/pc817-25msps.json" with { type: "json" };

// Original interleaved CH3 / CH4 ADC bytes, not simulation. Setup and independent
// crossing measurements: docs/hardware.md, PC817 switching with a 4.7 kΩ pull-up.
const measurements = [
	[1000, 3.359, 48.1],
	[2000, 3.359, 46.1],
	[5000, 3.276, 40],
	[10000, 2.945, 29.3],
	[15000, 2.407, 17.8],
	[20000, 1.827, 5.3],
	[25000, 1.33, 0],
	[30000, 0.957, 0],
	[40000, 0.502, 0],
	[50000, 0.295, 0],
	[75000, 0.171, 0],
	[100000, 0.129, 0],
];
function near(value, expected, tolerance) {
	assert.ok(
		Math.abs(value - expected) <= tolerance,
		`got ${value}, expected ${expected} ± ${tolerance}`,
	);
}
for (const [hz, peak, duty] of measurements)
	test(`PC817: measured collector at ${hz} Hz`, () => {
		const raw = Buffer.from(slow[hz] ?? fast[hz], "base64");
		const settings = {
			...defaults,
			// Recorded and measured under the first web conversion (24.15 counts/div),
			// which the app still applies when it replays captures of that version.
			legacyScale: true,
			source: 2,
			level: 1.5,
			auto: true,
			samples: 32768,
			timeUs: hz === 1000 ? 50 : 10,
			channels: defaults.channels.map((c) => ({ ...c, volts: 1 })),
		};
		const [drive, output] = decode(
			new DataView(raw.buffer, raw.byteOffset, raw.byteLength),
			settings,
			true,
		);
		const { firstSample, endSample } = captureWindow(settings.samples, 2, true);
		const result = measureSwitching(
			drive,
			output,
			intervalUs(settings),
			{ ...defaultSwitching, limits: { minDutyPct: 20, maxDelayUs: 6 } },
			firstSample,
			endSample,
		);
		assert.equal(result.verdict, hz <= 10000 ? "pass" : "fail");
		near(result.maxV, peak, 0.001);
		near(result.duty, duty, 0.1);
		// Compare to the observed CH3 edges rather than assuming the two
		// hardware clocks have exactly their nominal frequencies.
		const edges = [];
		for (let i = 1; i < endSample; i++)
			if (drive[i - 1] < 1.5 && drive[i] >= 1.5) edges.push(i);
		const observed =
			((edges.at(-1) - edges[0]) * intervalUs(settings)) / (edges.length - 1);
		near(result.drivePeriodUs, observed, intervalUs(settings));
		assert.equal(result.logic, hz <= 15000 ? "pass" : "fail");
		if (hz === 1000) {
			near(result.delayUs, 4.8, 0.1);
			near(result.oppositeDelayUs, 23.8, 0.1);
			near(result.riseUs, 40.8, 0.1);
			near(result.fallUs, 4.3, 0.1);
		}
		if (hz >= 10000) {
			assert.equal(result.riseUs, undefined);
			assert.equal(result.fallUs, undefined);
		}
		if (hz >= 25000) {
			assert.equal(result.delayUs, undefined);
			assert.equal(result.pairs, 0);
		}
	});
