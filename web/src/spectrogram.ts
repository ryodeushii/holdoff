import type { Waterfall } from "./waterfall.ts";

// Draw at the transform's resolution. Each column represents one window;
// skipped windows stay transparent rather than interpolating across a gap.
export function spectrogram(canvas: HTMLCanvasElement, result: Waterfall) {
	const width = result.slices.length,
		height = result.size / 2;
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (!context) return;
	const image = context.createImageData(width, height);
	for (const [x, { volts }] of result.slices.entries()) {
		if (!volts) continue;
		for (let bin = 1; bin <= height; bin++) {
			const db = 20 * Math.log10(volts[bin] / result.peakVolts);
			const t = Math.max(0, 1 + db / 80);
			const offset = 4 * ((height - bin) * width + x);
			image.data[offset] = 18 + 237 * t ** 3;
			image.data[offset + 1] = 24 + 205 * t;
			image.data[offset + 2] = 36 + 172 * Math.sin(t * 2.45);
			image.data[offset + 3] = 255;
		}
	}
	context.putImageData(image, 0, 0);
}
