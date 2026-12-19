import type { Waterfall } from "./waterfall.ts";

// Draw at the transform's resolution. Each column represents one window;
// skipped windows stay transparent rather than interpolating across a gap.
// The view picks the bins shown: `span` rows above bin `first`.
export function spectrogram(
	canvas: HTMLCanvasElement,
	result: Waterfall,
	view: { first: number; span: number },
) {
	const width = result.slices.length,
		height = view.span;
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (!context) return;
	const image = context.createImageData(width, height);
	for (const [x, { volts }] of result.slices.entries()) {
		if (!volts) continue;
		for (let row = 1; row <= height; row++) {
			const db = 20 * Math.log10(volts[view.first + row] / result.peakVolts);
			const t = Math.max(0, 1 + db / 80);
			const offset = 4 * ((height - row) * width + x);
			image.data[offset] = 18 + 237 * t ** 3;
			image.data[offset + 1] = 24 + 205 * t;
			image.data[offset + 2] = 36 + 172 * Math.sin(t * 2.45);
			image.data[offset + 3] = 255;
		}
	}
	context.putImageData(image, 0, 0);
}
