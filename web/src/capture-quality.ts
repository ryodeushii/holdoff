import type { Frame } from "./record.ts";

// Inspect recorded values, never display filters or math. Derive the slope
// from the file itself: earlier sessions used different fast-mode scales.
export function captureQuality(frame: Frame, start: number, end: number) {
	const stride = frame.channels.length === 3 ? 4 : frame.channels.length;
	const raw = frame.raw;
	return frame.values.map((row, lane) => {
		const channel = frame.channels[lane];
		const offset = stride === 4 ? channel - 1 : lane;
		let missing = 0,
			rails = 0,
			min = 256,
			max = -1,
			low = 0,
			high = 0;
		for (let i = start; i < end; i++) {
			const value = row[i];
			if (!Number.isFinite(value)) {
				missing++;
				continue;
			}
			if (!raw) continue;
			const code = raw.getUint8(i * stride + offset);
			if (code <= 1 || code >= 254) rails++;
			if (code < min) {
				min = code;
				low = value;
			}
			if (code > max) {
				max = code;
				high = value;
			}
		}
		return {
			channel,
			missing,
			rails: raw ? rails : undefined,
			step:
				raw && max > min && high > low ? (high - low) / (max - min) : undefined,
		};
	});
}

export function qualitySummary(frame: Frame, start: number, end: number) {
	return captureQuality(frame, start, end).map(
		({ channel, missing, rails, step }) => {
			const result = [`CH${channel}`, `${missing} missing`];
			if (rails !== undefined) {
				result.push(
					`${rails} near rail`,
					step
						? `${Number((step * 1000).toPrecision(4))} mV/code`
						: "step unknown",
				);
			}
			return result.join(" · ");
		},
	);
}
