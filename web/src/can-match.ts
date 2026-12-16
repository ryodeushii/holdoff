import type { CanFault, CanFrame } from "./protocol.ts";

export type CanMatch = {
	id?: number;
	extended?: boolean;
	byte?: number;
	index?: number;
	fault?: CanFault | "any";
};

export function matchesCan(frame: CanFrame, match: CanMatch): boolean {
	const { id, extended, byte, index, fault } = match;
	if (fault === "any" && !frame.faults.length) return false;
	if (fault && fault !== "any" && !frame.faults.includes(fault)) return false;
	if (
		!fault &&
		frame.faults.length &&
		(id !== undefined ||
			extended !== undefined ||
			byte !== undefined ||
			index !== undefined)
	)
		return false;
	if (id !== undefined && frame.id !== id) return false;
	if (extended !== undefined && frame.extended !== extended) return false;
	if (index !== undefined) {
		const value = frame.data[index];
		return value !== undefined && (byte === undefined || value === byte);
	}
	return byte === undefined || frame.data.includes(byte);
}
