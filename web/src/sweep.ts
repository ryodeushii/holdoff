import { acquire } from "./acquire.ts";
import { burst, durationMs, type Generator, maxHz, minHz } from "./burst.ts";
import profile from "./profile.json" with { type: "json" };
import {
	captureLayout,
	intervalUs,
	type Settings,
	sampleDepths,
} from "./settings.ts";

export type SweepPlan = {
	start: number;
	end: number;
	count: number;
	log: boolean;
	dwellMs: number;
	reference: number | null;
	response: number | null;
};

export type SweepPoint = {
	hz: number;
	elapsedMs: number;
	gainDb?: number;
	phaseDeg?: number;
	referenceVpp?: number;
	responseVpp?: number;
	issue?: string;
};

function physicalChannel(channel: number | null): channel is number {
	return (
		channel !== null &&
		Number.isInteger(channel) &&
		channel >= 1 &&
		channel <= 4
	);
}

export function frequencies(plan: SweepPlan): number[] {
	const { start, end, count, log, dwellMs, reference, response } = plan;
	const measured = reference !== null || response !== null;
	if (
		measured &&
		(!physicalChannel(reference) ||
			!physicalChannel(response) ||
			reference === response)
	)
		throw new Error("Choose two different channels (CH1–CH4) or output only.");
	const min = measured ? 32 : minHz;
	const max = measured ? 12_000_000 : maxHz;
	for (const hz of [start, end]) {
		if (!Number.isInteger(hz) || hz < min || hz > max)
			throw new Error(
				measured
					? "Use 32 Hz–12 MHz in whole Hz for measurements."
					: "Use 1 Hz–25 MHz in whole Hz for output only.",
			);
	}
	if (!Number.isInteger(count) || count < 2 || count > 128)
		throw new Error("Use 2–128 whole points.");
	if (!Number.isFinite(dwellMs) || dwellMs < 10 || dwellMs > 10_000)
		throw new Error("Use 10–10,000 ms of dwell per point.");

	const result = [start];
	const ratio = end / start;
	for (let i = 1; i < count; i++) {
		const fraction = i / (count - 1);
		const interpolated = log
			? start * ratio ** fraction
			: start + (end - start) * fraction;
		const hz = i === count - 1 ? end : Math.round(interpolated);
		if (hz === result[i - 1])
			throw new Error(
				"Frequencies repeat after rounding to whole Hz. Use fewer points or widen the span.",
			);
		result.push(hz);
	}
	return result;
}

type Fit = { issue: string } | { peak: number; phase: number };

// A DC term plus sine and cosine at the requested frequency. Centering the
// three variables removes their means before solving the two-by-two system.
function sineFit() {
	let sum = 0,
		squares = 0,
		sine = 0,
		cosine = 0,
		clipped = false;
	return {
		add(code: number, s: number, c: number) {
			sum += code;
			squares += code * code;
			sine += code * s;
			cosine += code * c;
			clipped ||= code <= 1 || code >= 254;
		},
		finish(
			n: number,
			sumS: number,
			sumC: number,
			ss: number,
			cc: number,
			sc: number,
		): Fit {
			if (clipped)
				return { issue: "is clipped. Increase V/div or reduce the signal." };
			const ys = sine - (sum * sumS) / n;
			const yc = cosine - (sum * sumC) / n;
			const determinant = ss * cc - sc * sc;
			const a = (ys * cc - yc * sc) / determinant;
			const b = (yc * ss - ys * sc) / determinant;
			const peak = Math.hypot(a, b);
			// A tone must span at least eight ADC codes peak to peak.
			if (peak < 4)
				return {
					issue:
						"tone is too weak. Check the connection, range, and signal level.",
				};
			const residualRms = Math.sqrt(
				Math.max(0, (squares - (sum * sum) / n - a * ys - b * yc) / n),
			);
			if (residualRms > peak * 0.25)
				return {
					issue:
						"is noisy or distorted. Check the signal. Increase dwell if the circuit needs more time to settle.",
				};
			return { peak, phase: Math.atan2(b, a) };
		},
	};
}

export function measureSweepPoint(
	raw: DataView,
	settings: Settings,
	triggered: boolean,
	hz: number,
): Omit<SweepPoint, "hz" | "elapsedMs"> {
	const { channels, samples, source } = settings;
	const response = channels.findIndex(
		({ enabled }, ch) => enabled && ch !== source,
	);
	const { stride, bytes } = captureLayout(settings);
	if (raw.byteLength !== bytes)
		return { issue: "Incomplete simultaneous capture." };

	const samplesPerCycle = 1e6 / (intervalUs(settings) * hz);
	// Untriggered Auto frames have stale leading slots (see settings.decode).
	const first = triggered ? 0 : 16;
	const n = Math.min(samples - first, Math.floor(32 * samplesPerCycle));
	if (!(samplesPerCycle >= 12 && n >= 4 * samplesPerCycle))
		return {
			issue: "Capture does not resolve enough cycles at this frequency.",
		};

	// With two enabled channels each sample holds two codes in channel order.
	const referenceLane = source < response ? 0 : 1;
	const responseLane = 1 - referenceLane;
	const referenceFit = sineFit(),
		responseFit = sineFit();
	const step = (2 * Math.PI) / samplesPerCycle;
	let sumS = 0,
		sumC = 0,
		sumSS = 0,
		sumCC = 0,
		sumSC = 0;
	for (let i = 0; i < n; i++) {
		const s = Math.sin(i * step),
			c = Math.cos(i * step);
		sumS += s;
		sumC += c;
		sumSS += s * s;
		sumCC += c * c;
		sumSC += s * c;
		const byte = (i + first) * stride;
		referenceFit.add(raw.getUint8(byte + referenceLane), s, c);
		responseFit.add(raw.getUint8(byte + responseLane), s, c);
	}
	const ss = sumSS - (sumS * sumS) / n;
	const cc = sumCC - (sumC * sumC) / n;
	const sc = sumSC - (sumS * sumC) / n;
	const ref = referenceFit.finish(n, sumS, sumC, ss, cc, sc);
	const res = responseFit.finish(n, sumS, sumC, ss, cc, sc);
	function volts(peak: number, ch: number) {
		const { volts, probe } = channels[ch];
		return 2 * peak * ((volts * probe) / profile.counts);
	}
	const referenceVpp = "peak" in ref ? volts(ref.peak, source) : undefined;
	const responseVpp = "peak" in res ? volts(res.peak, response) : undefined;
	if ("issue" in ref || "issue" in res) {
		const issues = [];
		if ("issue" in ref) issues.push(`Reference CH${source + 1} ${ref.issue}`);
		if ("issue" in res) issues.push(`Response CH${response + 1} ${res.issue}`);
		return { referenceVpp, responseVpp, issue: issues.join(" ") };
	}
	if (
		!referenceVpp ||
		!responseVpp ||
		!Number.isFinite(referenceVpp) ||
		!Number.isFinite(responseVpp)
	)
		return {
			issue: "The measured voltages are out of range. Check the probe factors.",
		};
	return {
		referenceVpp,
		responseVpp,
		gainDb: 20 * (Math.log10(responseVpp) - Math.log10(referenceVpp)),
		phaseDeg: ((((res.phase - ref.phase) * 180) / Math.PI + 540) % 360) - 180,
	};
}

function timebase(hz: number, samples: number) {
	// Aim for sixteen cycles in the record, picking the nearest hardware rate.
	const targetNs = 16e9 / (hz * samples);
	let best = profile.times[0];
	let bestError = Infinity;
	for (const time of profile.times) {
		const error = Math.abs(Math.log(time.intervalNs / targetNs));
		if (error < bestError) {
			best = time;
			bestError = error;
		}
	}
	return best.us;
}

async function dwell(ms: number, signal: AbortSignal) {
	signal.throwIfAborted();
	const { promise, resolve } = Promise.withResolvers<void>();
	const timer = setTimeout(resolve, ms);
	const cancel = () => resolve();
	signal.addEventListener("abort", cancel, { once: true });
	await promise;
	clearTimeout(timer);
	signal.removeEventListener("abort", cancel);
	signal.throwIfAborted();
}

const ignoreReport = () => {};

// The caller holds one probe lease for the sweep, so acquire reuses the FPGA
// check done by burst instead of resetting the active DDS before capture.
export async function sweep(
	device: USBDevice,
	offset: DataView,
	gain: DataView,
	plan: SweepPlan,
	wave: Generator,
	settings: Settings,
	signal: AbortSignal,
	progress: (point: SweepPoint) => void,
	outputState: (state: "Active" | "Off" | "Unknown") => void,
): Promise<void> {
	const steps = frequencies(plan);
	if (wave.shape !== "Sine")
		throw new Error("Sweeps require a continuous sine wave.");
	durationMs({ ...wave, hz: steps[0] }, true);

	const { reference, response, dwellMs } = plan;
	const capture =
		reference === null || response === null
			? undefined
			: {
					...settings,
					mode: undefined,
					alternate: undefined,
					pretrigger: 50,
					channels: settings.channels.map((channel, i) => ({
						...channel,
						enabled: i + 1 === reference || i + 1 === response,
					})),
					samples: sampleDepths[0],
					source: reference - 1,
					level: 0,
					auto: true,
					roll: false,
					falling: false,
				};
	for (const hz of steps) {
		signal.throwIfAborted();
		const started = performance.now();
		const step = new AbortController();
		const activeSignal = AbortSignal.any([signal, step.signal]);
		const active = Promise.withResolvers<void>();
		const running = burst(
			device,
			offset,
			gain,
			activeSignal,
			ignoreReport,
			{ ...wave, hz },
			(state) => {
				outputState(state);
				if (state === "Active") active.resolve();
			},
			true,
		).finally(() => step.abort());

		let measurement: Omit<SweepPoint, "hz" | "elapsedMs"> | undefined;
		try {
			await Promise.race([active.promise, running]);
			await dwell(dwellMs, activeSignal);
			if (capture) {
				capture.timeUs = timebase(hz, capture.samples);
				const first = new AbortController();
				await acquire(
					device,
					offset,
					gain,
					AbortSignal.any([activeSignal, first.signal]),
					(raw, _, triggered) => {
						measurement = measureSweepPoint(raw, capture, triggered, hz);
						first.abort();
					},
					ignoreReport,
					capture,
				);
				activeSignal.throwIfAborted();
				if (!measurement) throw new Error("Scope returned no sweep frame.");
			}
		} finally {
			step.abort();
			// Shutdown failures take precedence: output may still be on.
			await running;
		}
		signal.throwIfAborted();
		progress({ hz, elapsedMs: performance.now() - started, ...measurement });
	}
}
