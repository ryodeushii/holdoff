import { points } from "./arb.ts";

const nyquist = points / 2;
const tau = 2 * Math.PI;
const decimal = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.source;
const signedDecimal = new RegExp(`^[+-]?${decimal}$`);

function sample(at: (x: number) => number): Float64Array {
	const wave = new Float64Array(points);
	for (let i = 0; i < points; i++) wave[i] = at(i / points);
	return wave;
}

function finite(value: number, message: string): number {
	if (!Number.isFinite(value)) throw new Error(message);
	return value;
}

function checkCycles(cycles: number, label: string) {
	if (!Number.isInteger(cycles) || cycles < 1 || cycles >= nyquist) {
		throw new Error(
			`${label} cycles must be a whole number from 1 to ${nyquist - 1}.`,
		);
	}
}

type Expression = (x: number) => number;
type Operator = {
	precedence: number;
	apply: (left: number, right: number) => number;
};

const operators: Record<string, Operator> = {
	"+": { precedence: 1, apply: (a, b) => a + b },
	"-": { precedence: 1, apply: (a, b) => a - b },
	"*": { precedence: 2, apply: (a, b) => a * b },
	"/": { precedence: 2, apply: (a, b) => a / b },
	"^": { precedence: 3, apply: (a, b) => a ** b },
};

const functions: Record<string, (value: number) => number> = {
	sin: Math.sin,
	cos: Math.cos,
	abs: Math.abs,
	sqrt: Math.sqrt,
	exp: Math.exp,
};
const nonfiniteFormula = "Formula values must be finite at every sample.";

export function formula(text: string): Float64Array {
	if (text.length > 1024)
		throw new Error("Formula is too long (maximum 1024 characters).");
	const lexer = new RegExp(`\\s+|${decimal}|[a-zA-Z]+|[()+*/^-]`, "y");
	let count = 0;

	function next(): string {
		while (lexer.lastIndex < text.length) {
			const match = lexer.exec(text);
			if (!match) throw new Error("Invalid character in formula.");
			const token = match[0].trim();
			if (!token) continue;
			if (++count > 256)
				throw new Error("Formula is too complex (maximum 256 tokens).");
			return token;
		}
		return "";
	}

	let token = next();
	function take(): string {
		const current = token;
		token = next();
		return current;
	}
	function expect(expected: string) {
		if (take() !== expected)
			throw new Error(`Expected '${expected}' in formula.`);
	}
	function prefix(): Expression {
		const current = take();
		if (current === "+" || current === "-") {
			// Powers bind more tightly than a leading sign.
			const operand = expression(3);
			return current === "-" ? (x) => -operand(x) : operand;
		}
		if (current === "(") {
			const inner = expression(1);
			expect(")");
			return inner;
		}
		if (current === "x") return (x) => x;
		if (current === "pi") return () => Math.PI;
		if (Object.hasOwn(functions, current)) {
			const fn = functions[current];
			expect("(");
			const argument = expression(1);
			expect(")");
			return (x) => finite(fn(argument(x)), nonfiniteFormula);
		}
		if (current && signedDecimal.test(current)) {
			const value = finite(Number(current), nonfiniteFormula);
			return () => value;
		}
		throw new Error("Expected a number, x, pi, function or '(' in formula.");
	}
	function expression(minimum: number): Expression {
		let left = prefix();
		while (Object.hasOwn(operators, token)) {
			const op = operators[token];
			if (op.precedence < minimum) break;
			const rightAssociative = take() === "^";
			const right = expression(op.precedence + (rightAssociative ? 0 : 1));
			const previous = left;
			const apply = op.apply;
			left = (x) => finite(apply(previous(x), right(x)), nonfiniteFormula);
		}
		return left;
	}

	const evaluate = expression(1);
	if (token) throw new Error(`Unexpected '${token}' in formula.`);
	return sample(evaluate);
}

export function noise(seed: number): Float64Array {
	if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
		throw new Error("Noise seed must be a whole number from 0 to 4294967295.");
	}
	let state = seed;
	const wave = new Float64Array(points);
	// Mulberry32 runs on unsigned 32-bit words, including seed zero.
	for (let i = 0; i < points; i++) {
		state = (state + 0x6d2b79f5) >>> 0;
		let bits = Math.imul(state ^ (state >>> 15), state | 1);
		bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
		wave[i] = ((bits ^ (bits >>> 14)) >>> 0) / 0x8000_0000 - 1;
	}
	return wave;
}

export function multitone(text: string): Float64Array {
	if (text.length > 8192)
		throw new Error("Multitone input is too long (maximum 8192 characters).");
	const wave = new Float64Array(points);
	let count = 0;
	for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
		const line = raw.trim();
		if (!line) continue;
		if (++count > 64) throw new Error("Multitone supports at most 64 tones.");
		const fields = line.split(",");
		const label = `Tone on line ${index + 1}`;
		if (
			fields.length !== 3 ||
			!fields.every((field) => signedDecimal.test(field.trim()))
		) {
			throw new Error(`${label}: enter cycles,amplitude,phaseDeg.`);
		}
		const cycles = Number(fields[0]);
		const amplitude = Number(fields[1]);
		const phase = Number(fields[2]);
		checkCycles(cycles, label);
		finite(amplitude, `${label}: amplitude must be finite.`);
		finite(phase, `${label}: phase must be finite.`);
		const phaseRadians = ((phase % 360) / 360) * tau;
		const step = (tau * cycles) / points;
		for (let i = 0; i < points; i++) {
			wave[i] += amplitude * Math.sin(step * i + phaseRadians);
		}
	}
	if (!count)
		throw new Error("Enter at least one tone as cycles,amplitude,phaseDeg.");
	if (!wave.every(Number.isFinite))
		throw new Error("Multitone sum must be finite at every sample.");
	return wave;
}

export function modulation(
	mode: "AM" | "FM",
	carrier: number,
	cycles: number,
	amount: number,
): Float64Array {
	checkCycles(carrier, "Carrier");
	checkCycles(cycles, "Modulation");
	const carrierRate = tau * carrier;
	const modRate = tau * cycles;
	if (mode === "AM") {
		if (!Number.isFinite(amount) || amount < 0 || amount > 100) {
			throw new Error("AM depth must be from 0 to 100 percent.");
		}
		if (amount === 0) return sample((x) => Math.sin(carrierRate * x));
		if (carrier + cycles >= nyquist)
			throw new Error("AM upper sideband reaches table Nyquist.");
		const depth = amount / 100;
		return sample(
			(x) => (1 + depth * Math.sin(modRate * x)) * Math.sin(carrierRate * x),
		);
	}
	if (mode === "FM") {
		if (!Number.isFinite(amount) || amount < 0 || amount > carrier) {
			throw new Error(
				"FM deviation must be nonnegative and no greater than the carrier cycles.",
			);
		}
		if (amount === 0) return sample((x) => Math.sin(carrierRate * x));
		// Carson's estimate covers the main sidebands, not the entire FM spectrum.
		if (carrier + amount + cycles >= nyquist) {
			throw new Error("Estimated FM upper sideband reaches table Nyquist.");
		}
		const index = amount / cycles;
		return sample((x) =>
			Math.sin(carrierRate * x + index * Math.sin(modRate * x)),
		);
	}
	throw new Error("Modulation mode must be AM or FM.");
}

export function chirp(start: number, end: number, log: boolean): Float64Array {
	if (
		!Number.isFinite(start) ||
		!Number.isFinite(end) ||
		start < 0 ||
		end < 0 ||
		start >= nyquist ||
		end >= nyquist
	) {
		throw new Error(
			`Chirp endpoints must be nonnegative and below ${nyquist} cycles per period.`,
		);
	}
	if (log && (start === 0 || end === 0))
		throw new Error("Log chirp endpoints must be positive.");
	if (start === end) return sample((x) => Math.sin(tau * start * x));
	const change = end - start;
	if (!log)
		return sample((x) => Math.sin(tau * x * (start + (change * x) / 2)));

	const logStart = Math.log(start);
	const relativeChange = change / start;
	const sweep =
		Math.abs(relativeChange) <= 0.5
			? Math.log1p(relativeChange)
			: Math.log(end) - logStart;
	return sample((x) => {
		const exponent = sweep * x;
		// Integrate frequency; avoid cancellation near zero and overflow for large ratios.
		const delta =
			exponent <= 1
				? start * Math.expm1(exponent)
				: Math.exp(logStart + exponent) - start;
		return Math.sin(tau * (delta / sweep));
	});
}
