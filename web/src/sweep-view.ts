import { defaults as channelColors } from "./layout-data.ts";
import { timing } from "./settings.ts";
import type { SweepEvidence } from "./sweep.ts";

export function drawSweepEvidence(
	canvas: HTMLCanvasElement,
	evidence: SweepEvidence,
	fitOnly: boolean,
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
	const {
		firstSample,
		endSample,
		fittedSamples,
		raw,
		reference,
		response,
		timeUs,
	} = evidence;
	const count =
		fitOnly && fittedSamples ? fittedSamples : endSample - firstSample;
	const style = getComputedStyle(canvas);
	const left = 37;
	const right = width - 12;
	const top = 9;
	const bottom = height - 23;
	const plotWidth = right - left;
	const intervalNs = timing(timeUs).intervalNs;
	const spanUs = ((count - 1) * intervalNs) / 1000;
	const axisScale = spanUs >= 1000 ? 1000 : 1;
	const axisUnit = axisScale === 1000 ? "ms" : "µs";
	const x = (sample: number) => left + (sample * plotWidth) / (count - 1);
	const y = (code: number) => bottom - (code * (bottom - top)) / 255;
	if (!fitOnly && fittedSamples && fittedSamples < count) {
		ctx.fillStyle = style.getPropertyValue("--panel");
		const endFit = x(fittedSamples - 1);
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
	ctx.textBaseline = "top";
	for (let i = 0; i <= divisions; i++) {
		const col = left + (i * plotWidth) / divisions;
		const time = Number(
			((i * spanUs) / (divisions * axisScale)).toPrecision(3),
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
		if (count <= plotWidth * 2) {
			ctx.setLineDash(dashed ? [3, 2] : []);
			ctx.moveTo(left, y(raw.getUint8(offset)));
			for (let i = 1; i < count; i++)
				ctx.lineTo(x(i), y(raw.getUint8(offset + 2 * i)));
		} else {
			// Preserve each pixel column's extrema, including short clipped samples.
			ctx.setLineDash([]);
			for (let col = 0; col <= plotWidth; col++) {
				const first = Math.ceil((col * (count - 1)) / plotWidth);
				const end = Math.min(
					count,
					Math.ceil(((col + 1) * (count - 1)) / plotWidth),
				);
				let low = raw.getUint8(offset + 2 * first);
				let high = low;
				for (let i = first + 1; i < end; i++) {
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
