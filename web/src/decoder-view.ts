// Values mirror the editable controls. Preserve blank numeric drafts and missing
// channel names rather than silently substituting another trace on replay.
const channel = /^(CH[1-4]|M[23]?)$/;
const optional = /^(CH[1-4]|M[23]?)?$/;
const decimal = /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/;
const input = { wire: channel, threshold: decimal };
const serial = { ...input, rate: decimal };
const polarity = /^(high|low)$/;
export const decoderFields = {
	uart: { uart: channel, baud: decimal, uartThreshold: decimal },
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
export type DecoderView = {
	mode: keyof typeof decoderFields;
	filter: string;
	settings: Record<string, string>;
	visible?: boolean;
};
export function validDecoder(value: DecoderView) {
	if (
		!value ||
		typeof value.mode !== "string" ||
		!Object.hasOwn(decoderFields, value.mode) ||
		typeof value.filter !== "string" ||
		value.filter.length > 4096 ||
		/[\r\n]/.test(value.filter) ||
		(value.visible !== undefined && typeof value.visible !== "boolean")
	)
		return false;
	const { settings } = value;
	if (!settings || typeof settings !== "object" || Array.isArray(settings))
		return false;
	const fields = Object.entries(decoderFields[value.mode]);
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
