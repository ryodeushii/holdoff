import { type Decoded, decodeI2c, decodeSpi, decodeUart } from "./decode.ts";
import type { Match } from "./events.ts";
import type { Frame } from "./record.ts";

type Channel = 1 | 2 | 3 | 4;
type ByteCondition = { kind: "protocol"; byte: number; threshold: number };
export type ProtocolCondition = ByteCondition &
	(
		| { protocol: "uart"; rx: Channel; baud: number }
		| {
				protocol: "spi";
				sclk: Channel;
				line: Channel;
				role: "MOSI" | "MISO";
				cs?: Channel;
				csActiveHigh: boolean;
				mode: number;
				lsb: boolean;
		  }
		| { protocol: "i2c"; scl: Channel; sda: Channel; field: "data" | "address" }
	);

export const physicalChannels = [1, 2, 3, 4] as const;
const hex = (byte: number) =>
	`0x${byte.toString(16).toUpperCase().padStart(2, "0")}`;
const bitSamples = (baud: number, us: number) => 1e6 / baud / us;

export function validateProtocolCondition(
	c: ProtocolCondition,
	channel: (id: number) => void,
) {
	if (!Number.isInteger(c.byte) || c.byte < 0 || c.byte > 255)
		throw new Error("Enter one hexadecimal byte from 00 to FF.");
	if (!Number.isFinite(c.threshold))
		throw new Error("Enter a finite voltage threshold.");
	const inputs =
		c.protocol === "uart"
			? [c.rx]
			: c.protocol === "i2c"
				? [c.scl, c.sda]
				: c.cs === undefined
					? [c.sclk, c.line]
					: [c.sclk, c.line, c.cs];
	for (const input of inputs) channel(input);
	if (new Set(inputs).size !== inputs.length)
		throw new Error("Assign a different physical input to each signal.");
	if (c.protocol === "uart" && (!Number.isFinite(c.baud) || c.baud <= 0))
		throw new Error("Enter a baud rate greater than zero.");
	if (
		c.protocol === "spi" &&
		(!Number.isInteger(c.mode) || c.mode < 0 || c.mode > 3)
	)
		throw new Error("Select SPI mode 0, 1, 2, or 3.");
	if (c.protocol === "i2c" && c.field === "address" && (c.byte & 0xf8) === 0xf0)
		throw new Error(
			"That byte is a 10-bit address header. Select a 7-bit address byte.",
		);
}

export function describeProtocol(c: ProtocolCondition) {
	const target = hex(c.byte);
	const threshold = ` at ${c.threshold} V`;
	switch (c.protocol) {
		case "uart":
			return `UART ${target} · CH${c.rx} RX${threshold} · ${c.baud} baud, 8N1`;
		case "spi":
			return `SPI ${c.role} ${target} · CH${c.line} data, CH${c.sclk} clock${threshold} · Mode ${c.mode}, ${c.lsb ? "LSB" : "MSB"} first${c.cs === undefined ? " · No CS" : ` · CH${c.cs} CS active ${c.csActiveHigh ? "high" : "low"}`}`;
		case "i2c":
			return `I²C ${c.field} ${target} · CH${c.scl} SCL, CH${c.sda} SDA${threshold}`;
	}
}

export function uartUndersampled(c: ProtocolCondition, us: number) {
	if (c.protocol !== "uart") return false;
	const period = bitSamples(c.baud, us);
	return !Number.isFinite(period) || period < 4;
}

export function protocolMatches(
	{ channels, values, us }: Pick<Frame, "channels" | "values" | "us">,
	c: ProtocolCondition,
	limit: number,
): Match[] {
	function physical(channel: Channel) {
		return physicalChannels.includes(channel)
			? values[channels.indexOf(channel)]
			: undefined;
	}
	const target = hex(c.byte);
	let rows: Decoded[];
	let kind: string;
	let detail: string;
	let ack = false;
	// The decoders reset at gaps. Decode one bounded capture at a time without
	// a row cap: preceding nonmatches can outnumber the requested matches.
	switch (c.protocol) {
		case "uart": {
			const rx = physical(c.rx);
			if (!rx || uartUndersampled(c, us)) return [];
			rows = decodeUart(rx, 0, rx.length, c.threshold, bitSamples(c.baud, us));
			kind = "UART";
			detail = target;
			break;
		}
		case "spi": {
			const clock = physical(c.sclk);
			const line = physical(c.line);
			const cs = c.cs === undefined ? undefined : physical(c.cs);
			if (
				!clock ||
				!line ||
				clock === line ||
				(c.cs !== undefined && !cs) ||
				cs === clock ||
				cs === line
			)
				return [];
			rows = decodeSpi(clock, 0, clock.length, c.threshold, {
				mosi: c.role === "MOSI" ? line : undefined,
				miso: c.role === "MISO" ? line : undefined,
				cs,
				csActiveHigh: c.csActiveHigh,
				mode: c.mode,
				lsb: c.lsb,
			});
			kind = "SPI";
			detail = `${c.role} ${target}`;
			break;
		}
		case "i2c": {
			const scl = physical(c.scl);
			const sda = physical(c.sda);
			if (!scl || !sda || scl === sda) return [];
			rows = decodeI2c(scl, sda, 0, scl.length, c.threshold);
			kind = c.field === "address" ? "Address" : "Data";
			detail =
				c.field === "address"
					? `${hex(c.byte >> 1)} ${c.byte & 1 ? "R" : "W"}`
					: target;
			ack = true;
			break;
		}
	}

	// Compare full decoder fields. In particular, a UART framing error with
	// the same byte value is not a match.
	const result: Match[] = [];
	const acknowledged = ack ? `${detail} · ACK` : detail;
	const notAcknowledged = ack ? `${detail} · NACK` : detail;
	for (const row of rows) {
		if (
			row.kind !== kind ||
			(row.detail !== acknowledged && row.detail !== notAcknowledged)
		)
			continue;
		result.push({ start: row.start, end: row.end });
		if (result.length >= limit) break;
	}
	return result;
}
