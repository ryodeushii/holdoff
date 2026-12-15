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
] as const;
export const expressionNames: readonly string[] = [...channels, ...functions];

type Operation = (typeof functions)[number] | "negate";
type Operator = "+" | "-" | "*" | "/";
type Unit = readonly [volts: number, amps: number, seconds: number];
const scalar: Unit = [0, 0, 0];
const volts: Unit = [1, 0, 0];
const amps: Unit = [0, 1, 0];
const seconds: Unit = [0, 0, 1];
const hz: Unit = [0, 0, -1];
const ohms: Unit = [1, -1, 0];
const watts: Unit = [1, 1, 0];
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
};
const prefixes: Record<string, number> = {
	p: 1e-12,
	n: 1e-9,
	u: 1e-6,
	µ: 1e-6,
	μ: 1e-6,
	m: 1e-3,
	k: 1e3,
	M: 1e6,
	G: 1e9,
};

function quantity(name: string) {
	if (Object.hasOwn(units, name)) return { unit: units[name], scale: 1 };
	const prefix = name[0];
	const unit = name.slice(1);
	if (Object.hasOwn(prefixes, prefix) && Object.hasOwn(units, unit)) {
		return { unit: units[unit], scale: prefixes[prefix] };
	}
}

function same(a: Unit, b: Unit) {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function combine(a: Unit, b: Unit, sign: 1 | -1): Unit {
	return [a[0] + sign * b[0], a[1] + sign * b[1], a[2] + sign * b[2]];
}

function unitLabel(unit: Unit) {
	if (same(unit, amps)) return "A";
	if (same(unit, watts)) return "W";
	if (same(unit, ohms)) return "Ω";
	if (same(unit, hz)) return "Hz";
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

export function* expressionTokens(text: string) {
	for (const match of text.matchAll(
		/\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-zΩΩµμ][A-Za-zΩΩµμ0-9]*|./gu,
	)) {
		const [value] = match;
		const kind = /^\s/.test(value)
			? "space"
			: /^[\d.]/.test(value) && value !== "."
				? "number"
				: /^[A-Za-zΩΩµμ]/.test(value)
					? "name"
					: "()+*/,-".includes(value)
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
	if (op === "lowpass" || op === "highpass" || op === "delay") {
		const delay = op === "delay";
		if (
			argument?.kind !== "constant" ||
			!same(argument.unit, delay ? seconds : hz) ||
			!Number.isFinite(argument.value) ||
			(!delay && argument.value <= 0)
		) {
			fail(
				delay
					? "Delay needs a constant time, such as 20ns."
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
	const close = () => {
		if (!take(")"))
			fail(
				`Expected “)” at column ${(tokens[cursor]?.start ?? text.length) + 1}.`,
			);
	};
	function atom(): Node {
		if (take("-")) return operation("negate", atom());
		if (take("+")) return atom();
		if (take("(")) {
			const input = sum();
			close();
			return input;
		}
		const token = tokens[cursor++];
		if (!token) fail("Expected a channel, number or function.");
		const { value, kind, start } = token;
		if (kind === "number") {
			const suffix = quantity(tokens[cursor]?.value ?? "");
			if (suffix) cursor++;
			const valueInSI = Number(value) * (suffix?.scale ?? 1);
			if (!Number.isFinite(valueInSI))
				fail(`Number out of range at column ${start + 1}.`);
			return {
				kind: "constant",
				unit: suffix?.unit ?? scalar,
				value: valueInSI,
			};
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
			close();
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

type Signal = number | { values: Float64Array; writable: boolean };

function sample(signal: Signal, i: number) {
	return typeof signal === "number" ? signal : (signal.values[i] ?? NaN);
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
				if (op === "delay") {
					const shift = parameter / dt;
					if (Math.abs(shift) >= size) return NaN;
					const whole = Math.floor(shift);
					const fraction = shift - whole;
					const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(shift), 1);
					const values = new Float64Array(size);
					for (let i = 0; i < size; i++) {
						const upper = i - whole;
						const a = upper >= 0 && upper < size ? sample(input, upper) : NaN;
						const b =
							upper > 0 && upper <= size ? sample(input, upper - 1) : NaN;
						values[i] = finite(
							fraction <= tolerance
								? a
								: 1 - fraction <= tolerance
									? b
									: (1 - fraction) * a + fraction * b,
						);
					}
					return { values, writable: true };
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
