// Display text only. Exports and calculations keep full-precision numbers.
const prefixes = [
	["G", 1e9],
	["M", 1e6],
	["k", 1e3],
	["", 1],
	["m", 1e-3],
	["µ", 1e-6],
	["n", 1e-9],
	["p", 1e-12],
] as const;
// A prefix on any other unit (V², dB, %) would change its meaning. S counts samples.
const scalable = ["V", "A", "W", "J", "s", "Hz", "Ω", "VA", "C", "F", "H", "S"];
const superscript = "⁰¹²³⁴⁵⁶⁷⁸⁹";

export type QuantityOptions = {
	/** Significant figures. */
	digits?: number;
	/** Smallest meaningful step, in the unit of `value`. Caps the decimals. */
	resolution?: number;
};

function split(unit: string) {
	const slash = unit.indexOf("/");
	const numerator = slash < 0 ? unit : unit.slice(0, slash);
	const denominator = slash < 0 ? "" : unit.slice(slash);
	if (scalable.includes(numerator))
		return { base: numerator, factor: 1, denominator };
	for (const [symbol, factor] of prefixes)
		if (
			symbol &&
			numerator.startsWith(symbol) &&
			scalable.includes(numerator.slice(symbol.length))
		)
			return { base: numerator.slice(symbol.length), factor, denominator };
}

const signed = (text: string) =>
	Number(text) === 0 ? text.replace("-", "") : text.replace("-", "−");
const decimalsFor = (value: number, digits: number) =>
	Math.max(0, digits - 1 - Math.floor(Math.log10(Math.abs(value))));

function plain(value: number, digits: number) {
	const magnitude = Math.abs(value);
	if (magnitude && (magnitude < 1e-4 || magnitude >= 1e6)) {
		const [mantissa, exponent] = value.toExponential(digits - 1).split("e");
		const power = Number(exponent);
		return `${signed(String(Number(mantissa)))}×10${power < 0 ? "⁻" : ""}${[...String(Math.abs(power))].map((d) => superscript[Number(d)]).join("")}`;
	}
	return signed(
		value.toFixed(value ? Math.min(decimalsFor(value, digits), 6) : 0),
	);
}

/** Format an exact setting without padding zeros, for example 0.2 V as "200 mV". */
export function nominal(value: number, unit: string): string {
	const text = quantity(value, unit, { digits: 6 });
	const space = text.indexOf(" ");
	if (space < 0 || !text.slice(0, space).includes(".")) return text;
	return text.slice(0, space).replace(/\.?0+$/, "") + text.slice(space);
}

/** Format a reading with an SI prefix, for example −0.01771 V as "−17.71 mV". */
export function quantity(
	value: number,
	unit: string,
	{ digits = 4, resolution }: QuantityOptions = {},
): string {
	if (!Number.isFinite(value)) return "—";
	const parts = split(unit);
	if (!parts) {
		const text = plain(value, digits);
		return unit === "°" ? `${text}°` : unit ? `${text} ${unit}` : text;
	}
	const { base, factor, denominator } = parts;
	const zero = `0 ${base}${denominator}`;
	const amount = value * factor;
	if (!amount) return zero;
	// Seconds above one stay in seconds: "ks" is unfamiliar on a scope.
	const candidates = base === "s" ? prefixes.slice(3) : prefixes;
	let index = candidates.findIndex(([, size]) => Math.abs(amount) >= size);
	if (index < 0) index = candidates.length - 1;
	for (;;) {
		const [symbol, size] = candidates[index];
		const scaled = amount / size;
		let decimals = decimalsFor(scaled, digits);
		if (resolution !== undefined && resolution > 0)
			decimals = Math.min(
				decimals,
				Math.max(0, -Math.floor(Math.log10((resolution * factor) / size))),
			);
		let text = scaled.toFixed(decimals);
		// 0.99996 rounds to 1.0000; keep the requested figures, not one more.
		const rounded = Number(text);
		if (rounded)
			text = scaled.toFixed(Math.min(decimals, decimalsFor(rounded, digits)));
		// Rounding 999.96 to four figures needs the next prefix.
		if (Math.abs(Number(text)) >= 1000 && index > 0 && size < 1e9) {
			index--;
			continue;
		}
		if (Number(text) === 0) return zero;
		return `${signed(text)} ${symbol}${base}${denominator}`;
	}
}
