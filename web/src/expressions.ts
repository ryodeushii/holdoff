import type { Frame } from "./record.ts";

export const expressionLimit = 256;
const tokenLimit = 96;

const channels = ["CH1", "CH2", "CH3", "CH4", "REF1", "REF2", "REF3", "REF4"];
const functions = [
	"abs",
	"invert",
	"integrate",
	"diff",
	"lowpass",
	"highpass",
	"delay",
	"rms",
] as const;
export const expressionNames: readonly string[] = [...channels, ...functions];

type Operation = (typeof functions)[number] | "negate";
type Operator = "+" | "-" | "*" | "/";
type Unit = readonly [volts: number, amps: number, seconds: number];
interface Quantity {
	unit: Unit;
	exponent: number;
}
const scalar: Unit = [0, 0, 0];
const volts: Unit = [1, 0, 0];
const amps: Unit = [0, 1, 0];
const seconds: Unit = [0, 0, 1];
const hz: Unit = [0, 0, -1];
const ohms: Unit = [1, -1, 0];
const watts: Unit = [1, 1, 0];
const joules: Unit = [1, 1, 1];
const farads: Unit = [-1, 1, 1];
const henries: Unit = [1, -1, 1];
const units: Record<string, Unit> = {
	V: volts,
	A: amps,
	s: seconds,
	Hz: hz,
	Ω: ohms,
	Ω: ohms,
	ohm: ohms,
	Ohm: ohms,
	W: watts,
	J: joules,
	F: farads,
	H: henries,
};
const prefixes: Record<string, number> = {
	a: -18,
	f: -15,
	p: -12,
	n: -9,
	u: -6,
	µ: -6,
	μ: -6,
	m: -3,
	k: 3,
	M: 6,
	G: 9,
	T: 12,
};

function quantity(name: string): Quantity | undefined {
	const bare = Object.hasOwn(units, name);
	const symbol = bare ? name : name.slice(1);
	if (!Object.hasOwn(units, symbol)) return undefined;
	if (bare) return { unit: units[symbol], exponent: 0 };
	if (Object.hasOwn(prefixes, name[0]))
		return { unit: units[symbol], exponent: prefixes[name[0]] };
}

function same(a: Unit, b: Unit) {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function combine(a: Unit, b: Unit, power: number): Unit {
	return [a[0] + power * b[0], a[1] + power * b[1], a[2] + power * b[2]];
}

function unitLabel(unit: Unit) {
	if (same(unit, amps)) return "A";
	if (same(unit, watts)) return "W";
	if (same(unit, joules)) return "J";
	if (same(unit, ohms)) return "Ω";
	if (same(unit, hz)) return "Hz";
	if (same(unit, farads)) return "F";
	if (same(unit, henries)) return "H";
	const positive: string[] = [];
	const negative: string[] = [];
	for (const [i, symbol] of ["V", "A", "s"].entries()) {
		const power = Math.abs(unit[i]);
		if (power === 0) continue;
		const suffix =
			power === 1 ? "" : power === 2 ? "²" : power === 3 ? "³" : `^${power}`;
		(unit[i] > 0 ? positive : negative).push(symbol + suffix);
	}
	const numerator = positive.join("·");
	if (negative.length === 0) return numerator;
	return `${numerator || "1"}/${negative.length === 1 ? negative[0] : `(${negative.join("·")})`}`;
}

const prefixSymbols = Object.keys(prefixes).join("");
const embeddedPrefix = new RegExp(`^(\\d*)([R${prefixSymbols}])(\\d+)$`);
const tokenPattern = new RegExp(
	`\\s+|\\d*R\\d+|\\d+[${prefixSymbols}]\\d+|` +
		`(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?|[A-Za-zΩΩµμ][A-Za-zΩΩµμ0-9]*|.`,
	"gu",
);

export function* expressionTokens(text: string) {
	for (const match of text.matchAll(tokenPattern)) {
		const [value] = match;
		const kind = /^\s/.test(value)
			? "space"
			: (/^[\d.]/.test(value) && value !== ".") || /^R\d/.test(value)
				? "number"
				: /^[A-Za-zΩΩµμ]/.test(value)
					? "name"
					: "()[]^²³+*·/,-".includes(value)
						? "operator"
						: "invalid";
		yield { value, kind, start: match.index };
	}
}

export function tokenTone(value: string) {
	if (channels.includes(value.toUpperCase())) return "channel";
	if (functions.some((name) => name === value.toLowerCase())) return "function";
	return quantity(value) ? "number" : "invalid";
}

type Node = { unit: Unit } & (
	| { kind: "constant"; value: number }
	| { kind: "channel"; name: string; channel: number; reference: boolean }
	| { kind: "binary"; op: Operator; left: Node; right: Node }
	| { kind: "operation"; op: Operation; input: Node; parameter: number }
);

class ExpressionError extends Error {}

function fail(message: string): never {
	throw new ExpressionError(message);
}

function finite(value: number) {
	return Number.isFinite(value) ? value : NaN;
}

function arithmetic(op: Operator, a: number, b: number) {
	if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
	switch (op) {
		case "+":
			return finite(a + b);
		case "-":
			return finite(a - b);
		case "*":
			return finite(a * b);
		case "/":
			return b === 0 ? NaN : finite(a / b);
	}
}

function binary(op: Operator, left: Node, right: Node): Node {
	if ((op === "+" || op === "-") && !same(left.unit, right.unit)) {
		fail(
			`Cannot ${op === "+" ? "add" : "subtract"} ${unitLabel(left.unit) || "a unitless value"} and ${unitLabel(right.unit) || "a unitless value"}.`,
		);
	}
	const unit =
		op === "*" || op === "/"
			? combine(left.unit, right.unit, op === "*" ? 1 : -1)
			: left.unit;
	if (left.kind === "constant" && right.kind === "constant") {
		return {
			kind: "constant",
			unit,
			value: arithmetic(op, left.value, right.value),
		};
	}
	return { kind: "binary", unit, op, left, right };
}

function operation(op: Operation, input: Node, argument?: Node): Node {
	let unit = input.unit;
	let parameter = 0;
	if (op === "diff" || op === "integrate")
		unit = combine(unit, seconds, op === "diff" ? -1 : 1);
	if (op === "lowpass" || op === "highpass" || op === "delay" || op === "rms") {
		const time = op === "delay" || op === "rms";
		if (
			argument?.kind !== "constant" ||
			!same(argument.unit, time ? seconds : hz) ||
			!Number.isFinite(argument.value) ||
			(op !== "delay" && argument.value <= 0)
		) {
			fail(
				op === "delay"
					? "Delay needs a constant time, such as 20ns."
					: op === "rms"
						? "RMS window needs a positive constant time, such as 100us."
						: "Filter cutoff needs a positive constant frequency, such as 10kHz.",
			);
		}
		parameter = argument.value;
	} else if (argument) {
		fail(`${op} takes one argument.`);
	}
	if (
		(op === "negate" || op === "invert" || op === "abs") &&
		input.kind === "constant"
	) {
		return {
			kind: "constant",
			unit,
			value: op === "abs" ? Math.abs(input.value) : -input.value,
		};
	}
	return { kind: "operation", op, input, parameter, unit };
}

function parse(text: string) {
	const tokens = Array.from(expressionTokens(text)).filter(
		({ kind }) => kind !== "space",
	);
	if (tokens.length > tokenLimit) fail("Formula is too complex.");
	let cursor = 0;
	const take = (value: string) => {
		if (tokens[cursor]?.value !== value) return false;
		cursor++;
		return true;
	};
	const expect = (value: string) => {
		if (!take(value))
			fail(
				`Expected “${value}” at column ${(tokens[cursor]?.start ?? text.length) + 1}.`,
			);
	};
	function unitFactor(): Quantity {
		if (take("(")) {
			const group = unitProduct();
			expect(")");
			return group;
		}
		if (take("1")) return { unit: scalar, exponent: 0 };
		const token = tokens[cursor++];
		const suffix = quantity(token?.value ?? "");
		if (!suffix)
			fail(`Expected a unit at column ${(token?.start ?? text.length) + 1}.`);
		return suffix;
	}
	function unitProduct() {
		let unit = scalar;
		let exponent = 0;
		let sign = 1;
		for (;;) {
			const factor = unitFactor();
			let power = 1;
			if (take("^")) {
				const negative = take("-");
				if (!negative) take("+");
				const value = tokens[cursor++]?.value ?? "";
				if (!/^\d{1,2}$/.test(value) || Number(value) > 12)
					fail("Unit powers must be integers between -12 and 12.");
				power = negative ? -Number(value) : Number(value);
			} else if (take("²")) power = 2;
			else if (take("³")) power = 3;
			unit = combine(unit, factor.unit, sign * power);
			exponent += sign * power * factor.exponent;
			if (
				unit.some((dimension) => Math.abs(dimension) > tokenLimit) ||
				Math.abs(exponent) > 18 * tokenLimit
			)
				fail("Compound unit is too complex.");
			if (take("*") || take("·")) sign = 1;
			else if (take("/")) sign = -1;
			else break;
		}
		return { unit, exponent };
	}
	function atom(): Node {
		if (take("-")) return operation("negate", atom());
		if (take("+")) return atom();
		if (take("(")) {
			const input = sum();
			expect(")");
			return input;
		}
		const token = tokens[cursor++];
		if (!token) fail("Expected a channel, number or function.");
		const { value, kind, start } = token;
		if (kind === "number") {
			const embedded = value.match(embeddedPrefix);
			let suffix: Quantity | undefined;
			if (take("[")) {
				suffix = unitProduct();
				expect("]");
			} else {
				suffix = quantity(tokens[cursor]?.value ?? "");
				if (suffix) {
					cursor++;
					if (embedded && suffix.exponent)
						fail("Use only one prefix in an engineering literal.");
				}
			}
			let unit = suffix?.unit ?? scalar;
			let exponent = suffix?.exponent ?? 0;
			let [digits, power = "0"] = value.split(/[eE]/);
			if (embedded) {
				const [, whole, prefix, fraction] = embedded;
				digits = `${whole}.${fraction}`;
				if (prefix === "R") {
					if (suffix) fail("R notation already specifies ohms.");
					unit = ohms;
				} else {
					exponent += prefixes[prefix];
				}
			}
			// Shift the decimal exponent before converting, so the literal rounds only once.
			const nonzero = /[1-9]/.test(digits);
			const valueInSI = nonzero
				? Number(`${digits}e${Number(power) + exponent}`)
				: 0;
			if (!Number.isFinite(valueInSI) || (nonzero && valueInSI === 0))
				fail(`Number out of range at column ${start + 1}.`);
			return { kind: "constant", unit, value: valueInSI };
		}
		const name = value.toUpperCase();
		if (channels.includes(name)) {
			return {
				kind: "channel",
				name,
				channel: Number(name.at(-1)),
				reference: name.startsWith("REF"),
				unit: volts,
			};
		}
		const op = functions.find((candidate) => candidate === value.toLowerCase());
		if (op) {
			if (!take("(")) fail(`Expected “(” after ${op}.`);
			const input = sum();
			const argument = take(",") ? sum() : undefined;
			expect(")");
			return operation(op, input, argument);
		}
		return fail(`Unexpected “${value}” at column ${start + 1}.`);
	}
	function product() {
		let left = atom();
		for (
			let op = tokens[cursor]?.value;
			op === "*" || op === "/";
			op = tokens[cursor]?.value
		) {
			cursor++;
			left = binary(op, left, atom());
		}
		return left;
	}
	function sum() {
		let left = product();
		for (
			let op = tokens[cursor]?.value;
			op === "+" || op === "-";
			op = tokens[cursor]?.value
		) {
			cursor++;
			left = binary(op, left, product());
		}
		return left;
	}
	const node = sum();
	const extra = tokens[cursor];
	if (extra) fail(`Unexpected “${extra.value}” at column ${extra.start + 1}.`);
	return node;
}

type Plan = { node: Node; unit: string } | { error: string };
const plans = new Map<string, Plan>();

function plan(text: string): Plan {
	if (text.length > expressionLimit)
		return { error: `Limit formulas to ${expressionLimit} characters.` };
	const cached = plans.get(text);
	if (cached) return cached;
	let result: Plan;
	try {
		const node = parse(text);
		result = { node, unit: unitLabel(node.unit) };
	} catch (error) {
		if (!(error instanceof ExpressionError)) throw error;
		result = { error: error.message };
	}
	if (plans.size >= 4) {
		const oldest = plans.keys().next();
		if (!oldest.done) plans.delete(oldest.value);
	}
	plans.set(text, result);
	return result;
}

export function inspectExpression(text: string) {
	const parsed = plan(text);
	return "error" in parsed ? { error: parsed.error } : { unit: parsed.unit };
}

type Signal = number | { values: Float64Array; writable: boolean };

function sample(signal: Signal, i: number) {
	return typeof signal === "number" ? signal : (signal.values[i] ?? NaN);
}

function sampleOffset(time: number, dt: number) {
	const offset = time / dt;
	const nearest = Math.round(offset);
	const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(offset), 1);
	return Math.abs(offset - nearest) <= tolerance ? nearest : offset;
}

function delay(input: Signal, size: number, shift: number): Signal {
	if (shift === 0) return input;
	if (Math.abs(shift) >= size) return NaN;
	const offset = Math.ceil(shift);
	const fraction = offset - shift;
	const first = Math.max(0, offset);
	const end = Math.min(size, size + offset - (fraction === 0 ? 0 : 1));
	const values =
		typeof input !== "number" && input.writable
			? input.values
			: new Float64Array(size);
	// Read source samples before overwriting them when the input is a draft buffer.
	const start = shift > 0 ? end - 1 : first;
	const stop = shift > 0 ? first - 1 : end;
	const step = shift > 0 ? -1 : 1;
	if (fraction === 0) {
		for (let i = start; i !== stop; i += step)
			values[i] = finite(sample(input, i - offset));
	} else {
		for (let i = start; i !== stop; i += step) {
			const a = sample(input, i - offset);
			const b = sample(input, i - offset + 1);
			values[i] = finite(a === b ? a : (1 - fraction) * a + fraction * b);
		}
	}
	values.fill(NaN, 0, first);
	values.fill(NaN, end);
	return { values, writable: true };
}

// Keep squares relative to the largest magnitude so finite samples can be
// squared and averaged even at the ends of the Float64 range.
class ScaledSquares {
	scale = 0;
	sum = 0;

	reset() {
		this.scale = 0;
		this.sum = 0;
	}

	add(sample: number) {
		const magnitude = Math.abs(sample);
		if (magnitude > this.scale) {
			const ratio = this.scale / magnitude;
			this.sum = 1 + this.sum * ratio * ratio;
			this.scale = magnitude;
		} else if (magnitude !== 0) {
			const ratio = magnitude / this.scale;
			this.sum += ratio * ratio;
		}
	}

	rms(width: number, otherScale = 0, otherSum = 0) {
		const scale = Math.max(this.scale, otherScale);
		if (scale === 0) return 0;
		const meanSquare =
			(this.sum * (this.scale / scale) ** 2 +
				otherSum * (otherScale / scale) ** 2) /
			width;
		return scale * Math.sqrt(Math.min(1, meanSquare));
	}
}

function slidingRms(input: Signal, size: number, width: number): Signal {
	if (typeof input === "number") {
		if (!Number.isFinite(input)) return NaN;
		if (width === 1) return Math.abs(input);
		const values = new Float64Array(size);
		values.fill(NaN, 0, width - 1);
		values.fill(Math.abs(input), width - 1);
		return { values, writable: true };
	}
	if (width === 1) {
		const values = input.writable ? input.values : new Float64Array(size);
		for (let i = 0; i < size; i++)
			values[i] = finite(Math.abs(sample(input, i)));
		return { values, writable: true };
	}
	const values = new Float64Array(size).fill(NaN);

	const source = input.values;
	const end = Math.min(source.length, size);
	const squares = new ScaledSquares();
	let prefixScales: Float64Array | undefined;
	for (let start = 0; start < end; ) {
		if (!Number.isFinite(source[start])) {
			start++;
			continue;
		}
		let stop = start + 1;
		while (stop < end && Number.isFinite(source[stop])) stop++;
		if (stop - start >= width) {
			// A full window is either one block or the suffix and prefix of two
			// adjacent blocks. Adding each part avoids subtracting stale peaks.
			for (let block = start; block < stop; block += width) {
				const blockEnd = Math.min(stop, block + width);
				const overlap =
					block === start ? 0 : Math.min(width - 1, blockEnd - block);
				if (overlap && !prefixScales)
					prefixScales = new Float64Array(Math.min(width - 1, end - width));
				squares.reset();
				for (let i = block; i < blockEnd; i++) {
					squares.add(source[i]);
					const j = i - block;
					if (prefixScales && j < overlap) {
						prefixScales[j] = squares.scale;
						values[i] = squares.sum;
					} else if (j === width - 1) {
						values[i] = squares.rms(width);
					}
				}
				if (prefixScales && overlap) {
					squares.reset();
					for (let j = width - 2; j >= 0; j--) {
						squares.add(source[block - width + 1 + j]);
						if (j < overlap)
							values[block + j] = squares.rms(
								width,
								prefixScales[j],
								values[block + j],
							);
					}
				}
			}
		}
		start = stop;
	}
	return { values, writable: true };
}

interface Result {
	values: Float64Array;
	unit: string;
}

export function previewExpression(
	text: string,
	frame: Frame,
	reference?: Float64Array[],
): Result & { error?: string; missing?: string } {
	const size = frame.values[0]?.length ?? 0;
	const dt = frame.us * 1e-6;
	const parsed = plan(text);
	const gap = (error: string) => ({
		values: new Float64Array(size).fill(NaN),
		unit: "",
		error,
	});
	if ("error" in parsed) return gap(parsed.error);
	let missing: string | undefined;
	function output(signal: Signal) {
		return typeof signal !== "number" && signal.writable
			? signal.values
			: new Float64Array(size);
	}
	function evaluateNode(node: Node): Signal {
		switch (node.kind) {
			case "constant":
				return node.value;
			case "channel": {
				const values = (node.reference ? reference : frame.values)?.[
					frame.channels.indexOf(node.channel)
				];
				if (!values) {
					missing ??= node.name;
					return NaN;
				}
				return { values, writable: false };
			}
			case "binary": {
				const left = evaluateNode(node.left);
				const right = evaluateNode(node.right);
				if (typeof left === "number" && typeof right === "number")
					return arithmetic(node.op, left, right);
				const values =
					typeof left !== "number" && left.writable
						? left.values
						: output(right);
				for (let i = 0; i < size; i++)
					values[i] = arithmetic(node.op, sample(left, i), sample(right, i));
				return { values, writable: true };
			}
			case "operation": {
				const input = evaluateNode(node.input);
				const { op, parameter } = node;
				if (op === "abs" || op === "invert" || op === "negate") {
					const values = output(input);
					for (let i = 0; i < size; i++) {
						const x = sample(input, i);
						values[i] = finite(op === "abs" ? Math.abs(x) : -x);
					}
					return { values, writable: true };
				}
				if (!Number.isFinite(dt) || dt <= 0)
					fail("The record has no valid sample interval.");
				if (op === "delay")
					return delay(input, size, sampleOffset(parameter, dt));
				if (op === "rms") {
					const width = Math.max(1, Math.ceil(sampleOffset(parameter, dt)));
					if (width > size) fail("RMS window is longer than this record.");
					return slidingRms(input, size, width);
				}
				const filter = op === "lowpass" || op === "highpass";
				if (filter && parameter * dt >= 0.5)
					fail("Filter cutoff must be below half the sample rate.");
				const alpha = filter ? -Math.expm1(-2 * Math.PI * parameter * dt) : 0;
				const values = output(input);
				let previous = NaN;
				let state = 0;
				for (let i = 0; i < size; i++) {
					const x = sample(input, i);
					if (!Number.isFinite(x)) {
						values[i] = NaN;
					} else if (!Number.isFinite(previous)) {
						state = filter ? x : 0;
						values[i] = op === "diff" ? NaN : op === "lowpass" ? x : 0;
					} else {
						if (op === "integrate") state += (0.5 * x + 0.5 * previous) * dt;
						if (filter) {
							const change = x - state;
							state = Number.isFinite(change)
								? state + alpha * change
								: (1 - alpha) * state + alpha * x;
						}
						values[i] = finite(
							op === "diff"
								? (x - previous) / dt
								: op === "highpass"
									? x - state
									: state,
						);
					}
					previous = x;
				}
				return { values, writable: true };
			}
		}
	}
	try {
		const result = evaluateNode(parsed.node);
		const values = output(result);
		if (typeof result === "number") values.fill(result);
		else if (!result.writable) {
			for (let i = 0; i < size; i++) values[i] = finite(sample(result, i));
		}
		return { values, unit: parsed.unit, missing };
	} catch (error) {
		if (!(error instanceof ExpressionError)) throw error;
		return gap(error.message);
	}
}

export function evaluate(
	text: string,
	frame: Frame,
	reference?: Float64Array[],
): Result {
	const { values, unit } = previewExpression(text, frame, reference);
	return { values, unit };
}
