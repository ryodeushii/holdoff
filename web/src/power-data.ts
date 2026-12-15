import type { Frame } from "./record.ts";

export interface ShuntCircuit {
	voltage: number;
	high: number;
	low: number; // 0 is the common ground reference.
	ohms: number;
	reversed: boolean;
}

export interface PowerInput {
	circuit: ShuntCircuit;
	us: number;
	voltage: Float64Array;
	high: Float64Array;
	low: Float64Array | undefined;
}

export function preparePower(
	frame: Frame,
	circuit: ShuntCircuit,
): PowerInput | { error: string } {
	if (!circuit.voltage || !circuit.high)
		return { error: "Choose a voltage input and shunt-high input." };
	if (circuit.low === circuit.high)
		return { error: "Choose different inputs for the two shunt terminals." };
	if (!Number.isFinite(circuit.ohms) || circuit.ohms <= 0)
		return { error: "Enter a positive shunt resistance in ohms." };
	const voltage = frame.values[frame.channels.indexOf(circuit.voltage)];
	const high = frame.values[frame.channels.indexOf(circuit.high)];
	const low = frame.values[frame.channels.indexOf(circuit.low)];
	function unavailable(channel: number) {
		return { error: `CH${channel} is not in this capture.` };
	}
	if (!voltage) return unavailable(circuit.voltage);
	if (!high) return unavailable(circuit.high);
	if (circuit.low && !low) return unavailable(circuit.low);
	return { circuit, us: frame.us, voltage, high, low };
}

export function powerFormulas(circuit: ShuntCircuit): [string, string, string] {
	const { voltage, high, low, ohms, reversed } = circuit;
	const drop = low ? `(CH${high} - CH${low})` : `CH${high}`;
	const amps = `${reversed ? "-" : ""}${drop} / ${ohms}Ω`;
	const watts = `CH${voltage} * (${amps})`;
	return [amps, watts, `integrate(${watts})`];
}

function finite(x: number) {
	return Number.isFinite(x) ? x : NaN;
}

function scan(
	input: PowerInput,
	start: number,
	end: number,
	visit: (
		amps: number,
		watts: number,
		i: number,
		voltage: number,
		high: number,
		low: number,
		drop: number,
	) => void,
) {
	const { voltage, high, low, circuit } = input;
	const resistance = circuit.reversed ? -circuit.ohms : circuit.ohms;
	for (let i = start; i < end; i++) {
		const v = voltage[i];
		const vh = high[i];
		const vl = low ? low[i] : 0;
		const drop = finite(vh - vl);
		const amps = finite(drop / resistance);
		const watts = finite(v * amps);
		visit(amps, watts, i, v, vh, vl, drop);
	}
}

function trapezoid(a: number, b: number, seconds: number) {
	return (0.5 * a + 0.5 * b) * seconds;
}

export function analyzePower(input: PowerInput, start: number, end: number) {
	const seconds = input.us * 1e-6;
	let currentSamples = 0;
	let powerSamples = 0;
	let intervals = 0;
	let rmsScale = 0;
	let squares = 0;
	let mean = 0;
	let net = 0;
	let positive = 0;
	let negative = 0;
	let previous = NaN;
	scan(input, start, end, (amps, watts) => {
		if (Number.isFinite(amps)) {
			currentSamples++;
			const magnitude = Math.abs(amps);
			// Scale before squaring to preserve very small and very large currents.
			if (magnitude > rmsScale) {
				const ratio = rmsScale / magnitude;
				squares = squares * ratio * ratio + 1;
				rmsScale = magnitude;
			} else if (magnitude > 0) {
				const ratio = magnitude / rmsScale;
				squares += ratio * ratio;
			}
		}
		if (Number.isFinite(watts)) {
			powerSamples++;
			mean += watts / powerSamples - mean / powerSamples;
			if (Number.isFinite(previous)) {
				intervals++;
				const energy = trapezoid(previous, watts, seconds);
				net += energy;
				if (previous >= 0 && watts >= 0) positive += energy;
				else if (previous <= 0 && watts <= 0) negative += energy;
				else {
					// Split the line segment at zero before integrating each sign.
					const hi = Math.max(previous, watts);
					const lo = Math.min(previous, watts);
					const scale = Math.max(hi, -lo);
					const sum = hi / scale - lo / scale;
					positive += trapezoid(hi, 0, seconds * (hi / scale / sum));
					negative += trapezoid(lo, 0, seconds * (-lo / scale / sum));
				}
			}
		}
		previous = watts;
	});
	return {
		currentSamples,
		powerSamples,
		intervals,
		rmsAmps: currentSamples
			? rmsScale * Math.sqrt(squares / currentSamples)
			: undefined,
		meanWatts: powerSamples ? mean : undefined,
		netJoules: intervals ? net : undefined,
		positiveJoules: intervals ? positive : undefined,
		negativeJoules: intervals ? negative : undefined,
	};
}

function csvNumber(value: number) {
	return Number.isFinite(value) ? String(value) : "";
}

export function powerCsv(input: PowerInput, start: number, end: number) {
	const { voltage, high, low } = input.circuit;
	const lowSource = low ? `ch${low}` : "ground";
	const rows = [
		`time_ns,voltage_ch${voltage}_volts,shunt_high_ch${high}_volts,shunt_low_${lowSource}_volts,shunt_drop_volts,current_amps,power_watts,segment_energy_joules`,
	];
	const seconds = input.us * 1e-6;
	let previous = NaN;
	let segment = 0;
	scan(input, start, end, (amps, watts, i, v, vh, vl, drop) => {
		if (!Number.isFinite(watts)) segment = NaN;
		else if (!Number.isFinite(previous)) segment = 0;
		else segment += trapezoid(previous, watts, seconds);
		previous = watts;
		rows.push(
			`${i * input.us * 1000},${csvNumber(v)},${csvNumber(vh)},${csvNumber(vl)},${csvNumber(drop)},${csvNumber(amps)},${csvNumber(watts)},${csvNumber(segment)}`,
		);
	});
	rows.push("");
	return rows.join("\n");
}
