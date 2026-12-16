import type { CanFrame } from "./protocol.ts";

export type I2cFault = "address-nack" | "data-nack";

export interface I2cByte {
	/** An unshifted address, unknown until the full address is observed. */
	address: number | undefined;
	direction: "read" | "write";
	response: "ack" | I2cFault | "read-end";
}

export interface Decoded {
	start: number;
	end: number;
	kind: string;
	detail: string;
	fault?: I2cFault | "break";
	i2c?: I2cByte;
	can?: CanFrame;
}

export function matchesDecoded(row: Decoded, us: number, query: string) {
	const text =
		`${row.kind} ${row.detail} ${row.start * us} ${row.end * us}`.toLowerCase();
	return query
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.every((part) => text.includes(part));
}

export function overlapsRegion(
	row: Decoded,
	region?: { start: number; end: number },
) {
	return Boolean(
		region &&
			region.end > region.start &&
			row.start < region.end &&
			row.end > region.start,
	);
}

export function decodedCsv(
	rows: readonly Decoded[],
	us: number,
	region?: { start: number; end: number },
	query = "",
) {
	const cell = (text: string) => `"${text.replaceAll('"', '""')}"`;
	const lines = ["start_us,end_us,event,detail,partial_start,partial_end"];
	for (const row of rows) {
		if (region && !overlapsRegion(row, region)) continue;
		if (query && !matchesDecoded(row, us, query)) continue;
		const partialStart = region ? row.start < region.start : false;
		const partialEnd = region ? row.end > region.end : false;
		lines.push(
			`${row.start * us},${row.end * us},${cell(row.kind)},${cell(row.detail)},${partialStart},${partialEnd}`,
		);
	}
	if (lines.length === 1) return;
	lines.push("");
	return lines.join("\r\n");
}

const hex = (value: number) =>
	`0x${value.toString(16).toUpperCase().padStart(2, "0")}`;

function level(samples: Float64Array, index: number, threshold: number) {
	const value = samples[index];
	return Number.isFinite(value) ? Number(value >= threshold) : -1;
}

export function decodeUart(
	rx: Float64Array,
	start: number,
	end: number,
	threshold: number,
	samplesPerBit: number,
	maxRows = Infinity,
	waitForIdle = false,
): Decoded[] {
	const rows: Decoded[] = [];
	if (samplesPerBit < 4 || !Number.isFinite(samplesPerBit)) return rows;
	const frameSamples = 10 * samplesPerBit;
	const frameLength = Math.round(frameSamples);
	const stopOffset = Math.floor(9.5 * samplesPerBit);
	end = Math.min(end, rx.length);
	let previous = level(rx, start, threshold);
	let synced = !waitForIdle;
	let high = previous === 1 ? 1 : 0;
	for (let i = start + 1; i < end && rows.length < maxRows; ++i) {
		const bit = level(rx, i, threshold);
		if (waitForIdle && bit === -1) synced = false;
		if (!synced) {
			if (bit === 0 && high >= Math.ceil(frameSamples)) synced = true;
			high = bit === 1 ? high + 1 : 0;
			if (!synced) {
				previous = bit;
				continue;
			}
		}
		const falling = previous === 1 && bit === 0;
		previous = bit;
		if (!falling) continue;
		if (i + stopOffset >= end) break;
		if (level(rx, i + Math.floor(samplesPerBit / 2), threshold) !== 0) continue;
		// Once the stop center is observed, a capture can end during the stop
		// bit. Keep the decoded byte and clip its nominal span to the samples.
		const frameEnd = Math.min(end, i + frameLength);
		let gap = i + 1;
		while (gap < frameEnd && Number.isFinite(rx[gap])) ++gap;
		if (gap < frameEnd) {
			i = gap;
			previous = -1;
			synced = !waitForIdle;
			high = 0;
			continue;
		}
		let value = 0;
		for (let b = 0; b < 8; ++b) {
			value |=
				level(rx, i + Math.floor((b + 1.5) * samplesPerBit), threshold) << b;
		}
		const stop = level(rx, i + stopOffset, threshold);
		if (!stop && !value) {
			// A zero byte with a missing stop is a break only if RX stays
			// continuously low for longer than a full 8N1 frame.
			let release = i + 1;
			while (release < end && level(rx, release, threshold) === 0) ++release;
			const complete = release < end && level(rx, release, threshold) === 1;
			// A gap or capture boundary only proves the low level through the
			// last observed sample, not through the next sample's time.
			const lowSamples = release - i - (complete ? 0 : 1);
			if (lowSamples > frameSamples) {
				const duration = Number((lowSamples / samplesPerBit).toPrecision(5));
				rows.push({
					start: i,
					end: release,
					kind: "UART break",
					detail: `Low for ${complete ? "" : "at least "}${duration} bit times`,
					fault: "break",
				});
				i = release - 1;
				previous = 0;
				continue;
			}
		}
		rows.push({
			start: i,
			end: frameEnd,
			kind: "UART",
			detail: stop ? hex(value) : `${hex(value)} · framing error`,
		});
		// Check for the next start just after the stop-bit decision; with a
		// non-integer sample period, the nominal end can be off by a sample.
		i += stopOffset;
		previous = stop;
	}
	return rows;
}

function i2cTransition(
	clock: number,
	data: number,
	prevClock: number,
	prevData: number,
) {
	if (clock < 0 || data < 0 || prevClock < 0 || prevData < 0) return "gap";
	if (clock === 0) return;
	if (prevClock === 0) return data === prevData ? "sample" : "ambiguous";
	if (data !== prevData) return data ? "stop" : "start";
}

// Revisit only the already-framed byte and its ACK clock. START/STOP and
// incomplete bytes cannot provide nine decisions.
export function i2cByteSamples(
	scl: Float64Array,
	sda: Float64Array,
	row: Decoded,
	threshold: number,
): number[] | undefined {
	if (!Number.isFinite(threshold)) return;
	const indices: number[] = [];
	let prevClock = level(scl, row.start - 1, threshold);
	let prevData = level(sda, row.start - 1, threshold);
	for (let i = row.start; i < row.end; ++i) {
		const clock = level(scl, i, threshold);
		const data = level(sda, i, threshold);
		const transition = i2cTransition(clock, data, prevClock, prevData);
		if (transition === "sample") {
			if (indices.length === 9) return;
			indices.push(i);
		} else if (transition) {
			return;
		}
		prevClock = clock;
		prevData = data;
	}
	if (
		indices.length === 9 &&
		indices[0] === row.start &&
		indices[8] === row.end - 1
	)
		return indices;
}

const i2cResponseLabels: Record<I2cByte["response"], string> = {
	ack: "ACK",
	"address-nack": "Address NACK",
	"data-nack": "Data NACK",
	"read-end": "NACK (read end)",
};

export function decodeI2c(
	scl: Float64Array,
	sda: Float64Array,
	start: number,
	end: number,
	threshold: number,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	end = Math.min(end, scl.length, sda.length);
	let prevClock = level(scl, start, threshold);
	let prevData = level(sda, start, threshold);
	let active = false;
	let phase: "address" | "address-low" | "read" | "write" | "await-boundary" =
		"address";
	let address: number | undefined;
	let tenBitHigh = 0;
	let tenBitAddress: number | undefined;
	let bits = 0;
	let value = 0;
	let byteStart = 0;
	for (let i = start + 1; i < end && rows.length < maxRows; ++i) {
		const clock = level(scl, i, threshold);
		const data = level(sda, i, threshold);
		const transition = i2cTransition(clock, data, prevClock, prevData);
		if (transition === "gap") {
			active = false;
		} else if (transition === "start" || transition === "stop") {
			if (transition === "start") {
				rows.push({
					start: i,
					end: i + 1,
					kind: active ? "Repeated START" : "START",
					detail: "",
				});
				// Only the next header of an uninterrupted transfer can reuse
				// an acknowledged 10-bit address.
				if (!active || phase === "address") tenBitAddress = undefined;
				address = undefined;
				active = true;
				phase = "address";
				bits = 0;
				value = 0;
			} else if (active) {
				rows.push({ start: i, end: i + 1, kind: "STOP", detail: "" });
				active = false;
			}
		} else if (
			active &&
			phase !== "await-boundary" &&
			(transition === "sample" || transition === "ambiguous")
		) {
			if (transition === "ambiguous") {
				// The order of two transitions between the same samples is unknown.
				active = false;
			} else if (bits === 8) {
				let kind = "Data";
				let detail = hex(value);
				let direction: I2cByte["direction"] =
					phase === "read" ? "read" : "write";
				let response: I2cByte["response"] = "ack";
				if (phase === "address") {
					const reading = Boolean(value & 1);
					const tenBit = (value & 0xf8) === 0xf0;
					direction = reading ? "read" : "write";
					kind = tenBit ? "10-bit header" : "Address";
					detail = `${tenBit ? hex(value) : hex(value >> 1)} ${reading ? "R" : "W"}`;
					if (tenBit) {
						tenBitHigh = (value & 0x06) << 7;
						if (
							reading &&
							tenBitAddress !== undefined &&
							(tenBitAddress & 0x300) === tenBitHigh
						) {
							address = tenBitAddress;
						}
					} else {
						address = value >> 1;
					}
					tenBitAddress = tenBit && reading && !data ? address : undefined;
					phase = reading ? "read" : tenBit ? "address-low" : "write";
				} else if (phase === "address-low") {
					kind = "Address low byte";
					address = tenBitHigh | value;
					if (!data) tenBitAddress = address;
					phase = "write";
				}
				if (data) {
					if (kind !== "Data") {
						response = "address-nack";
						phase = "await-boundary";
					} else if (phase === "read") {
						// The controller NACKs the last byte it reads.
						response = "read-end";
						phase = "await-boundary";
					} else {
						response = "data-nack";
					}
				}
				const row: Decoded = {
					start: byteStart,
					end: i + 1,
					kind,
					detail: `${detail} · ${i2cResponseLabels[response]}`,
					i2c: { address, direction, response },
				};
				if (response === "address-nack" || response === "data-nack")
					row.fault = response;
				rows.push(row);
				bits = 0;
				value = 0;
			} else {
				if (bits === 0) byteStart = i;
				value = (value << 1) | data;
				++bits;
			}
		}
		prevClock = clock;
		prevData = data;
	}
	return rows;
}

interface SpiSignals {
	mosi?: Float64Array;
	miso?: Float64Array;
	cs?: Float64Array;
	csActiveHigh: boolean;
	mode: number;
	lsb: boolean;
}

export function spiSampleLevel(mode: number): number {
	const idle = mode >> 1;
	return mode & 1 ? idle : 1 - idle;
}

export function decodeSpi(
	sclk: Float64Array,
	start: number,
	end: number,
	threshold: number,
	{ mosi, miso, cs, csActiveHigh, mode, lsb }: SpiSignals,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	if (!mosi && !miso) return rows;
	end = Math.min(
		end,
		sclk.length,
		mosi?.length ?? end,
		miso?.length ?? end,
		cs?.length ?? end,
	);
	const idle = mode >> 1;
	const sampleLevel = spiSampleLevel(mode);
	const activeLevel = Number(csActiveHigh);
	let prevClock = level(sclk, start, threshold);
	let prevCs = cs ? level(cs, start, threshold) : activeLevel;
	let framed = !cs;
	let bits = 0;
	let tx = 0;
	let rx = 0;
	let byteStart = 0;
	for (let i = start + 1; i < end && rows.length < maxRows; ++i) {
		const clock = level(sclk, i, threshold);
		const chip = cs ? level(cs, i, threshold) : activeLevel;
		const out = mosi ? level(mosi, i, threshold) : 0;
		const input = miso ? level(miso, i, threshold) : 0;
		const invalid =
			clock < 0 || prevClock < 0 || chip < 0 || out < 0 || input < 0;
		if (invalid || chip !== activeLevel) {
			framed = !cs;
			bits = 0;
		} else if (cs && prevCs === 1 - activeLevel) {
			// If the window starts with CS asserted, wait for the next assertion.
			// A clock already away from idle at assertion cannot establish phase.
			framed = clock === idle && prevClock === idle;
			bits = 0;
		} else if (framed && clock === sampleLevel && clock !== prevClock) {
			if (bits === 0) {
				byteStart = i;
				tx = 0;
				rx = 0;
			}
			const shift = lsb ? bits : 7 - bits;
			tx |= out << shift;
			rx |= input << shift;
			if (++bits === 8) {
				const detail = `${mosi ? `MOSI ${hex(tx)}` : ""}${mosi && miso ? " · " : ""}${miso ? `MISO ${hex(rx)}` : ""}`;
				rows.push({ start: byteStart, end: i + 1, kind: "SPI", detail });
				bits = 0;
			}
		}
		prevClock = clock;
		prevCs = chip;
	}
	return rows;
}
