import { defaults, intervalUs } from "../src/settings.ts";
import { measureSweepPoint } from "../src/sweep.ts";

export function trialFixture() {
	const plan = {
		start: 930,
		end: 1240,
		count: 2,
		log: false,
		dwellMs: 10,
		minimumCycles: 4,
		reference: 1,
		response: 2,
	};
	const levels = { vpp: 1, offset: 0 };
	const settings = {
		...defaults,
		channels: defaults.channels.map((channel, i) => ({
			...channel,
			enabled: i < 2,
		})),
		source: 0,
		samples: 4096,
		timeUs: 1000,
		auto: true,
	};
	const step = (2 * Math.PI * intervalUs(settings)) / 1e6;
	const code = (signal) => Math.round(Math.max(0, Math.min(255, 128 + signal)));
	function point(hz, phaseDeg, referencePeak, responsePeak) {
		const phase = (phaseDeg * Math.PI) / 180;
		const raw = new DataView(new ArrayBuffer(settings.samples * 2));
		for (let i = 16; i < settings.samples; i++) {
			const angle = step * hz * i;
			raw.setUint8(i * 2, code(referencePeak * Math.sin(angle)));
			raw.setUint8(i * 2 + 1, code(responsePeak * Math.sin(angle + phase)));
		}
		return {
			hz,
			elapsedMs: 60,
			...measureSweepPoint(raw, settings, false, hz, plan.minimumCycles),
		};
	}
	return {
		plan,
		...levels,
		points: [point(plan.start, 179, 50, 25), point(plan.end, -45, 50, 50)],
		repeats: [
			{ ...levels, point: point(plan.start, -179, 50, 50) },
			{ ...levels, point: point(plan.start, 179, 2, 50) },
			{ ...levels, point: point(plan.start, 179, 50, 180) },
		],
	};
}
