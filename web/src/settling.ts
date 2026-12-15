import type { Frame } from "./record.ts";
import type { Analog, Transient } from "./transient.ts";

import { intervals, measureNoise, stats } from "./transient-samples.ts";

function measure(
	values: Float64Array,
	event: Transient,
	c: Analog,
	hold: number,
	tail: number,
	gap: boolean,
) {
	const { start, end, rising } = event;
	if (gap) event.reason = "Acquisition gap";
	const baseline = values[start - 1];
	const tailStart = end - 1 - tail;
	const estimate =
		c.target === null && tailStart >= start
			? stats(values, tailStart, end)
			: undefined;
	const target = c.target ?? estimate?.mean;
	if (target === undefined) {
		event.reason ??= "Insufficient target tail";
		return event;
	}
	if (estimate && c.channel === c.source && target >= c.level !== rising) {
		event.reason ??= "Target tail returned across the start threshold";
		return event;
	}
	const amplitude = target - baseline;
	if (c.percent && amplitude === 0) {
		event.reason ??= "No measured step amplitude";
		return event;
	}
	const band = c.percent
		? (c.tolerance / 100) * Math.abs(amplitude)
		: c.tolerance;
	const low = target - band;
	const high = target + band;
	if (estimate && (estimate.min < low || estimate.max > high)) {
		event.reason ??= "Unstable target tail";
		return event;
	}
	event.target = target;
	event.band = band;

	const sign = amplitude === 0 ? (rising ? 1 : -1) : Math.sign(amplitude);
	let run = -1;
	let first = -1;
	let firstEnd = end;
	let late = 0;
	let reached = false;
	let lobe = 0;
	let ringCount = 0;
	let overshoot = 0;
	let undershoot = 0;
	for (let i = start; i < end; i++) {
		const value = values[i];
		const error = (value - target) * sign;
		const side = value < low ? -sign : value > high ? sign : 0;
		if (error >= 0) {
			reached = true;
			overshoot = Math.max(overshoot, error);
		} else if (reached) undershoot = Math.max(undershoot, -error);
		// Count changes between opposite out-of-band lobes, not the initial approach.
		if (reached && side !== 0 && side !== lobe) {
			if (lobe !== 0) ringCount++;
			lobe = side;
		}
		if (side !== 0) {
			if (first >= 0 && run >= 0) {
				if (late === 0) firstEnd = i;
				late++;
			}
			run = -1;
		} else {
			if (run < 0) run = i;
			if (first < 0 && i - run >= hold) first = run;
		}
	}
	event.overshoot = overshoot;
	event.undershoot = undershoot;
	event.ringCount = ringCount;
	event.late = late;
	const settled = c.strict ? run : first;
	const noiseEnd = c.strict ? end : firstEnd;
	if (settled >= 0 && noiseEnd - 1 - settled >= hold) {
		event.settled = settled;
		event.confirmed = settled + hold;
		measureNoise(values, event, settled, noiseEnd);
	}
	if (event.confirmed === undefined) event.reason ??= "Settling not confirmed";
	return event;
}

export function settling(
	frame: Pick<Frame, "channels" | "values" | "us">,
	c: Analog,
	limit = Infinity,
): Transient[] {
	limit = Math.floor(limit);
	if (!(limit > 0)) return [];
	const values = frame.values[frame.channels.indexOf(c.channel)];
	const source = frame.values[frame.channels.indexOf(c.source)];
	if (!values || !source) return [];
	const end = Math.min(values.length, source.length);
	const hold = intervals(c.holdUs, frame.us);
	const tail = Math.max(1, intervals(c.tailUs, frame.us));
	const sourceHold = Math.max(1, hold);
	const sameInput = c.source === c.channel;
	const wantedHigh =
		c.direction === "both" ? undefined : c.direction === "rising";
	const result: Transient[] = [];
	let start = -1;
	let rising = false;
	let previousHigh: boolean | undefined;
	let armedHigh: boolean | undefined;
	let runStart = 0;
	let pending = -1;

	const close = (stop: number, gap: boolean) => {
		if (start >= 0 && (wantedHigh === undefined || rising === wantedHigh)) {
			result.push(
				measure(values, { start, end: stop, rising }, c, hold, tail, gap),
			);
		}
		return result.length >= limit;
	};

	for (let i = 0; i <= end; i++) {
		if (
			i === end ||
			!Number.isFinite(values[i]) ||
			(!sameInput && !Number.isFinite(source[i]))
		) {
			const gap = i < end || values.length !== source.length;
			// A truncated opposite plateau cannot supply the previous step's target.
			// Keep the boundary provisional: it could still be a late excursion.
			if (c.target === null && pending >= 0 && previousHigh !== armedHigh) {
				const full = close(pending, gap);
				const prior = result.at(-1);
				if (c.strict && prior?.start === start)
					prior.reason ??= "Unconfirmed final excursion";
				if (full) break;
				start = runStart;
				rising = Boolean(previousHigh);
			}
			if (close(i, gap)) break;
			start = pending = -1;
			previousHigh = undefined;
			continue;
		}
		const high = source[i] >= c.level;
		if (previousHigh === undefined) {
			previousHigh = armedHigh = high;
			runStart = i;
			continue;
		}
		if (high !== previousHigh) {
			previousHigh = high;
			runStart = i;
			if (!sameInput && (wantedHigh === undefined || high === wantedHigh)) {
				if (close(i, false)) break;
				start = i;
				rising = high;
			} else if (sameInput && start < 0) {
				start = i;
				rising = high;
				armedHigh = undefined;
			}
		}
		if (!sameInput) continue;
		// Ringing does not arm a new gate until the input dwells on one side.
		if (armedHigh === undefined) {
			if (i - runStart >= sourceHold) armedHigh = high;
		} else if (high === armedHigh) {
			if (i - runStart >= sourceHold) pending = -1;
		} else {
			if (pending < 0) pending = i;
			if (i - runStart >= sourceHold) {
				if (close(pending, false)) break;
				start = pending;
				rising = high;
				armedHigh = high;
				pending = -1;
			}
		}
	}
	return result;
}
