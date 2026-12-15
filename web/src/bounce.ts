import type { Frame } from "./record.ts";
import type { Digital, Transient } from "./transient.ts";

import { intervals, measureNoise } from "./transient-samples.ts";

type Contact = Transient & {
	reversals: number;
	longestUs: number;
	excluded: number;
};

function contact(start: number, rising: boolean): Contact {
	return {
		start,
		end: start + 1,
		rising,
		reversals: 0,
		longestUs: 0,
		excluded: 0,
	};
}

export function bounce(
	frame: Pick<Frame, "channels" | "values" | "us">,
	c: Digital,
	limit = Infinity,
): Transient[] {
	const values = frame.values[frame.channels.indexOf(c.channel)];
	if (!values || limit <= 0) return [];
	const events: Transient[] = [];
	const hold = intervals(c.holdUs, frame.us);
	const minPulse = intervals(c.glitchUs, frame.us);
	// A filter that cannot reject any resolved pulse needs no lookahead.
	const glitch = minPulse > 1 ? minPulse : 0;
	let level: boolean | undefined;
	let pending = -1,
		lastEdge = -1,
		noiseStart = -1;
	let event: Contact | undefined;

	function accepts(rising: boolean) {
		return (
			c.direction === "both" || c.direction === (rising ? "rising" : "falling")
		);
	}

	function incomplete(end: number, reason: string) {
		// An unclosed short run is not evidence that a glitch can be excluded.
		const open = event ?? (pending < 0 ? undefined : contact(pending, !level));
		if (open && accepts(open.rising)) {
			open.end = end;
			open.reason = reason;
			events.push(open);
		}
	}

	for (let i = 0; i < values.length && events.length < limit; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) {
			incomplete(i, "Acquisition gap before confirmation");
			event = undefined;
			level = undefined;
			pending = -1;
			continue;
		}
		if (level === undefined) {
			if (v <= c.low) level = false;
			else if (v >= c.high) level = true;
			continue;
		}

		const returns = level ? v >= c.high : v <= c.low;
		if (pending < 0 && (level ? v <= c.low : v >= c.high)) pending = i;
		if (pending >= 0) {
			if (i - pending >= glitch) {
				const edge = pending;
				level = !level;
				if (!event) event = contact(edge, level);
				else {
					const width = (edge - lastEdge) * frame.us;
					event.reversals++;
					event.shortestUs = Math.min(event.shortestUs ?? Infinity, width);
					if (level === event.rising)
						event.longestUs = Math.max(event.longestUs, width);
				}
				lastEdge = noiseStart = edge;
				pending = returns ? i : -1;
			} else if (returns) {
				if (event) event.excluded++;
				else if (accepts(!level)) {
					events.push({
						start: pending,
						end: i + 1,
						rising: !level,
						excluded: 1,
						excludedOnly: true,
						reason: "Excluded glitch",
					});
				}
				noiseStart = i;
				pending = -1;
			}
		}

		if (
			pending < 0 &&
			event &&
			level === event.rising &&
			i - lastEdge >= hold
		) {
			if (accepts(event.rising)) {
				event.settled = lastEdge;
				event.confirmed = lastEdge + hold;
				// Closing a filtered pulse can provide evidence after confirmation.
				event.end = i + 1;
				measureNoise(values, event, noiseStart, event.confirmed + 1);
				events.push(event);
			}
			event = undefined;
		}
	}
	if (events.length < limit)
		incomplete(values.length, "Record ended before confirmation");
	return events;
}
