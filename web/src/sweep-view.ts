import { tickDigits } from "./axis-zoom.ts";
import { defaults as channelColors } from "./layout-data.ts";
import { timing } from "./settings.ts";
import type { SweepEvidence } from "./sweep.ts";

const LEFT = 37,
	RIGHT = 12,
	TOP = 9,
	BOTTOM = 23;

/** The plot area of the evidence canvas in viewport pixels. */
export function evidenceArea(canvas: HTMLCanvasElement) {
	const { left, top, width, height } = canvas.getBoundingClientRect();
	return {
		left: left + LEFT,
		top: top + TOP,
		width: width - LEFT - RIGHT,
		height: height - TOP - BOTTOM,
	};
}

/** How many samples the plot covers: the fitted window, or the usable capture. */
export function evidenceSamples(
	{ firstSample, endSample, fittedSamples }: SweepEvidence,
	fitOnly: boolean,
) {
	return fitOnly && fittedSamples ? fittedSamples : endSample - firstSample;
}

export function drawSweepEvidence(
	canvas: HTMLCanvasElement,
	evidence: SweepEvidence,
	fitOnly: boolean,
	/** The sample intervals to draw, counted from the first sample the plot covers. */
	view: { first: number; span: number },
) {
	const width = canvas.clientWidth;
	const height = canvas.clientHeight;
	if (width < 128 || !height) return;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const dpr = devicePixelRatio;
	const pixelWidth = Math.round(width * dpr);
	const pixelHeight = Math.round(height * dpr);
	if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
	if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, width, height);
	const { firstSample, fittedSamples, raw, reference, response, timeUs } =
		evidence;
	const { first, span } = view;
	const last = first + span;
	const style = getComputedStyle(canvas);
	const left = LEFT;
	const right = width - RIGHT;
	const top = TOP;
	const bottom = height - BOTTOM;
	const plotWidth = right - left;
	const intervalNs = timing(timeUs).intervalNs;
	const firstUs = (first * intervalNs) / 1000;
	const lastUs = (last * intervalNs) / 1000;
	const axisScale = lastUs >= 1000 ? 1000 : 1;
	const axisUnit = axisScale === 1000 ? "ms" : "µs";
	const x = (sample: number) => left + ((sample - first) * plotWidth) / span;
	const y = (code: number) => bottom - (code * (bottom - top)) / 255;
	if (!fitOnly && fittedSamples && fittedSamples - 1 < last) {
		ctx.fillStyle = style.getPropertyValue("--panel");
		const endFit = Math.max(left, x(fittedSamples - 1));
		ctx.fillRect(endFit, top, right - endFit, bottom - top);
	}
	ctx.font = `11px ${style.getPropertyValue("--mono")}`;
	ctx.fillStyle = style.getPropertyValue("--muted");
	ctx.strokeStyle = style.getPropertyValue("--edge");
	ctx.lineWidth = 1;
	ctx.textAlign = "right";
	ctx.textBaseline = "middle";
	ctx.beginPath();
	for (const code of [0, 128, 255]) {
		const row = y(code);
		ctx.moveTo(left, row);
		ctx.lineTo(right, row);
		ctx.fillText(String(code), left - 6, row);
	}
	const divisions = width >= 340 ? 4 : width >= 220 ? 2 : 1;
	const digits = tickDigits(firstUs, lastUs, divisions, 3);
	ctx.textBaseline = "top";
	for (let i = 0; i <= divisions; i++) {
		const col = left + (i * plotWidth) / divisions;
		const time = Number(
			(
				(firstUs + (i * (lastUs - firstUs)) / divisions) /
				axisScale
			).toPrecision(digits),
		);
		ctx.moveTo(col, top);
		ctx.lineTo(col, bottom);
		ctx.textAlign = i === 0 ? "left" : i === divisions ? "right" : "center";
		ctx.fillText(
			i === divisions ? `${time} ${axisUnit}` : String(time),
			col,
			bottom + 7,
		);
	}
	ctx.stroke();

	const referenceLane = reference.channel < response.channel ? 0 : 1;
	for (const { channel, lane, dashed } of [
		{ channel: reference.channel, lane: referenceLane, dashed: false },
		{ channel: response.channel, lane: 1 - referenceLane, dashed: true },
	]) {
		const offset = firstSample * 2 + lane;
		ctx.strokeStyle =
			style.getPropertyValue(`--channel-${channel}`) ||
			channelColors[channel - 1];
		ctx.lineWidth = 1.25;
		ctx.beginPath();
		if (span + 1 <= plotWidth * 2) {
			ctx.setLineDash(dashed ? [3, 2] : []);
			ctx.moveTo(left, y(raw.getUint8(offset + 2 * first)));
			for (let i = first + 1; i <= last; i++)
				ctx.lineTo(x(i), y(raw.getUint8(offset + 2 * i)));
		} else {
			// Preserve each pixel column's extrema, including short clipped samples.
			ctx.setLineDash([]);
			for (let col = 0; col <= plotWidth; col++) {
				const start = first + Math.ceil((col * span) / plotWidth);
				const end = Math.min(
					last + 1,
					first + Math.ceil(((col + 1) * span) / plotWidth),
				);
				let low = raw.getUint8(offset + 2 * start);
				let high = low;
				for (let i = start + 1; i < end; i++) {
					const code = raw.getUint8(offset + 2 * i);
					low = Math.min(low, code);
					high = Math.max(high, code);
				}
				const px = left + col;
				ctx.moveTo(px, y(high));
				ctx.lineTo(px, y(low) + 1);
			}
		}
		ctx.stroke();
	}
	ctx.setLineDash([]);
}
