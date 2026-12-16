import { type TimelineFilter, validFilter } from "./decode-timeline.ts";

// Values mirror the editable controls. Preserve blank numeric drafts and missing
// channel names rather than silently substituting another trace on replay.
const channel = /^(CH[1-4]|M[23]?)$/;
const optional = /^(CH[1-4]|M[23]?)?$/;
const decimal = /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/;
const input = { wire: channel, threshold: decimal };
const serial = { ...input, rate: decimal };
const polarity = /^(high|low)$/;
export const decoderFields = {
	uart: {
		uart: channel,
		baud: decimal,
		uartThreshold: decimal,
		uartSync: /^(edge|idle)$/,
	},
	i2c: { scl: channel, sda: channel, i2cThreshold: decimal },
	spi: {
		sclk: channel,
		mosi: optional,
		miso: optional,
		cs: optional,
		spiMode: /^[0-3]$/,
		spiOrder: /^(msb|lsb)$/,
		spiCs: polarity,
		spiThreshold: decimal,
	},
	can: { ...serial, dominant: polarity },
	lin: { ...serial, bytes: /^[1-8]$/, checksum: /^(enhanced|classic)$/ },
	pwm: { ...input, polarity },
	manchester: {
		...serial,
		direction: /^(rise|fall)$/,
		alignment: /^(mid|auto)$/,
	},
	onewire: input,
};
export type DecoderConfig = {
	mode: keyof typeof decoderFields;
	settings: Record<string, string>;
};
export type DecoderView = DecoderConfig & {
	filter: string;
	visible?: boolean;
	second?: DecoderConfig;
	timeline?: TimelineFilter;
};
export function validDecoder(value: DecoderView) {
	return (
		validConfig(value) &&
		typeof value.filter === "string" &&
		value.filter.length <= 4096 &&
		!/[\r\n]/.test(value.filter) &&
		(value.visible === undefined || typeof value.visible === "boolean") &&
		(value.second === undefined ||
			(validConfig(value.second) && Object.keys(value.second).length === 2)) &&
		(value.timeline === undefined ||
			(validFilter(value.timeline) &&
				(!value.timeline.can ||
					value.mode === "can" ||
					value.second?.mode === "can") &&
				(value.timeline.source !== "B" || !!value.second) &&
				(value.mode === "i2c" ||
					value.second?.mode === "i2c" ||
					(!value.timeline.address &&
						value.timeline.direction === "all" &&
						value.timeline.response === "all"))))
	);
}
function validConfig(value: DecoderConfig) {
	if (
		!value ||
		typeof value.mode !== "string" ||
		!Object.hasOwn(decoderFields, value.mode)
	)
		return false;
	const { settings } = value;
	if (!settings || typeof settings !== "object" || Array.isArray(settings))
		return false;
	const fields = Object.entries(decoderFields[value.mode]).filter(
		([key]) => key !== "uartSync" || Object.hasOwn(settings, key),
	);
	return (
		fields.length === Object.keys(settings).length &&
		fields.every(([key, pattern]) => {
			const s = settings[key];
			if (typeof s !== "string" || s.length > 128) return false;
			if (pattern === decimal)
				return s === "" || (pattern.test(s) && Number.isFinite(Number(s)));
			return pattern.test(s);
		})
	);
}
