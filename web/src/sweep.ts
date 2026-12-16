import { acquire } from "./acquire.ts";
import { burst, durationMs, type Generator, maxHz, minHz } from "./burst.ts";
import {
	captureLayout,
	captureWindow,
	decode,
	intervalUs,
	maxSamples,
	type Settings,
	sampleDepths,
	times,
	timing,
	validate,
	voltsPerCode,
} from "./settings.ts";
import {
	measureSwitching,
	type SwitchingResult,
	type SwitchingSpec,
	validateSwitching,
} from "./switching.ts";

export type SweepPlan = {
	stepsHz?: number[];
	switching?: { spec: SwitchingSpec; duty: number; phase: number };
	start: number;
	end: number;
	count: number;
	log: boolean;
	dwellMs: number;
	minimumCycles: number;
	reference: number | null;
	response: number | null;
};

export const defaultMinimumCycles = 4;
export const maxSweepCycles = 32;
export const maxSweepPoints = 128;

type SweepInput = Readonly<Settings["channels"][number] & { channel: number }>;

export type SweepEvidence = Readonly<{
	conversionVersion: 1 | 2;
	calibration?: Settings["calibration"];
	// The measurement owns the USB readback buffer; inspection never mutates it.
	raw: Pick<DataView, "byteLength" | "getUint8">;
	timeUs: number;
	triggered: boolean;
	firstSample: number;
	endSample: number;
	fittedSamples: number;
	reference: SweepInput;
	response: SweepInput;
}>;

export type SweepPoint = {
	switching?: SwitchingResult;
	hz: number;
	elapsedMs: number;
	gainDb?: number;
	phaseDeg?: number;
	referenceVpp?: number;
	responseVpp?: number;
	issue?: string;
	evidence?: SweepEvidence;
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
	const {
		start,
		end,
		count,
		log,
		dwellMs,
		minimumCycles,
		reference,
		response,
	} = plan;
	const measured = reference !== null || response !== null;
	if (
		measured &&
		(!physicalChannel(reference) ||
			!physicalChannel(response) ||
			reference === response)
	)
		throw new Error("Choose two different channels (CH1–CH4) or output only.");
	if (plan.switching !== undefined) {
		const s = plan.switching;
		if (
			!measured ||
			!s ||
			!Number.isInteger(s.duty) ||
			s.duty < 1 ||
			s.duty > 99 ||
			!Number.isInteger(s.phase) ||
			s.phase < 0 ||
			s.phase > 359
		)
			throw Error(
				"Switching requires two channels and valid square-wave settings.",
			);
		validateSwitching(s.spec);
	}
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
	const repeat = measured && count === 1 && start === end;
	if (
		!repeat &&
		(!Number.isInteger(count) || count < 2 || count > maxSweepPoints)
	)
		throw new Error(`Use 2–${maxSweepPoints} whole points.`);
	if (!Number.isFinite(dwellMs) || dwellMs < 10 || dwellMs > 10_000)
		throw new Error("Use 10–10,000 ms of dwell per point.");
	if (
		measured &&
		(!Number.isInteger(minimumCycles) ||
			minimumCycles < defaultMinimumCycles ||
			minimumCycles > maxSweepCycles)
	)
		throw new Error(
			`Use ${defaultMinimumCycles}–${maxSweepCycles} whole measured cycles.`,
		);

	const { stepsHz } = plan;
	if (stepsHz !== undefined) {
		if (
			!Array.isArray(stepsHz) ||
			stepsHz.length !== count ||
			stepsHz[0] !== start ||
			stepsHz[count - 1] !== end ||
			repeat
		)
			throw Error("Frequency list must match the sweep range and point count.");
		for (let i = 1; i < count; i++) {
			const step = stepsHz[i];
			if (
				!Number.isInteger(step) ||
				(start < end ? step <= stepsHz[i - 1] : step >= stepsHz[i - 1])
			)
				throw Error(
					"Use strictly increasing or decreasing whole Hz without duplicate points.",
				);
		}
	}
	const result = stepsHz ?? [start];
	const ratio = end / start;
	for (let i = result.length; i < count; i++) {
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
	if (plan.switching)
		for (const hz of result)
			switchCapture(hz, minimumCycles, plan.switching.duty);
	return result;
}

// Spend the dual-input RAM budget on edge resolution, not on extra cycles.
export function switchCapture(hz: number, cycles: number, duty: number) {
	const samples = maxSamples(2),
		{ firstSample, endSample } = captureWindow(samples, 2, false);
	let timeUs: number | undefined;
	for (const us of times) {
		const period = 1e9 / (timing(us).intervalNs * hz);
		if (
			(period * Math.min(duty, 100 - duty)) / 100 < 4 ||
			(endSample - firstSample - 1) / period < cycles
		)
			continue;
		if (timeUs === undefined || us < timeUs) timeUs = us;
	}
	if (timeUs === undefined)
		throw Error(
			`Cannot resolve ${cycles} cycles with at least four samples per square-wave state at ${hz} Hz.`,
		);
	return { samples, timeUs };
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

function fitWindow(
	raw: SweepEvidence["raw"],
	referenceLane: number,
	step: number,
	first: number,
	n: number,
) {
	const responseLane = 1 - referenceLane;
	const referenceFit = sineFit(),
		responseFit = sineFit();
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
		const byte = (i + first) * 2;
		referenceFit.add(raw.getUint8(byte + referenceLane), s, c);
		responseFit.add(raw.getUint8(byte + responseLane), s, c);
	}
	const ss = sumSS - (sumS * sumS) / n;
	const cc = sumCC - (sumC * sumC) / n;
	const sc = sumSC - (sumS * sumC) / n;
	return {
		ref: referenceFit.finish(n, sumS, sumC, ss, cc, sc),
		res: responseFit.finish(n, sumS, sumC, ss, cc, sc),
	};
}

const wrapDegrees = (rad: number) =>
	(((((rad * 180) / Math.PI + 180) % 360) + 360) % 360) - 180;

export function measureSweepPoint(
	raw: DataView,
	settings: Settings,
	triggered: boolean,
	hz: number,
	minimumCycles = defaultMinimumCycles,
	switching?: SwitchingSpec,
): Omit<SweepPoint, "hz" | "elapsedMs"> {
	const { channels, samples, source, timeUs } = settings;
	const response = channels.findIndex(
		({ enabled }, ch) => enabled && ch !== source,
	);
	const { stride, bytes } = captureLayout(settings);
	if (raw.byteLength !== bytes || stride !== 2)
		return { issue: "Incomplete simultaneous capture." };

	const { firstSample, endSample } = captureWindow(samples, stride, triggered);
	const samplesPerCycle = 1e9 / (timing(timeUs).intervalNs * hz);
	const n = switching
		? endSample - firstSample
		: Math.min(
				endSample - firstSample,
				Math.ceil(maxSweepCycles * samplesPerCycle) + 1,
			);
	const resolved =
		samplesPerCycle >= (switching ? 8 : 12) &&
		(n - 1) / samplesPerCycle + 1e-9 >= minimumCycles;
	const evidence: SweepEvidence = {
		conversionVersion: settings.legacyScale ? 1 : 2,
		...(settings.calibration && { calibration: settings.calibration }),
		raw,
		timeUs,
		triggered,
		firstSample,
		endSample,
		fittedSamples: resolved ? n : 0,
		reference: { ...channels[source], channel: source + 1 },
		response: { ...channels[response], channel: response + 1 },
	};
	if (!resolved)
		return {
			evidence,
			issue: `Capture does not resolve ${minimumCycles} measured cycles (at least 12 samples per cycle).`,
		};

	if (switching) {
		for (let i = firstSample * 2; i < endSample * 2; i++) {
			const code = raw.getUint8(i);
			if (code <= 1 || code >= 254)
				return {
					evidence,
					issue: "ADC clipping. Increase V/div or reduce the signal.",
				};
		}
		const rows = decode(raw, settings, triggered);
		const lane = source < response ? 0 : 1;
		const result = measureSwitching(
			rows[lane],
			rows[1 - lane],
			intervalUs(settings),
			switching,
			firstSample,
			endSample,
		);
		// Avoid attributing an unrelated or missing drive to the requested point.
		const period = 1e6 / hz;
		if (result.drivePeriodUs === undefined)
			return {
				evidence,
				issue: `No complete drive period. ${result.driveMid === undefined ? "Drive thresholds could not be resolved." : "Check reference wiring, range and thresholds."}`,
			};
		if (
			Math.abs(result.drivePeriodUs - period) >
			0.02 * period + intervalUs(settings)
		)
			return {
				evidence,
				issue: `Measured drive ${Number((1e6 / result.drivePeriodUs).toPrecision(5))} Hz does not match ${hz} Hz.`,
			};
		return {
			evidence,
			switching: result,
			issue: result.verdict === "pass" ? undefined : result.assessment,
		};
	}
	// Both channels share the same packed frame and nominal sample clock.
	const referenceLane = source < response ? 0 : 1;
	const step = (2 * Math.PI) / samplesPerCycle;
	const { ref, res } = fitWindow(raw, referenceLane, step, firstSample, n);
	function volts(peak: number, ch: number) {
		return 2 * peak * voltsPerCode(settings, ch);
	}
	const referenceVpp = "peak" in ref ? volts(ref.peak, source) : undefined;
	const responseVpp = "peak" in res ? volts(res.peak, response) : undefined;
	if ("issue" in ref || "issue" in res) {
		const issues = [];
		if ("issue" in ref) issues.push(`Reference CH${source + 1} ${ref.issue}`);
		if ("issue" in res) issues.push(`Response CH${response + 1} ${res.issue}`);
		return { evidence, referenceVpp, responseVpp, issue: issues.join(" ") };
	}
	if (
		!referenceVpp ||
		!responseVpp ||
		!Number.isFinite(referenceVpp) ||
		!Number.isFinite(responseVpp)
	)
		return {
			evidence,
			issue: "The measured voltages are out of range. Check the probe factors.",
		};

	const half = Math.floor(n / 2);
	const early = fitWindow(raw, referenceLane, step, firstSample, half);
	const late = fitWindow(
		raw,
		referenceLane,
		step,
		firstSample + half,
		n - half,
	);
	if (
		"phase" in early.ref &&
		"phase" in early.res &&
		"phase" in late.ref &&
		"phase" in late.res &&
		Math.abs(
			wrapDegrees(
				late.res.phase - late.ref.phase - early.res.phase + early.ref.phase,
			),
		) > 15
	)
		return {
			evidence,
			referenceVpp,
			responseVpp,
			issue:
				"Relative phase is unstable between capture halves (over 15°). Check the signal or increase dwell.",
		};

	return {
		evidence,
		referenceVpp,
		responseVpp,
		gainDb: 20 * (Math.log10(responseVpp) - Math.log10(referenceVpp)),
		phaseDeg: wrapDegrees(res.phase - ref.phase),
	};
}

export function sweepCapture(hz: number, minimumCycles: number) {
	for (const samples of sampleDepths) {
		if (samples > maxSamples(2)) break;
		const { firstSample, endSample } = captureWindow(samples, 2, false);
		const span = endSample - firstSample - 1;
		let timeUs: number | undefined;
		let bestError = Infinity;
		for (const us of times) {
			const samplesPerCycle = 1e9 / (timing(us).intervalNs * hz);
			const cycles = span / samplesPerCycle;
			if (samplesPerCycle < 12 || cycles + 1e-9 < minimumCycles) continue;
			// Keep the shortest supported record; aim for at least 16 cycles.
			const error = Math.abs(Math.log(cycles / Math.max(16, minimumCycles)));
			if (error < bestError) {
				timeUs = us;
				bestError = error;
			}
		}
		if (timeUs !== undefined) return { samples, timeUs };
	}
	throw new Error(
		`Cannot capture ${minimumCycles} measured cycles at ${hz} Hz.`,
	);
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
	const square = plan.switching;
	if (square) {
		if (
			wave.shape !== "Square" ||
			(wave.duty ?? 50) !== square.duty ||
			(wave.phase ?? 0) !== square.phase
		)
			throw Error("Use the matching continuous square draft.");
	} else if (wave.shape !== "Sine")
		throw new Error("Sweeps require a continuous sine wave.");
	durationMs({ ...wave, hz: Math.max(...steps) }, true);

	const { reference, response, dwellMs, minimumCycles } = plan;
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
					source: reference - 1,
					level: square ? wave.offset : 0,
					auto: true,
					roll: false,
					falling: false,
				};
	if (square && capture?.channels.some((c) => c.enabled && c.ac))
		throw Error(
			"Use DC coupling on both switching inputs to check logic levels.",
		);
	const frames =
		capture &&
		steps.map((hz) => {
			const timing = square
				? switchCapture(hz, minimumCycles, square.duty)
				: sweepCapture(hz, minimumCycles);
			const frame = { ...capture, ...timing };
			validate(frame);
			return frame;
		});
	for (const [index, hz] of steps.entries()) {
		signal.throwIfAborted();
		const started = performance.now();
		const frame = frames?.[index];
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

		let received: { raw: DataView; triggered: boolean } | undefined;
		try {
			await Promise.race([active.promise, running]);
			await dwell(dwellMs, activeSignal);
			if (frame) {
				const first = new AbortController();
				await acquire(
					device,
					offset,
					gain,
					AbortSignal.any([activeSignal, first.signal]),
					(raw, _, triggered) => {
						received = { raw, triggered };
						first.abort();
					},
					ignoreReport,
					frame,
				);
				activeSignal.throwIfAborted();
				if (!received) throw new Error("Scope returned no sweep frame.");
			}
		} finally {
			step.abort();
			// Shutdown failures take precedence: output may still be on.
			await running;
		}
		signal.throwIfAborted();
		const measurement =
			received && frame
				? measureSweepPoint(
						received.raw,
						frame,
						received.triggered,
						hz,
						minimumCycles,
						square?.spec,
					)
				: undefined;
		progress({ hz, elapsedMs: performance.now() - started, ...measurement });
	}
}
