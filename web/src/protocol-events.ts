import {
	type Decoded,
	decodeI2c,
	decodeSpi,
	decodeUart,
	type I2cFault,
} from "./decode.ts";
import type { Match } from "./events.ts";
import type { Frame } from "./record.ts";

type Channel = 1 | 2 | 3 | 4;
type ByteMatch = { byte: number; fault?: never };

export type ProtocolCondition = { kind: "protocol"; threshold: number } & (
	| ({ protocol: "uart"; rx: Channel; baud: number } & (
			| ByteMatch
			| { fault: "break" }
	  ))
	| ({
			protocol: "spi";
			sclk: Channel;
			line: Channel;
			role: "MOSI" | "MISO";
			cs?: Channel;
			csActiveHigh: boolean;
			mode: number;
			lsb: boolean;
	  } & ByteMatch)
	| ({ protocol: "i2c"; scl: Channel; sda: Channel } & (
			| (ByteMatch & { field: "data" | "address" })
			| { fault: I2cFault }
	  ))
);

export const physicalChannels = [1, 2, 3, 4] as const;
const hex = (byte: number) =>
	`0x${byte.toString(16).toUpperCase().padStart(2, "0")}`;
const bitSamples = (baud: number, us: number) => 1e6 / baud / us;

export function validateProtocolCondition(
	c: ProtocolCondition,
	channel: (id: number) => void,
) {
	if (!c.fault && (!Number.isInteger(c.byte) || c.byte < 0 || c.byte > 255))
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
	if (
		c.protocol === "i2c" &&
		!c.fault &&
		c.field === "address" &&
		(c.byte & 0xf8) === 0xf0
	)
		throw new Error(
			"That byte is a 10-bit address header. Select a 7-bit address byte.",
		);
}

export function describeProtocol(c: ProtocolCondition) {
	const threshold = ` at ${c.threshold} V`;
	switch (c.protocol) {
		case "uart":
			return `UART ${c.fault ? "break" : hex(c.byte)} · CH${c.rx} RX${threshold} · ${c.baud} baud, 8N1`;
		case "spi":
			return `SPI ${c.role} ${hex(c.byte)} · CH${c.line} data, CH${c.sclk} clock${threshold} · Mode ${c.mode}, ${c.lsb ? "LSB" : "MSB"} first${c.cs === undefined ? " · No CS" : ` · CH${c.cs} CS active ${c.csActiveHigh ? "high" : "low"}`}`;
		case "i2c": {
			const target = c.fault
				? c.fault === "address-nack"
					? "address NACK"
					: "data NACK"
				: `${c.field} ${hex(c.byte)}`;
			return `I²C ${target} · CH${c.scl} SCL, CH${c.sda} SDA${threshold}`;
		}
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
	let rows: Decoded[];
	let byteKind: string | undefined;
	let byteDetail = "";
	// The decoders reset at gaps. Decode one bounded capture at a time without
	// a row cap: preceding nonmatches can outnumber the requested matches.
	switch (c.protocol) {
		case "uart": {
			const rx = physical(c.rx);
			if (!rx || uartUndersampled(c, us)) return [];
			rows = decodeUart(rx, 0, rx.length, c.threshold, bitSamples(c.baud, us));
			if (!c.fault) {
				byteKind = "UART";
				byteDetail = hex(c.byte);
			}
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
			byteKind = "SPI";
			byteDetail = `${c.role} ${hex(c.byte)}`;
			break;
		}
		case "i2c": {
			const scl = physical(c.scl);
			const sda = physical(c.sda);
			if (!scl || !sda || scl === sda) return [];
			rows = decodeI2c(scl, sda, 0, scl.length, c.threshold);
			if (!c.fault) {
				byteKind = c.field === "address" ? "Address" : "Data";
				const value =
					c.field === "address"
						? `${hex(c.byte >> 1)} ${c.byte & 1 ? "R" : "W"}`
						: hex(c.byte);
				byteDetail = `${value} · `;
			}
			break;
		}
	}

	const result: Match[] = [];
	for (const { start, end, kind, detail, fault } of rows) {
		if (c.fault) {
			if (fault !== c.fault) continue;
			result.push({
				start,
				end,
				detail: fault === "break" ? `${kind} · ${detail}` : detail,
			});
		} else {
			// I²C byte searches ignore acknowledgement. UART rejects framing errors.
			if (
				kind !== byteKind ||
				!(c.protocol === "i2c"
					? detail.startsWith(byteDetail)
					: detail === byteDetail)
			)
				continue;
			result.push({ start, end });
		}
		if (result.length >= limit) break;
	}
	return result;
}
