import profile from "./profile.json" with { type: "json" };

// V1.00/E005: verified against 125, 375 and 500 µs pulses, unlike the 6254BC.
const pulseTickNs = 64;
function pulseCounts(widthNs: number) {
	const count = Math.round(widthNs / pulseTickNs);
	return {
		count,
		upper: Math.floor(count * 1.05),
		lower: Math.floor(count * 0.95),
	};
}
export function pulseResolution(mode: Extract<TriggerMode, { kind: "pulse" }>) {
	const { count, lower, upper } = pulseCounts(mode.widthNs);
	const window =
		mode.relation === "equal" || mode.relation === "not equal"
			? ` Equality window: ${lower * pulseTickNs}–${upper * pulseTickNs} ns.`
			: "";
	return `Hardware setting: ${count * pulseTickNs} ns (${count} × ${pulseTickNs} ns).${window}`;
}
export const pulseRelations = [
	"equal",
	"not equal",
	"longer than",
	"shorter than",
] as const;
export const videoSync = [
	"All lines",
	"Line",
	"Odd fields",
	"Even fields",
	"All fields",
] as const;
export type TriggerMode =
	| {
			kind: "pulse";
			relation: (typeof pulseRelations)[number];
			widthNs: number;
	  }
	| {
			kind: "video";
			standard: "pal" | "ntsc";
			sync: (typeof videoSync)[number];
			line: number;
	  };

export function validateMode(mode: TriggerMode, code: number) {
	if (mode.kind === "pulse") {
		if (
			!pulseRelations.includes(mode.relation) ||
			!Number.isInteger(mode.widthNs) ||
			mode.widthNs < pulseTickNs ||
			mode.widthNs > 1e10
		)
			throw new Error("Use a pulse width of 64 ns to 10 s, in whole ns.");
	} else {
		if (
			mode.kind !== "video" ||
			!["pal", "ntsc"].includes(mode.standard) ||
			!videoSync.includes(mode.sync)
		)
			throw new Error("Select a supported video sync mode.");
		const max = profile[mode.standard].length;
		if (
			mode.sync === "Line" &&
			(!Number.isInteger(mode.line) || mode.line < 1 || mode.line > max)
		)
			throw new Error(`Choose line 1–${max}.`);
		if (code < videoSyncCodeMargin)
			throw new Error(
				"Raise the video threshold to allow for sync hysteresis.",
			);
	}
}
export function describeMode(mode: TriggerMode | undefined, falling: boolean) {
	if (!mode) return falling ? "falling" : "rising";
	const polarity = falling ? "negative" : "positive";
	if (mode.kind === "pulse")
		return `${polarity} pulse ${mode.relation} ${mode.widthNs / 1000} µs`;
	return `${mode.standard === "pal" ? "PAL/SECAM" : "NTSC"} ${polarity} sync · ${mode.sync}${mode.sync === "Line" ? ` ${mode.line}` : ""}`;
}

export const comparatorCodeMax = 228;
export const videoSyncCodeMargin = 2;

export function comparatorBand(code: number): readonly [number, number] {
	return [Math.max(0, code - 4), Math.min(comparatorCodeMax, code + 4)];
}

export function videoSyncBand(code: number): readonly [number, number] {
	return [code - videoSyncCodeMargin, code + videoSyncCodeMargin];
}

// hantek6xx4-lib protocol::cmd_pulse_trigger / cmd_video_trigger. Only
// variable fields are filled here; video line counters come from Rust.
export function triggerPackets(
	mode: TriggerMode | undefined,
	falling: boolean,
	code: number,
): readonly (readonly number[] | Uint8Array<ArrayBuffer>)[] {
	const command = falling ? profile.falling : profile.rising;
	if (!mode) return [command];
	const select = command.slice();
	if (mode.kind === "pulse") {
		select[2] = 1;
		const payload = new DataView(new ArrayBuffer(16));
		// The E005 slope bit selects the trailing edge, not the leading edge.
		select[3] = falling ? 0 : 1;
		const { count, upper, lower } = pulseCounts(mode.widthNs);
		payload.setUint8(0, 0x13);
		payload.setUint32(2, count, true);
		payload.setUint32(6, upper, true);
		payload.setUint32(10, lower, true);
		payload.setUint8(14, pulseRelations.indexOf(mode.relation) << 1);
		return [select, new Uint8Array(payload.buffer)];
	}
	select[2] = 2;
	const packet = profile.video.slice();
	const counter =
		profile[mode.standard][mode.sync === "Line" ? mode.line - 1 : 0];
	packet[2] = counter & 255;
	packet[3] =
		(falling ? 0 : 64) |
		(videoSync.indexOf(mode.sync) << 3) |
		((counter >> 8) & 3);
	const [low, high] = videoSyncBand(code);
	packet[4] = high;
	packet[5] = low;
	return [select, packet];
}
