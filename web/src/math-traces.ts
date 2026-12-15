import { expressionLimit, inspectExpression } from "./expressions.ts";

export const mathLabels = ["M", "M2", "M3"] as const;
export type MathLabel = (typeof mathLabels)[number];
export type MathSlots = [string, string, string];
export type Divisions = [number, number, number];
export const maxTraces = 4 + mathLabels.length;
export const mathColors = ["#bda9ff", "#a6dc78", "#ff9273"];

export function validExtras(value: unknown): value is [string, string] {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		value.every(
			(s) =>
				typeof s === "string" &&
				s.length <= expressionLimit &&
				(!s || !inspectExpression(s).error),
		)
	);
}
export function validDivisions(value: unknown): value is Divisions {
	return (
		Array.isArray(value) &&
		value.length === mathLabels.length &&
		value.every((v) => Number.isFinite(v) && v >= 0 && v <= 1e15)
	);
}

// A live trace expands for new peaks but never shrinks between frames.
export function autoBound(values: Float64Array, prior: number) {
	let peak = 0;
	for (const v of values)
		if (Number.isFinite(v)) peak = Math.max(peak, Math.abs(v));
	if (peak <= prior) return prior;
	const scale = 10 ** Math.floor(Math.log10(peak));
	const bound = Math.ceil(peak / scale + 0.01) * scale;
	return Number.isFinite(bound) ? bound : peak;
}
