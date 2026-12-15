import packed from "./compensation.json" with { type: "json" };
import { matches } from "./events.ts";
import type { Frame } from "./record.ts";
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
