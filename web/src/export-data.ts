import type { Frame } from "./record.ts";

// NumPy v1.0, C order. Match CSV column order but retain fractional ns.
export function voltageArray(
	frame: Frame,
	start = 0,
	end = frame.values[0].length,
) {
	const columns = frame.channels.length + 1;
	const dict = `{'descr': '<f8', 'fortran_order': False, 'shape': (${end - start}, ${columns}), }`;
	const offset = Math.ceil((11 + dict.length) / 64) * 64;
	const bytes = new Uint8Array(offset + (end - start) * columns * 8);
	bytes.set([0x93, 78, 85, 77, 80, 89, 1, 0]);
	const view = new DataView(bytes.buffer);
	view.setUint16(8, offset - 10, true);
	bytes.set(new TextEncoder().encode(`${dict.padEnd(offset - 11)}\n`), 10);
	let p = offset;
	for (let i = start; i < end; i++) {
		view.setFloat64(p, i * frame.us * 1000, true);
		p += 8;
		for (const channel of frame.values) {
			view.setFloat64(p, channel[i], true);
			p += 8;
		}
	}
	return bytes;
}

// A portable plot of the original probe voltages, independent of screen transforms.
export function voltagePlot(
	frame: Frame,
	start = 0,
	end = frame.values[0].length,
) {
	const colors = ["#bba9ff", "#80b6ff", "#5fe3cf", "#ffc66b"];
	const height = frame.channels.length * 200 + 90;
	const parts = [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 ${height}" font-family="monospace" font-size="14" fill="#eeeae2"><rect width="100%" height="100%" fill="#100f0e"/><text x="24" y="29">Open Hantek 6204BD · ${start * frame.us}–${end * frame.us} µs · ${end - start} samples/input · probe voltage</text>`,
	];
	const step = 1080 / (end - start);
	for (const [c, values] of frame.values.entries()) {
		const id = frame.channels[c],
			color = colors[id - 1],
			mid = 145 + 200 * c;
		let peak = 0;
		for (let i = start; i < end; i++)
			if (Number.isFinite(values[i]))
				peak = Math.max(peak, Math.abs(values[i]));
		const div = Math.max(peak / 4, frame.ranges[c]);
		parts.push(
			`<text x="20" y="${mid - 30}" fill="${color}">CH${id}</text><text x="20" y="${mid}">${Number(div.toPrecision(4))}</text><text x="20" y="${mid + 20}">V/div</text>`,
		);
		for (let n = -4; n <= 4; n++)
			parts.push(
				`<path stroke="${n ? "#32312e" : "#727069"}" d="M96 ${mid + n * 22}h1080"/>`,
			);
		parts.push(
			`<path stroke="${color}" fill="none" stroke-linecap="round" d="`,
		);
		let move = true;
		for (let i = start; i < end; i++) {
			if (!Number.isFinite(values[i])) {
				move = true;
				continue;
			}
			parts.push(
				`${move ? "M" : "L"}${(96 + (i - start) * step).toFixed(3)} ${(mid - 22 * (values[i] / div)).toFixed(3)}${move ? "h0" : ""}`,
			);
			move = false;
		}
		parts.push('"/>');
	}
	parts.push("</svg>");
	return parts.join("");
}
