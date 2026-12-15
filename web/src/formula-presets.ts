import { expressionLimit, inspectExpression } from "./expressions.ts";

export const presetStorageKey = "hantek-math-formulas";
export const presetLimit = 12;
export const presetNameLimit = 48;
const payloadLimit =
	presetLimit * (6 * (presetNameLimit + expressionLimit) + 32);

export interface FormulaPreset {
	name: string;
	expression: string;
}

type PresetResult = { preset: FormulaPreset } | { error: string };

function normalizePreset(name: string, expression: string): PresetResult {
	name = name.trim();
	if (
		!name ||
		name.length > presetNameLimit ||
		/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)
	)
		return {
			error: `Enter a name on one line (up to ${presetNameLimit} characters).`,
		};
	if (expression.length > expressionLimit)
		return { error: `Limit formulas to ${expressionLimit} characters.` };
	expression = expression.trim();
	const { error } = inspectExpression(expression);
	return error ? { error } : { preset: { name, expression } };
}

export function decodeFormulaPresets(raw: string | null) {
	const presets: FormulaPreset[] = [];
	if (!raw || raw.length > payloadLimit) return presets;
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		return presets;
	}
	if (!Array.isArray(data)) return presets;
	for (let i = 0; i < Math.min(presetLimit, data.length); i++) {
		const entry: unknown = data[i];
		let candidate: PresetResult;
		if (typeof entry === "string") {
			const label = entry.replace(/\s+/gu, " ").trim();
			candidate = normalizePreset(
				label.length <= presetNameLimit ? label : `Saved formula ${i + 1}`,
				entry,
			);
		} else if (
			entry &&
			typeof entry === "object" &&
			"name" in entry &&
			typeof entry.name === "string" &&
			"expression" in entry &&
			typeof entry.expression === "string"
		) {
			candidate = normalizePreset(entry.name, entry.expression);
		} else continue;
		if ("error" in candidate) continue;
		const { preset } = candidate;
		const key = preset.name.toLowerCase();
		if (!presets.some(({ name }) => name.toLowerCase() === key))
			presets.push(preset);
	}
	return presets;
}

export function withFormulaPreset(
	current: readonly FormulaPreset[],
	name: string,
	expression: string,
	index = current.length,
): { presets: FormulaPreset[] } | { error: string } {
	if (index === current.length && current.length >= presetLimit)
		return {
			error: `Limit of ${presetLimit} saved formulas. Remove one to save another.`,
		};
	const result = normalizePreset(name, expression);
	if ("error" in result) return result;
	const key = result.preset.name.toLowerCase();
	if (current.some(({ name }, i) => i !== index && name.toLowerCase() === key))
		return { error: "A preset already uses this name." };
	const presets = current.slice();
	presets[index] = result.preset;
	return { presets };
}
