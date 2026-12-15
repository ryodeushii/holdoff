import type { Outcome, Policy, Step, Trial } from "./switch-types.ts";
import { intervals } from "./transient-samples.ts";

// Trial construction supplies one continuous record, ordered labels and
// sorted hysteretic edges. Replay only needs the capture clock and length.
export type SimInput = Pick<Trial, "edges"> & {
	press: { start: number };
	release: { start: number };
	trace: { us: number; values: { length: number } };
};

const MAX_SCANS = 100_000;

function waitScans(ms: number, periodMs: number) {
	// Positive delays start at the first qualifying scan and never expire there.
	const scans = ms === 0 ? 0 : Math.max(1, intervals(ms, periodMs));
	if (!Number.isSafeInteger(scans))
		throw new RangeError("Debounce delay is too large");
	return scans;
}

export function simulate(
	{ trace, edges, press, release }: SimInput,
	{ kind, hz, press: pressSetting, release: releaseSetting }: Policy,
	phase: number,
	steps?: Step[],
): Outcome {
	if (!Number.isFinite(phase) || phase < 0 || phase >= 1)
		throw new RangeError("Scan phase must be in [0, 1)");
	const captureHz = 1e6 / trace.us;
	const periodUs = 1e6 / hz;
	if (
		!Number.isFinite(trace.us) ||
		trace.us <= 0 ||
		!Number.isFinite(hz) ||
		!Number.isFinite(periodUs) ||
		hz <= 0 ||
		hz > captureHz
	)
		throw new RangeError(
			"Scan rate must be positive and no faster than the capture rate",
		);

	let pressWait: number;
	let releaseWait: number;
	switch (kind) {
		case "lockout":
		case "deferred":
		case "asymmetric":
			if (
				!Number.isFinite(pressSetting) ||
				!Number.isFinite(releaseSetting) ||
				pressSetting < 0 ||
				releaseSetting < 0
			)
				throw new RangeError("Debounce delays must be finite and nonnegative");
			pressWait =
				kind === "asymmetric" ? 0 : waitScans(pressSetting, 1000 / hz);
			releaseWait = waitScans(releaseSetting, 1000 / hz);
			break;
		case "consecutive":
		case "integrator":
			if (
				!Number.isSafeInteger(pressSetting) ||
				!Number.isSafeInteger(releaseSetting) ||
				pressSetting < 1 ||
				releaseSetting < 1
			)
				throw new RangeError("Debounce counts must be positive integers");
			pressWait = pressSetting;
			releaseWait = releaseSetting;
			break;
		default:
			throw new RangeError("Unknown debounce policy");
	}

	const samplesPerScan = captureHz / hz;
	const last = (trace.values.length - 1) / samplesPerScan;
	const whole = Math.floor(last);
	const scanCount = whole + (phase <= last - whole ? 1 : 0);
	if (scanCount > MAX_SCANS)
		throw new RangeError(`Replay exceeds ${MAX_SCANS} scans`);

	const pressAt = press.start / samplesPerScan;
	const releaseAt = release.start / samplesPerScan;
	const outcome: Outcome = {
		missedPress: true,
		missedRelease: true,
		extraPress: 0,
		extraRelease: 0,
		wrongFinal: false,
	};
	let edge = 0;
	let nextEdge = edges.length ? edges[0] / samplesPerScan : Infinity;
	let pressed = false;
	let output = false;
	let remaining = 0;
	let count = 0;

	for (let scan = 0; scan < scanCount; scan++) {
		// Compare in scan periods without first adding phase to the integer scan:
		// that addition can round a phase just before an edge onto it.
		while (phase >= nextEdge - scan) {
			pressed = !pressed;
			edge++;
			nextEdge = edge < edges.length ? edges[edge] / samplesPerScan : Infinity;
		}
		const differs = pressed !== output;
		const wait = pressed ? pressWait : releaseWait;
		let accept = false;
		switch (kind) {
			case "lockout":
				if (remaining > 0) remaining--;
				// Lock out both directions for the duration of the accepted edge.
				if (differs && remaining === 0) {
					accept = true;
					remaining = wait;
				}
				break;
			case "deferred":
			case "asymmetric":
				if (!differs) remaining = 0;
				else {
					remaining = remaining > 0 ? remaining - 1 : wait;
					accept = remaining === 0;
				}
				break;
			case "consecutive":
			case "integrator":
				if (differs) count++;
				else count = kind === "integrator" ? Math.max(0, count - 1) : 0;
				if (differs && count === wait) {
					accept = true;
					count = 0;
				}
				break;
		}
		if (accept) {
			output = pressed;
			const sinceRelease = phase - (releaseAt - scan);
			if (output) {
				const sincePress = phase - (pressAt - scan);
				// Press chatter cannot match the release, nor can a late press
				// after the labeled release rescue a missed press.
				if (outcome.missedPress && sincePress >= 0 && sinceRelease < 0) {
					outcome.missedPress = false;
					outcome.pressUs = sincePress * periodUs;
				} else outcome.extraPress++;
			} else if (outcome.missedRelease && sinceRelease >= 0) {
				outcome.missedRelease = false;
				outcome.releaseUs = sinceRelease * periodUs;
			} else outcome.extraRelease++;
		}
		// Timer policies show remaining scan intervals; count policies show
		// evidence toward changing the output. Both are post-scan values.
		steps?.push({
			us: (scan + phase) * periodUs,
			pressed,
			output,
			state: remaining + count,
		});
	}

	outcome.wrongFinal = output;
	if (edge < edges.length)
		outcome.unresolved =
			"Capture ended before a scan saw the last contact transition";
	else if (pressed)
		outcome.unresolved = "Capture ended with the contact still pressed";
	else if (output)
		outcome.unresolved = "Capture ended before releasing the debounced output";
	return outcome;
}
