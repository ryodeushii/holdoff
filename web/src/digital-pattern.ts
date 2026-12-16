import { points } from "./arb.ts";

// Round absolute boundaries so a fractional cell width cannot accumulate drift.
export function uartPattern(hex: string, bits: number, badStop: boolean) {
	if (!Number.isInteger(bits) || bits < 12 || bits > 256)
		throw Error("Use 12–256 whole bit times per table.");
	const bytes = hex.trim().split(/\s+/);
	if (!bytes.every((b) => /^[\da-f]{2}$/i.test(b)))
		throw Error("Enter two hex digits per byte, separated by spaces.");
	const needed = 2 + 10 * bytes.length;
	if (needed > bits)
		throw Error(
			`Need ${needed} bit times including idle. Increase the table length or use fewer bytes.`,
		);
	const samples = new Float64Array(points).fill(1);
	const edge = (i: number) => Math.round((i * points) / bits);
	let cell = 1;
	for (const [index, byte] of bytes.entries()) {
		const value = Number.parseInt(byte, 16);
		samples.fill(-1, edge(cell), edge(cell + 1));
		cell++;
		for (let bit = 0; bit < 8; bit++, cell++)
			if (!(value & (1 << bit))) samples.fill(-1, edge(cell), edge(cell + 1));
		if (badStop && index === bytes.length - 1)
			samples.fill(-1, edge(cell), edge(cell + 1));
		cell++;
	}
	return {
		name: `UART 8N1 · ${bits} bits${badStop ? " · bad stop" : ""} · ${bytes.join(" ").toUpperCase()}`,
		samples,
	};
}

export function pulsePattern(slots: number, position: number, fault: string) {
	if (!Number.isInteger(slots) || slots < 2 || slots > 64)
		throw Error("Use 2–64 pulse slots per table.");
	if (!Number.isInteger(position) || position < 1 || position > slots)
		throw Error(`Choose a pulse from 1 to ${slots}.`);
	const samples = new Float64Array(points).fill(-1);
	const edge = (slot: number) => Math.round((slot * points) / slots);
	for (let i = 0; i < slots; i++) {
		const selected = i === position - 1;
		if (selected && fault === "missing") continue;
		const width = selected && fault === "short" ? 0.0625 : 0.5;
		samples.fill(
			selected && fault === "runt" ? -0.2 : 1,
			edge(i),
			edge(i + width),
		);
		if (selected && fault === "extra")
			samples.fill(1, edge(i + 0.75), edge(i + 0.8125));
	}
	return {
		name: `Pulse · ${slots} slots · ${fault === "clean" ? "clean" : `${fault} at ${position}`}`,
		samples,
	};
}
