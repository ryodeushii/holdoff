import type { Decoded } from "./decode.ts";
import { decodeCan } from "./protocol.ts";

const CAN_RATES = [
	1_000_000, 800_000, 500_000, 250_000, 125_000, 100_000, 50_000, 20_000,
	10_000,
];

/**
 * Finds a unique common Classic CAN bit rate with at least one complete,
 * structurally valid, CRC-good frame. An absent ACK does not invalidate CRC
 * evidence. `us` is the sample interval in microseconds.
 */
export function estimateCanRate(
	samples: Float64Array,
	us: number,
	threshold: number,
	dominantHigh: boolean,
): { rate: number; count: number } | undefined {
	if (!Number.isFinite(us) || us <= 0 || !Number.isFinite(threshold)) return;
	let estimate: { rate: number; count: number } | undefined;
	for (const rate of CAN_RATES) {
		const period = 1e6 / rate / us;
		if (period < 8) continue;
		let count = 0;
		for (const { can } of decodeCan(
			samples,
			0,
			samples.length,
			threshold,
			period,
			dominantHigh,
		)) {
			if (
				can?.id !== undefined &&
				can.faults.every((fault) => fault === "no-ack")
			) {
				if (estimate) return;
				++count;
			}
		}
		if (count) estimate = { rate, count };
	}
	return estimate;
}

interface CanGroup {
	id: number;
	extended: boolean;
	count: number;
	last: number[];
	changed: number[];
	minUs?: number;
	maxUs?: number;
	late: number[];
	start: number;
}

/**
 * Summarizes data frames in decoder order, separating standard and extended IDs.
 * Changes compare the latest payload with its predecessor, including added or
 * removed bytes. Faulted frames and sample gaps break all comparisons. Late
 * starts follow observed intervals strictly greater than `expectedUs`; trailing
 * silence alone is not evidence of a missing frame.
 */
export function canGroups(
	rows: Decoded[],
	us: number,
	expectedUs?: number,
): CanGroup[] {
	const groups = new Map<
		number,
		{ group: CanGroup; lastStart: number; segment: number }
	>();
	let run: number | undefined;
	let segment = 0;
	for (const { can, start } of rows) {
		if (!can) continue;
		if (can.run !== run || can.faults.length) ++segment;
		run = can.run;
		if (can.faults.length || can.id === undefined || can.remote) continue;

		const { id, data } = can;
		const extended = can.extended === true;
		const key = 2 * id + Number(extended);
		const previous = groups.get(key);
		if (!previous) {
			groups.set(key, {
				group: {
					id,
					extended,
					count: 1,
					last: data,
					changed: [],
					late: [],
					start,
				},
				lastStart: start,
				segment,
			});
			continue;
		}

		const { group } = previous;
		group.changed.length = 0;
		if (previous.segment === segment) {
			const length = Math.max(group.last.length, data.length);
			for (let i = 0; i < length; ++i) {
				if (group.last[i] !== data[i]) group.changed.push(i);
			}
			const interval = (start - previous.lastStart) * us;
			group.minUs = Math.min(group.minUs ?? interval, interval);
			group.maxUs = Math.max(group.maxUs ?? interval, interval);
			if (expectedUs !== undefined && interval > expectedUs)
				group.late.push(start);
		}
		group.last = data;
		++group.count;
		previous.lastStart = start;
		previous.segment = segment;
	}

	return Array.from(groups.values(), ({ group }) => {
		group.last = group.last.slice();
		return group;
	});
}
