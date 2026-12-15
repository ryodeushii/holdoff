import type { PlotMetadata } from "./plot-export-data.ts";

export type PlotStyle = "dark" | "light";

const mono = '"Geist Mono Variable", monospace';
const gutter = 18;

// Turn bright marks into dark ink without reversing channel hues or destroying
// the alpha that distinguishes selection shading, reference and persistence.
export function printColors(pixels: Uint8ClampedArray) {
	for (let i = 0; i < pixels.length; i += 4) {
		if (pixels[i + 3] === 0) continue;
		const r = pixels[i],
			g = pixels[i + 1],
			b = pixels[i + 2];
		const high = Math.max(r, g, b),
			low = Math.min(r, g, b);
		const center = (high + low) / 2;
		const ink = 255 - center - (high - low) * 0.24;
		pixels[i] = ink + (r - center) * 0.65;
		pixels[i + 1] = ink + (g - center) * 0.65;
		pixels[i + 2] = ink + (b - center) * 0.65;
	}
}

function wrap(text: string, width: number, ctx: CanvasRenderingContext2D) {
	const lines: string[] = [];
	let line = "";
	for (const word of text.trim().split(/\s+/u)) {
		const joined = line ? `${line} ${word}` : word;
		if (ctx.measureText(joined).width <= width) {
			line = joined;
			continue;
		}
		if (line) lines.push(line);
		line = "";
		if (ctx.measureText(word).width <= width) {
			line = word;
			continue;
		}
		for (const char of word) {
			if (line && ctx.measureText(line + char).width > width) {
				lines.push(line);
				line = "";
			}
			line += char;
		}
	}
	if (line) lines.push(line);
	return lines;
}

export function plotPng(
	trace: HTMLCanvasElement,
	metadata: PlotMetadata,
	style: PlotStyle,
): Promise<Blob> {
	const { clientWidth, clientHeight } = trace;
	if (!clientWidth || !clientHeight || !trace.width || !trace.height)
		throw new Error("Open the waveform before exporting a plot.");
	const fit = Math.min(1, 1440 / clientWidth, 1000 / clientHeight);
	const width = clientWidth * fit;
	const height = clientHeight * fit;
	const imageWidth = Math.max(420, Math.ceil(width + 2 * gutter));
	const ratio = Math.min(
		2,
		Math.max(1, trace.width / clientWidth),
		2048 / imageWidth,
		1400 / height,
	);
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("The plot image canvas is unavailable.");

	const light = style === "light";
	const titleFont = '600 18px "Geist Variable", sans-serif';
	const dataFont = `12px ${mono}`;
	const available = imageWidth - 2 * gutter;
	ctx.font = titleFont;
	const title = wrap(metadata.title, available, ctx);
	ctx.font = dataFont;
	const timing = wrap(metadata.timing, available, ctx);
	const details = metadata.details.map((text) => wrap(text, available, ctx));
	const header = gutter + title.length * 24 + timing.length * 18 + 8;
	const footer =
		10 +
		details.reduce((sum, lines) => sum + lines.length * 17 + 3, 0) +
		gutter;
	const x = Math.round(((imageWidth - width) / 2) * ratio);
	const y = Math.round(header * ratio);
	const w = Math.max(1, Math.round(width * ratio));
	const h = Math.max(1, Math.round(height * ratio));
	canvas.width = Math.ceil(imageWidth * ratio);
	canvas.height = y + h + Math.ceil(footer * ratio);
	ctx.drawImage(trace, x, y, w, h);
	if (light) {
		const plot = ctx.getImageData(x, y, w, h);
		printColors(plot.data);
		ctx.putImageData(plot, x, y);
	}
	ctx.globalCompositeOperation = "destination-over";
	ctx.fillStyle = light ? "#fffdf8" : "#100f0e";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.globalCompositeOperation = "source-over";
	ctx.scale(ratio, ratio);
	ctx.textBaseline = "top";
	ctx.font = titleFont;
	ctx.fillStyle = light ? "#211c16" : "#eeeae2";
	let row = gutter;
	for (const line of title) {
		ctx.fillText(line, gutter, row);
		row += 24;
	}
	ctx.font = dataFont;
	ctx.fillStyle = light ? "#4e463d" : "#c2bbb0";
	for (const line of timing) {
		ctx.fillText(line, gutter, row);
		row += 18;
	}
	row = (y + h) / ratio + 10;
	for (const lines of details) {
		for (const line of lines) {
			ctx.fillText(line, gutter, row);
			row += 17;
		}
		row += 3;
	}

	const { promise, resolve, reject } = Promise.withResolvers<Blob>();
	canvas.toBlob((blob) => {
		if (blob) resolve(blob);
		else reject(new Error("The plot could not be encoded as PNG."));
	}, "image/png");
	return promise;
}
