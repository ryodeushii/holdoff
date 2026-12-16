import { type CanMatch, matchesCan } from "./can-match.ts";
import {
	type Decoded,
	type I2cByte,
	matchesDecoded,
	overlapsRegion,
} from "./decode.ts";
export type CanFilter = CanMatch & { maxUs?: number };
export function validCanFilter(f: CanFilter) {
	return (
		!!f &&
		typeof f === "object" &&
		!Array.isArray(f) &&
		Object.keys(f).every((key) =>
			["id", "extended", "index", "byte", "fault", "maxUs"].includes(key),
		) &&
		(f.extended === undefined || typeof f.extended === "boolean") &&
		(f.id === undefined ||
			(Number.isInteger(f.id) &&
				f.id >= 0 &&
				f.id <= (f.extended === false ? 0x7ff : 0x1fffffff))) &&
		(f.byte === undefined ||
			(Number.isInteger(f.byte) && f.byte >= 0 && f.byte <= 255)) &&
		(f.index === undefined ||
			(f.byte !== undefined &&
				Number.isInteger(f.index) &&
				f.index >= 0 &&
				f.index < 8)) &&
		(f.fault === undefined ||
			["any", "crc", "stuff", "form", "no-ack", "unsupported"].includes(
				f.fault,
			)) &&
		(f.maxUs === undefined || (Number.isFinite(f.maxUs) && f.maxUs > 0))
	);
}
export type TimelineRow = Decoded & { slot: "A" | "B" };

export type TimelineFilter = {
	can?: CanFilter;
	source: "all" | TimelineRow["slot"];
	address: string;
	response: "all" | I2cByte["response"];
	direction: "all" | I2cByte["direction"];
};

export const defaultFilter: TimelineFilter = {
	source: "all",
	address: "",
	response: "all",
	direction: "all",
};

function parseAddress(address: string): number | undefined {
	if (address.length > 6) return NaN;
	const text = address.trim();
	if (!text) return undefined;
	if (!/^(?:[0-9]+|0x[0-9a-f]+)$/i.test(text)) return NaN;
	const value = Number(text);
	return value <= 0x3ff ? value : NaN;
}

export function validFilter(value: TimelineFilter): boolean {
	return (
		value !== null &&
		typeof value === "object" &&
		Object.keys(value).every((key) =>
			["source", "address", "response", "direction", "can"].includes(key),
		) &&
		(value.can === undefined || validCanFilter(value.can)) &&
		["all", "A", "B"].includes(value.source) &&
		["all", "ack", "address-nack", "data-nack", "read-end"].includes(
			value.response,
		) &&
		["all", "read", "write"].includes(value.direction) &&
		typeof value.address === "string" &&
		!Number.isNaN(parseAddress(value.address))
	);
}

export function timeline(
	a: Decoded[],
	b: Decoded[],
	us: number,
	query: string,
	filter: TimelineFilter,
): TimelineRow[] {
	const rows: TimelineRow[] = [];
	const { source, response, direction } = filter;
	const address = parseAddress(filter.address);
	if (Number.isNaN(address)) return rows;
	const can = filter.can;
	const restrictCan =
		can &&
		(can.id !== undefined ||
			can.extended !== undefined ||
			can.fault ||
			can.byte !== undefined);
	function append(decoded: Decoded[], slot: TimelineRow["slot"]) {
		for (const row of decoded) {
			if (restrictCan && (!row.can || !matchesCan(row.can, can))) continue;
			if (address !== undefined && row.i2c?.address !== address) continue;
			if (response !== "all" && row.i2c?.response !== response) continue;
			if (direction !== "all" && row.i2c?.direction !== direction) continue;
			if (query && !matchesDecoded(row, us, query)) continue;
			rows.push({ ...row, slot });
		}
	}
	if (source === "all" || source === "A") append(a, "A");
	if (source === "all" || source === "B") append(b, "B");
	// Stable sort preserves decoder order, with A first at the same sample.
	return rows.sort((a, b) => a.start - b.start);
}

export function timelineCsv(
	rows: TimelineRow[],
	us: number,
	names: { A: string; B: string },
	region?: { start: number; end: number },
): string | undefined {
	const cell = (text: string) => `"${text.replaceAll('"', '""')}"`;
	const lines = [
		"slot,protocol,start_us,end_us,event,detail,partial_start,partial_end",
	];
	for (const row of rows) {
		if (region && !overlapsRegion(row, region)) continue;
		const partialStart = region ? row.start < region.start : false;
		const partialEnd = region ? row.end > region.end : false;
		lines.push(
			`${row.slot},${cell(names[row.slot])},${row.start * us},${row.end * us},${cell(row.kind)},${cell(row.detail)},${partialStart},${partialEnd}`,
		);
	}
	if (lines.length === 1) return;
	lines.push("");
	return lines.join("\r\n");
}
