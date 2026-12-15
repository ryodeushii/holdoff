import packed from "./compensation.json" with { type: "json" };
import { decodeSpi } from "./decode.ts";
import { matches } from "./events.ts";
import type { Frame, View } from "./record.ts";
import { decode, type Settings } from "./settings.ts";

// V1.00/E005 compensation output, CH4 ×1 at 0.5 V/div. No USB identifiers or timestamps.
export function compensation(probe: 1 | 10 = 1, clipped = false) {
	const codes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
	// Deliberately overdrive a simulated ADC, not the physical input or the source record.
	if (clipped)
		for (let i = 0; i < codes.length; i++)
			codes[i] = Math.max(0, Math.min(255, 128 + 2 * (codes[i] - 128)));
	const raw = new DataView(codes.buffer);
	const settings: Settings = {
		channels: [1, 2, 3, 4].map((ch) => ({
			enabled: ch === 4,
			volts: 0.5,
			probe,
			ac: false,
		})),
		samples: 4096,
		timeUs: 200,
		auto: false,
		falling: false,
		source: 3,
		level: 0.5,
	};
	const frame: Frame = {
		name: clipped
			? "Simulated clipping"
			: probe === 10
				? "Simulated ×10 readout"
				: "CH4 compensation",
		setup: `CH4 0.5 V/div DC ×${probe} · 200 µs/div · ${clipped ? "Simulated ADC overload · " : ""}Recorded at ×1 · V1.00/E005`,
		channels: [4],
		raw,
		values: decode(raw, settings, true),
		us: 0.8,
		triggered: true,
		trigger: { channel: 4, level: 0.5 * probe, falling: false, sample: 2048 },
		ranges: [0.5 * probe],
	};
	const edges = matches(
		frame,
		{ kind: "edge", channel: 4, level: probe, slope: "rising" },
		2,
	);
	const rails = codes.reduce(
		(count, code) => count + Number(code === 0 || code === 255),
		0,
	);
	return { frame, rails, first: edges[0].start, second: edges[1].start };
}

type Region = NonNullable<View["region"]>;
const high = 3.3;
const threshold = high / 2;

export function missingPulse() {
	const values = new Float64Array(800);
	const rises = [100, 200, 300, 500, 600, 700];
	for (const i of rises) values.fill(high, i, i + 25);
	const frame: Frame = {
		name: "Synthetic · Missing pulse",
		setup:
			"Synthetic exercise · CH4 0–3.3 V · 1 µs/sample · No hardware capture",
		channels: [4],
		values: [values],
		us: 1,
		triggered: null,
		ranges: [1],
	};
	const choices = rises.slice(1, -2).map((start, i) => ({
		start,
		end: rises[i + 2],
	}));
	const gap = choices[1];
	function check(region: View["region"]) {
		if (!region)
			return {
				correct: false,
				message:
					"Drag between two rising edges to set A and B, or choose an interval.",
			};
		const period = (region.end - region.start) * frame.us;
		if (
			Math.abs(region.start - gap.start) <= 8 &&
			Math.abs(region.end - gap.end) <= 8
		)
			return {
				correct: true,
				message:
					"Correct. The rising edges are 200 µs apart, twice the normal period. The pulse expected at 400 µs is absent from these sampled data.",
			};
		return {
			correct: false,
			message: `Your A/B region spans ${period} µs. Bracket the two consecutive rising edges on either side of the unusually long low interval.`,
		};
	}
	return { frame, choices, check };
}

export function spiBursts() {
	const us = 0.125;
	const cycle = 24;
	const sclk = new Float64Array(800);
	const mosi = new Float64Array(sclk.length);
	const cs = new Float64Array(sclk.length).fill(high);
	const frame: Frame = {
		name: "Synthetic · Bursty SPI",
		setup:
			"Synthetic exercise · CH1 SCLK · CH2 MOSI · CH3 CS · 125 ns/sample · No hardware capture",
		channels: [1, 2, 3],
		values: [sclk, mosi, cs],
		us,
		triggered: null,
		ranges: [1, 1, 1],
	};
	const windows: Region[] = [];
	const bytes = [0xa6, 0x59];
	for (const [i, start] of [32, 480].entries()) {
		const end = start + 10 * cycle;
		windows.push({ start, end });
		cs.fill(0, start, end);
		for (let bit = 0; bit < 8; bit++) {
			const edge = start + (bit + 1) * cycle;
			sclk.fill(high, edge, edge + cycle / 2);
			if (bytes[i] & (0x80 >> bit))
				mosi.fill(high, edge - cycle / 2, edge + cycle / 2);
		}
	}
	const rows = decodeSpi(sclk, 0, cs.length, threshold, {
		mosi,
		cs,
		csActiveHigh: false,
		mode: 0,
		lsb: false,
	});
	const bursts = rows.map((row, i) => {
		const samples = Array.from(
			{ length: 8 },
			(_, bit) => row.start + bit * cycle,
		);
		const bits = samples
			.map((sample) => Number(mosi[sample] >= threshold))
			.join("");
		return { row, bits, samples, window: windows[i] };
	});
	const view: View = {
		first: 0,
		span: sclk.length,
		cursor: 0,
		shifts: [],
		math: "",
		decoder: {
			mode: "spi",
			filter: "",
			settings: {
				sclk: "CH1",
				mosi: "CH2",
				miso: "",
				cs: "CH3",
				spiMode: "0",
				spiOrder: "msb",
				spiCs: "low",
				spiThreshold: String(threshold),
			},
		},
	};
	return { frame, bursts, view, clockUs: cycle * us };
}
