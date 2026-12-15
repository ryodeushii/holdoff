import type { Generator } from "./burst.ts";
import type { Settings } from "./settings.ts";

export type RawRecord = {
	generator?: Generator;
	raw: DataView;
	settings: Settings;
	triggered: boolean;
	time: number;
	sequence: number;
};
export const MiB = 1024 * 1024;
export type Retention = { seconds: number; memory: number };
export const standard: Retention = { seconds: 60, memory: 128 };
export function validRetention(value: Retention) {
	return (
		Number.isInteger(value?.seconds) &&
		value.seconds >= 1 &&
		value.seconds <= 86400 &&
		Number.isInteger(value.memory) &&
		value.memory >= 1 &&
		value.memory <= 1024
	);
}

// A run never changes its layout. The transfer's backing buffer is retained, not a decoded copy.
export class HistoryRing {
	private readonly slots: (RawRecord | undefined)[];
	private first = 0;
	private count = 0;
	private readonly frameBytes: number;
	private readonly ageMs: number;
	constructor(first: RawRecord, retention: Retention) {
		this.frameBytes = first.raw.buffer.byteLength;
		if (
			!validRetention(retention) ||
			!this.frameBytes ||
			this.frameBytes > retention.memory * MiB
		)
			throw new Error("Invalid capture history budget.");
		this.ageMs = retention.seconds * 1000;
		this.slots = new Array(
			Math.floor((retention.memory * MiB) / this.frameBytes),
		);
		this.push(first);
	}
	get length() {
		return this.count;
	}
	get bytes() {
		return this.count * this.frameBytes;
	}
	at(index: number) {
		const frame = this.slots[(this.first + index) % this.slots.length];
		if (index < 0 || index >= this.count || !frame)
			throw new RangeError("Frame outside capture history.");
		return frame;
	}
	push(frame: RawRecord) {
		if (frame.raw.buffer.byteLength !== this.frameBytes)
			throw new Error("Capture layout changed during acquisition.");
		const cutoff = frame.time - this.ageMs;
		while (
			this.count &&
			(this.count === this.slots.length || this.at(0).time < cutoff)
		) {
			this.slots[this.first] = undefined;
			this.first = (this.first + 1) % this.slots.length;
			this.count--;
		}
		this.slots[(this.first + this.count) % this.slots.length] = frame;
		this.count++;
	}
}
