import { type Decoded, decodeI2c, decodeSpi, decodeUart } from "./decode.ts";
import type { DecoderView } from "./decoder-view.ts";
import {
	type BitInspection,
	CAN_MIN_SAMPLES_PER_BIT,
	decodeCan,
	decodeLin,
	decodeManchester,
	decodeOneWire,
	decodePwm,
	inspectCan,
	inspectI2c,
	inspectSpi,
	inspectUart,
} from "./protocol.ts";

type ChannelDecode = {
	info: string;
	error?: string;
	rows: Decoded[];
	hint?: string;
	inspect?: (row: Decoded) => BitInspection | undefined;
};

const unavailable = (info: string, error: string): ChannelDecode => ({
	info,
	error,
	rows: [],
});

const numeric = (value: string | undefined) =>
	value?.trim() ? Number(value) : NaN;

const busNames = {
	pwm: "PWM",
	onewire: "1-Wire",
	lin: "LIN",
	can: "Classic CAN",
	manchester: "Manchester",
};

export function decodeChannel(
	{ mode, settings }: Pick<DecoderView, "mode" | "settings">,
	{ data, labels, us }: { data: Float64Array[]; labels: string[]; us: number },
): ChannelDecode {
	if (!Number.isFinite(us) || us <= 0)
		return unavailable(
			"Software decode",
			"The capture has no valid sample interval.",
		);

	const samples = (label: string | undefined) =>
		label ? data[labels.indexOf(label)] : undefined;

	switch (mode) {
		case "uart": {
			const idle = settings.uartSync === "idle";
			const info = idle
				? "UART · 8N1, non-inverted · Skip until 10 high bits"
				: "UART · 8N1, non-inverted";
			const rx = samples(settings.uart);
			const level = numeric(settings.uartThreshold);
			const baud = numeric(settings.baud);
			const period = 1e6 / baud / us;
			if (
				!rx ||
				!Number.isFinite(level) ||
				!Number.isInteger(baud) ||
				baud < 1 ||
				!Number.isFinite(period)
			)
				return unavailable(
					info,
					"Choose a captured RX signal and enter a positive baud rate and a threshold.",
				);
			if (period < 4)
				return unavailable(
					info,
					"UART needs at least four samples per bit. Capture at a higher sample rate or choose a lower baud rate.",
				);
			return {
				info,
				rows: decodeUart(rx, 0, rx.length, level, period, Infinity, idle),
				hint: "Choose a UART byte to inspect its start, data and stop samples.",
				inspect: (row) =>
					row.kind === "UART" ? inspectUart(rx, row, level, period) : undefined,
			};
		}
		case "i2c": {
			const info = "I²C · START, address, data and ACK/NACK";
			const clock = samples(settings.scl);
			const line = samples(settings.sda);
			const level = numeric(settings.i2cThreshold);
			if (!clock || !line || clock === line || !Number.isFinite(level))
				return unavailable(
					info,
					"Choose different captured traces for SCL and SDA and enter a threshold.",
				);
			return {
				info,
				rows: decodeI2c(clock, line, 0, clock.length, level),
				hint: "Choose an I²C address or data byte to inspect all nine SCL edges, including ACK/NACK.",
				inspect: (row) => inspectI2c(clock, line, row, level),
			};
		}
		case "spi": {
			const clock = samples(settings.sclk);
			const mosi = samples(settings.mosi);
			const miso = samples(settings.miso);
			const cs = samples(settings.cs);
			const level = numeric(settings.spiThreshold);
			const info = `SPI · 8-bit${cs ? "" : " · No CS: align at first clock edge after each gap"}`;
			if (
				(settings.mosi && !mosi) ||
				(settings.miso && !miso) ||
				(settings.cs && !cs)
			)
				return unavailable(
					info,
					"Choose captured signals or turn off unneeded SPI lines.",
				);
			const signals = [clock, mosi, miso, cs];
			if (
				!clock ||
				(!mosi && !miso) ||
				signals.some((signal, i) => signal && signals.indexOf(signal) !== i) ||
				!Number.isFinite(level)
			)
				return unavailable(
					info,
					"Choose captured traces for SCLK and at least one data line, then enter a threshold.",
				);
			const spiMode = numeric(settings.spiMode);
			if (!Number.isInteger(spiMode) || spiMode < 0 || spiMode > 3)
				return unavailable(info, "Choose an SPI mode from 0 to 3.");
			const config = {
				mosi,
				miso,
				cs,
				csActiveHigh: settings.spiCs === "high",
				mode: spiMode,
				lsb: settings.spiOrder === "lsb",
			};
			return {
				info,
				rows: decodeSpi(clock, 0, clock.length, level, config),
				hint: cs
					? "Choose an SPI byte to inspect its clock edges and data samples."
					: "Choose an SPI byte to inspect its samples. Assign CS if captured to establish byte alignment.",
				inspect: (row) => inspectSpi(clock, row, level, config),
			};
		}
	}

	const signal = samples(settings.wire);
	const level = numeric(settings.threshold);
	const info = busNames[mode];
	if (!signal || !Number.isFinite(level))
		return unavailable(info, "Choose a captured signal and enter a threshold.");
	const end = signal.length;
	if (mode === "pwm")
		return {
			info: "PWM · complete periods",
			rows: decodePwm(signal, 0, end, level, us, settings.polarity === "high"),
		};
	if (mode === "onewire") {
		if (us > 1)
			return unavailable(info, "Standard speed requires at least 1 MS/s.");
		return {
			info: "1-Wire · standard speed · reset required",
			rows: decodeOneWire(signal, 0, end, level, us),
		};
	}

	const period = 1e6 / numeric(settings.rate) / us;
	const minPeriod = mode === "can" ? CAN_MIN_SAMPLES_PER_BIT : 8;
	if (!Number.isFinite(period) || period < minPeriod)
		return unavailable(
			info,
			"Enter a positive bit rate with at least eight samples per bit.",
		);
	switch (mode) {
		case "lin": {
			const bytes = numeric(settings.bytes);
			if (!Number.isInteger(bytes) || bytes < 1 || bytes > 8)
				return unavailable(
					info,
					"Choose a LIN frame length from one to eight data bytes.",
				);
			return {
				info: "LIN · configured frame length",
				rows: decodeLin(
					signal,
					0,
					end,
					level,
					period,
					bytes,
					settings.checksum === "classic" ? "classic" : "enhanced",
				),
			};
		}
		case "can": {
			const dominantHigh = settings.dominant === "high";
			return {
				info: "Classic CAN · single input · no CAN FD",
				rows: decodeCan(signal, 0, end, level, period, dominantHigh),
				hint: "Choose a CAN frame to inspect its samples.",
				inspect: (row) => inspectCan(signal, row, level, period, dominantHigh),
			};
		}
		case "manchester":
			return {
				info: "Manchester · mid-bit transitions",
				rows: decodeManchester(
					signal,
					0,
					end,
					level,
					period,
					settings.direction === "rise",
					settings.alignment === "mid",
				),
			};
	}
}
