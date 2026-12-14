import profile from "./profile.json" with { type: "json" };

export function plot(canvas: HTMLCanvasElement, ch: 0 | 1, frame?: DataView) {
	const width = canvas.clientWidth,
		height = canvas.clientHeight;
	if (!width || !height) return;
	const ratio = devicePixelRatio;
	if (
		canvas.width !== Math.round(width * ratio) ||
		canvas.height !== Math.round(height * ratio)
	) {
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
	}
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("Canvas unavailable.");
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	ctx.clearRect(0, 0, width, height);
	const dx = width / (profile.bytes / 2),
		dy = height / 12;
	ctx.lineWidth = 1;
	ctx.strokeStyle = "#312f2b";
	ctx.beginPath();
	for (let i = -8; i <= 8; i++) {
		const x = width / 2 + ((i * 200000) / profile.interval) * dx;
		ctx.moveTo(x, 0);
		ctx.lineTo(x, height);
	}
	for (let i = 1; i < 12; i++) {
		ctx.moveTo(0, i * dy);
		ctx.lineTo(width, i * dy);
	}
	ctx.stroke();
	ctx.strokeStyle = "#766e63";
	ctx.beginPath();
	ctx.moveTo(0, height / 2);
	ctx.lineTo(width, height / 2);
	ctx.moveTo(width / 2, 0);
	ctx.lineTo(width / 2, height);
	ctx.stroke();
	if (!frame) return;
	ctx.strokeStyle = getComputedStyle(canvas).color;
	ctx.lineWidth = 1.35;
	ctx.beginPath();
	let min = 255,
		max = 0;
	// Draw every sample, including subpixel peaks. Each new record starts a new path.
	for (let i = ch; i < frame.byteLength; i += 2) {
		const code = frame.getUint8(i);
		min = Math.min(code, min);
		max = Math.max(code, max);
		ctx.lineTo(
			(i >> 1) * dx,
			height / 2 - ((code - profile.zero[ch + 2]) * dy) / profile.counts,
		);
	}
	ctx.stroke();
	const vpp = ((max - min) * (ch === 0 ? 0.2 : 0.5)) / profile.counts;
	return `${vpp.toFixed(3)} Vpp${min === 0 || max === 255 ? " · ADC rail" : ""}`;
}
