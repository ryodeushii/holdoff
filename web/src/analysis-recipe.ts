import {
	type DecoderView,
	decoderFields,
	validDecoder,
} from "./decoder-view.ts";
import {
	expressionLimit,
	expressionTokens,
	inspectExpression,
} from "./expressions.ts";
import { maxTraces, validDivisions } from "./math-traces.ts";
import {
	type DisplaySettings,
	validDisplaySettings,
} from "./processing-data.ts";
import { type Frame, type View, validGates } from "./record.ts";
import { maxSamples } from "./settings.ts";

type RecipeView = Pick<
	View,
	| "decoder"
	| "xy"
	| "expression"
	| "extraMath"
	| "mathDivisions"
	| "first"
	| "span"
	| "cursor"
	| "region"
	| "gates"
	| "voltage"
	| "shifts"
	| "math"
> & { processing?: DisplaySettings };

export type AnalysisRecipe = {
	channels: number[];
	us: number;
	samples: number;
	view: RecipeView;
};

function invalid(part: string): never {
	throw new Error(`Invalid analysis recipe: ${part}.`);
}

function fields(
	value: unknown,
	required: readonly string[],
	optional: readonly string[] = [],
): value is Record<string, unknown> {
	return (
		value !== null &&
		typeof value === "object" &&
		Object.getPrototypeOf(value) === Object.prototype &&
		required.every((key) => Object.hasOwn(value, key)) &&
		Reflect.ownKeys(value).every((key) => {
			if (
				typeof key !== "string" ||
				(!required.includes(key) && !optional.includes(key))
			)
				return false;
			const entry = Object.getOwnPropertyDescriptor(value, key);
			return entry?.enumerable === true && Object.hasOwn(entry, "value");
		})
	);
}

function list(value: unknown, min: number, max = min): value is unknown[] {
	if (
		!Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Array.prototype ||
		value.length < min ||
		value.length > max ||
		Reflect.ownKeys(value).length !== value.length + 1
	)
		return false;
	for (let i = 0; i < value.length; i++) {
		const entry = Object.getOwnPropertyDescriptor(value, i);
		if (!entry?.enumerable || !Object.hasOwn(entry, "value")) return false;
	}
	return true;
}

function integer(value: unknown, min: number, max: number): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= min &&
		value <= max
	);
}

function finite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function formula(value: unknown, slot: string) {
	if (typeof value !== "string" || value.length > expressionLimit)
		invalid(`invalid formula for ${slot}`);
	if (!value) return;
	for (const token of expressionTokens(value))
		if (token.kind === "name" && /^REF[1-4]$/i.test(token.value))
			invalid(
				`${slot} uses a reference trace; recipes do not include reference samples`,
			);
	const { error } = inspectExpression(value);
	if (error) invalid(`invalid formula for ${slot} (${error})`);
}

function validDecoderConfig(value: Record<string, unknown>) {
	const { mode, settings } = value;
	return (
		typeof mode === "string" &&
		Object.hasOwn(decoderFields, mode) &&
		fields(
			settings,
			Object.keys(decoderFields[mode as DecoderView["mode"]]).filter(
				(key) => key !== "uartSync",
			),
			mode === "uart" ? ["uartSync"] : [],
		)
	);
}

function validRecipeDecoder(value: unknown) {
	if (
		!fields(
			value,
			["mode", "settings", "filter"],
			["visible", "second", "timeline"],
		) ||
		!validDecoderConfig(value)
	)
		return false;
	const { second, timeline } = value;
	if (
		second !== undefined &&
		(!fields(second, ["mode", "settings"]) || !validDecoderConfig(second))
	)
		return false;
	if (
		timeline !== undefined &&
		(!fields(
			timeline,
			["source", "address", "direction", "response"],
			["can"],
		) ||
			(timeline.can !== undefined &&
				!fields(
					timeline.can,
					[],
					["id", "extended", "index", "byte", "fault", "maxUs"],
				)))
	)
		return false;
	return validDecoder(value as DecoderView);
}

export function validateRecipe(
	value: unknown,
): asserts value is AnalysisRecipe {
	if (!fields(value, ["channels", "us", "samples", "view"]))
		invalid("unexpected or missing fields");
	const { channels, us, samples, view } = value;
	if (
		!list(channels, 1, 4) ||
		!channels.every(
			(channel, index) =>
				integer(channel, 1, 4) &&
				(index === 0 || channel > Number(channels[index - 1])),
		)
	)
		invalid("channels must be in ascending order without duplicates");
	if (!finite(us) || us < 0.001 || us > 100_000)
		invalid("invalid sample interval");
	if (!integer(samples, 2, maxSamples(channels.length)))
		invalid("invalid sample count");
	if (
		!fields(
			view,
			["first", "span", "cursor", "shifts", "math"],
			[
				"decoder",
				"xy",
				"expression",
				"extraMath",
				"mathDivisions",
				"processing",
				"region",
				"gates",
				"voltage",
			],
		)
	)
		invalid("unexpected or missing view fields");
	const {
		first,
		span,
		cursor,
		shifts,
		math,
		expression,
		extraMath,
		mathDivisions,
		region,
		voltage,
		xy,
		gates,
		decoder,
		processing,
	} = view;
	if (
		!integer(first, 0, samples - 2) ||
		!integer(span, 2, samples - first) ||
		!integer(cursor, first, first + span - 1)
	)
		invalid("viewport or time cursor is outside the record");
	if (
		!list(shifts, 5, maxTraces) ||
		(shifts.length !== 5 && shifts.length !== maxTraces) ||
		!shifts.every((shift) => finite(shift) && Math.abs(shift) <= 1)
	)
		invalid("invalid trace shifts");
	if (math === "custom") {
		if (!expression) invalid("missing custom M formula");
		formula(expression, "M");
	} else {
		if (
			math !== "" &&
			(typeof math !== "string" ||
				math.length !== 3 ||
				!/^[0-3][-+*/][0-3]$/.test(math) ||
				math[0] === math[2] ||
				Number(math[0]) >= channels.length ||
				Number(math[2]) >= channels.length)
		)
			invalid("invalid M quick-math selection");
		if (expression !== undefined)
			invalid("a primary formula requires custom M math");
	}
	if (extraMath !== undefined) {
		if (!list(extraMath, 2)) invalid("invalid extra math slots");
		formula(extraMath[0], "M2");
		formula(extraMath[1], "M3");
	}
	if (
		mathDivisions !== undefined &&
		(!list(mathDivisions, 3) || !validDivisions(mathDivisions))
	)
		invalid("invalid math scales");
	const activeMath = (label: unknown) =>
		(label === "M" && math !== "") ||
		(label === "M2" && !!extraMath?.[0]) ||
		(label === "M3" && !!extraMath?.[1]);
	if (
		xy !== undefined &&
		(!list(xy, 2) ||
			!xy.every(
				(label) =>
					activeMath(label) ||
					channels.some((channel) => label === `CH${channel}`),
			))
	)
		invalid("XY axes must name available traces");
	if (
		region !== undefined &&
		(!fields(region, ["start", "end"]) ||
			!integer(region.start, 0, samples - 1) ||
			!integer(region.end, region.start + 1, samples))
	)
		invalid("selected range is outside the record");
	if (
		voltage !== undefined &&
		(!fields(voltage, ["channel", "y1", "y2", "locked"]) ||
			!(channels.includes(voltage.channel) || activeMath(voltage.channel)) ||
			!finite(voltage.y1) ||
			!finite(voltage.y2) ||
			typeof voltage.locked !== "boolean")
	)
		invalid("invalid voltage cursor");
	// Gates and decoder inputs may intentionally name currently unavailable traces.
	if (
		gates !== undefined &&
		(!list(gates, 0, 8) ||
			!gates.every((gate) =>
				fields(gate, ["channel", "start", "end", "metric"]),
			) ||
			!validGates(gates, samples))
	)
		invalid("invalid measurement gates");
	if (decoder !== undefined && !validRecipeDecoder(decoder))
		invalid("invalid decoder settings");
	if (processing !== undefined && !validDisplaySettings(processing))
		invalid("invalid display processing settings");
}

export function captureRecipe(frame: Frame, view: View): AnalysisRecipe {
	const {
		decoder,
		xy,
		expression,
		extraMath,
		mathDivisions,
		processing,
		first,
		span,
		cursor,
		region,
		gates,
		voltage,
		shifts,
		math,
	} = view;
	const recipe = {
		channels: frame.channels,
		us: frame.us,
		samples: frame.values[0]?.length,
		view: {
			decoder,
			xy,
			expression,
			extraMath,
			mathDivisions,
			processing,
			first,
			span,
			cursor,
			region,
			gates,
			voltage,
			shifts,
			math,
		},
	};
	validateRecipe(recipe);
	return structuredClone(recipe);
}

const channelNames = (channels: number[]) =>
	channels.map((id) => `CH${id}`).join(", ");

export function recipeView(recipe: AnalysisRecipe, frame: Frame): View {
	if (
		recipe.channels.length !== frame.channels.length ||
		!recipe.channels.every((value, index) => value === frame.channels[index])
	)
		throw new Error(
			`Recipe requires channels ${channelNames(recipe.channels)}; this frame has ${channelNames(frame.channels)}.`,
		);
	if (recipe.us !== frame.us)
		throw new Error(
			`Recipe requires a sample interval of ${recipe.us} µs; this frame uses ${frame.us} µs.`,
		);
	if (frame.values.length !== frame.channels.length)
		throw new Error("Recipe requires a sample buffer for each channel.");
	for (const [index, values] of frame.values.entries())
		if (values?.length !== recipe.samples)
			throw new Error(
				`Recipe requires a record length of ${recipe.samples} samples; CH${frame.channels[index]} has ${values?.length ?? 0}.`,
			);
	return structuredClone(recipe.view);
}

export function describeRecipe(recipe: AnalysisRecipe): string {
	const { view } = recipe;
	const mathSlots =
		Number(Boolean(view.math)) + (view.extraMath?.filter(Boolean).length ?? 0);
	const gates = view.gates?.length ?? 0;
	const decoders = view.decoder ? (view.decoder.second ? 2 : 1) : 0;
	return `${channelNames(recipe.channels)} · ${recipe.samples} samples · ${recipe.us} µs/sample · ${mathSlots} math · ${gates} ${gates === 1 ? "gate" : "gates"} · ${decoders} ${decoders === 1 ? "decoder" : "decoders"}`;
}
