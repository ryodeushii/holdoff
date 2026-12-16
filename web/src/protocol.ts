import {
	type Decoded,
	type decodeSpi,
	i2cByteSamples,
	spiSampleLevel,
} from "./decode.ts";

const hex = (value: number, digits = 2) =>
	`0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
const rounded = (value: number) => Number(value.toPrecision(5));
const logic = (samples: Float64Array, index: number, threshold: number) =>
	Number(samples[index] >= threshold);

function* finiteRuns(samples: Float64Array, start: number, end: number) {
	end = Math.min(end, samples.length);
	let first = Math.max(0, start);
	for (let i = first; i < end; ++i) {
		if (Number.isFinite(samples[i])) continue;
		if (first < i) yield { start: first, end: i };
		first = i + 1;
	}
	if (first < end) yield { start: first, end };
}

function* edges(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
) {
	let previous = logic(samples, start, threshold);
	for (let at = start + 1; at < end; ++at) {
		const bit = logic(samples, at, threshold);
		if (bit === previous) continue;
		previous = bit;
		yield { at, bit };
	}
}

type SignalRole =
	"RX" | "SCL" | "SDA" | "SCLK" | "MOSI" | "MISO" | "CS" | "CAN";
type BitSignal = [role: SignalRole, samples: Float64Array];

interface BitDecision {
	label: string;
	index: number;
	readings: { value: number; logic: number }[];
}

export interface BitInspection {
	threshold: number;
	samplesPerBit: number;
	edge?: "rising" | "falling";
	roles: SignalRole[];
	bits: BitDecision[];
}

function coversRange(samples: Float64Array, start: number, end: number) {
	for (let i = start; i < end; ++i) {
		if (!Number.isFinite(samples[i])) return false;
	}
	return true;
}

function bitDecision(
	label: string,
	index: number,
	threshold: number,
	signals: BitSignal[],
): BitDecision {
	return {
		label,
		index,
		readings: signals.map(([, samples]) => ({
			value: samples[index],
			logic: logic(samples, index, threshold),
		})),
	};
}

// Inspect an already-decoded row using the same sample indices as decodeUart.
export function inspectUart(
	rx: Float64Array,
	row: Decoded,
	threshold: number,
	samplesPerBit: number,
): BitInspection | undefined {
	if (row.fault === "break" || !coversRange(rx, row.start, row.end)) return;
	const signals: BitSignal[] = [["RX", rx]];
	const bits = Array.from({ length: 10 }, (_, i) =>
		bitDecision(
			i === 0 ? "Start" : i === 9 ? "Stop" : `Bit ${i - 1}`,
			row.start + Math.floor((i + 0.5) * samplesPerBit),
			threshold,
			signals,
		),
	);
	return { threshold, samplesPerBit, roles: ["RX"], bits };
}

// Use a row decoded with the current threshold and signal assignments.
export function inspectI2c(
	scl: Float64Array,
	sda: Float64Array,
	row: Decoded,
	threshold: number,
): BitInspection | undefined {
	const { kind } = row;
	if (
		kind !== "Address" &&
		kind !== "10-bit header" &&
		kind !== "Address low byte" &&
		kind !== "Data"
	)
		return;
	const indices = i2cByteSamples(scl, sda, row, threshold);
	if (!indices) return;
	const signals: BitSignal[] = [
		["SCL", scl],
		["SDA", sda],
	];
	const bits = indices.map((at, i) => {
		let label: string;
		if (i === 8) label = logic(sda, at, threshold) ? "NACK" : "ACK";
		else if (kind === "Data") label = `Data bit ${7 - i}`;
		else if (kind === "Address low byte") label = `Address bit ${7 - i}`;
		else if (i === 7) label = "R/W";
		else if (kind === "Address") label = `Address bit ${6 - i}`;
		else if (i < 5) label = `Prefix bit ${7 - i}`;
		else label = `Address bit ${14 - i}`;
		return bitDecision(label, at, threshold, signals);
	});
	return {
		threshold,
		samplesPerBit: (indices[8] - indices[0]) / 8,
		edge: "rising",
		roles: ["SCL", "SDA"],
		bits,
	};
}

// The decoder established byte alignment. Inspect only the eight edges it used.
export function inspectSpi(
	clock: Float64Array,
	row: Decoded,
	threshold: number,
	{ mosi, miso, cs, mode, lsb }: Parameters<typeof decodeSpi>[4],
): BitInspection | undefined {
	const signals: BitSignal[] = [["SCLK", clock]];
	if (mosi) signals.push(["MOSI", mosi]);
	if (miso) signals.push(["MISO", miso]);
	if (cs) signals.push(["CS", cs]);
	if (
		!Number.isFinite(clock[row.start - 1]) ||
		signals.some(([, samples]) => !coversRange(samples, row.start, row.end))
	)
		return;
	const sampleLevel = spiSampleLevel(mode);
	const bits: BitDecision[] = [];
	for (const { at, bit } of edges(clock, row.start - 1, row.end, threshold)) {
		if (bit !== sampleLevel) continue;
		bits.push(
			bitDecision(
				`Bit ${lsb ? bits.length : 7 - bits.length}`,
				at,
				threshold,
				signals,
			),
		);
	}
	if (
		bits.length !== 8 ||
		bits[0].index !== row.start ||
		bits[7].index !== row.end - 1
	)
		return;
	return {
		threshold,
		samplesPerBit: (bits[7].index - bits[0].index) / 7,
		edge: sampleLevel ? "rising" : "falling",
		roles: signals.map(([role]) => role),
		bits,
	};
}

export interface SpiClockEvidence {
	edge: "rising" | "falling";
	hz: number;
	samplesPerBit: number;
	minSamples: number;
	maxSamples: number;
	intervals: number;
	omittedIntervals: number;
	sparse: boolean;
}

export function spiClockEvidence(
	clock: Float64Array,
	start: number,
	end: number,
	threshold: number,
	us: number,
	{
		cs,
		csActiveHigh,
		mode,
	}: Pick<Parameters<typeof decodeSpi>[4], "cs" | "csActiveHigh" | "mode">,
): SpiClockEvidence | undefined {
	if (!(Number.isFinite(us) && us > 0 && Number.isFinite(threshold))) return;
	const sampleLevel = spiSampleLevel(mode);
	const activeLevel = Number(csActiveHigh);
	const periods = new Map<number, { count: number; minPhase: number }>();
	let count = 0;
	let previous = -1;
	let lastSampleEdge = -1;
	let oppositeEdge = -1;
	end = Math.min(end, clock.length, cs?.length ?? end);
	for (let i = Math.max(0, start); i < end; ++i) {
		if (
			!Number.isFinite(clock[i]) ||
			(cs &&
				(!Number.isFinite(cs[i]) || logic(cs, i, threshold) !== activeLevel))
		) {
			previous = lastSampleEdge = oppositeEdge = -1;
			continue;
		}
		const bit = logic(clock, i, threshold);
		if (previous >= 0 && bit !== previous) {
			if (bit === sampleLevel) {
				if (lastSampleEdge >= 0) {
					const width = i - lastSampleEdge;
					const phase = Math.min(
						i - oppositeEdge,
						oppositeEdge - lastSampleEdge,
					);
					const bucket = periods.get(width);
					if (bucket) {
						++bucket.count;
						bucket.minPhase = Math.min(bucket.minPhase, phase);
					} else {
						periods.set(width, { count: 1, minPhase: phase });
					}
					++count;
				}
				lastSampleEdge = i;
			} else {
				oppositeEdge = i;
			}
		}
		previous = bit;
	}

	// A fixed rate can quantize to two neighboring sample counts. Use a
	// unique majority cluster; do not blend isolated pauses or other rates.
	let minSamples = 0;
	let maxSamples = 0;
	let intervals = 0;
	let totalSamples = 0;
	let minPhase = Infinity;
	let tied = false;
	for (const [width, bucket] of periods) {
		const next = periods.get(width + 1);
		const hits = bucket.count + (next?.count ?? 0);
		if (hits < intervals) continue;
		if (hits === intervals) {
			tied = true;
			continue;
		}
		tied = false;
		minSamples = width;
		maxSamples = next ? width + 1 : width;
		intervals = hits;
		totalSamples = width * bucket.count + maxSamples * (next?.count ?? 0);
		minPhase = Math.min(bucket.minPhase, next?.minPhase ?? Infinity);
	}
	if (tied || intervals < 2 || intervals * 2 <= count) return;
	const samplesPerBit = totalSamples / intervals;
	return {
		edge: sampleLevel ? "rising" : "falling",
		hz: 1e6 / (us * samplesPerBit),
		samplesPerBit,
		minSamples,
		maxSamples,
		intervals,
		omittedIntervals: count - intervals,
		sparse: minPhase < 2,
	};
}

export function spiRoleGuidance({
	sclk,
	mosi,
	miso,
	cs,
}: Partial<Record<"sclk" | "mosi" | "miso" | "cs", string>>): string[] {
	const hints = [
		"SCLK carries repeating clock pulses during transfers. Confirm the role against the wiring; activity alone cannot identify it.",
		"MOSI carries controller-to-peripheral data. MISO carries peripheral-to-controller data. Leave uncaptured data lines unassigned.",
		cs
			? "CS selects the peripheral. Match active polarity to the level held during the transfer."
			: "Assign CS if captured to establish byte boundaries. Without CS, alignment starts at the first sampling edge and may be wrong.",
	];
	if (!sclk || (!mosi && !miso))
		hints.push("Choose SCLK and at least one captured data line to decode.");
	const assigned = [sclk, mosi, miso, cs].filter(Boolean);
	if (new Set(assigned).size !== assigned.length)
		hints.push("Assign each role to a different trace.");
	return hints;
}

export function decodePwm(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
	us: number,
	activeHigh: boolean,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	if (!Number.isFinite(us) || us <= 0) return rows;
	for (const run of finiteRuns(samples, start, end)) {
		let begin = -1;
		let inactive = -1;
		for (const edge of edges(samples, run.start, run.end, threshold)) {
			if (Boolean(edge.bit) !== activeHigh) {
				inactive = edge.at;
				continue;
			}
			if (begin >= 0 && inactive - begin >= 2 && edge.at - inactive >= 2) {
				if (rows.length >= maxRows) return rows;
				const period = edge.at - begin;
				const width = inactive - begin;
				rows.push({
					start: begin,
					end: edge.at,
					kind: "PWM cycle",
					detail: `${rounded((100 * width) / period)}% · width ${rounded(width * us)} µs · period ${rounded(period * us)} µs · ${rounded(1e6 / (us * period))} Hz`,
				});
			}
			begin = edge.at;
		}
	}
	return rows;
}

export function decodeManchester(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
	period: number,
	riseIsOne: boolean,
	firstEdgeIsMidpoint: boolean,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	if (!Number.isFinite(period) || period < 8) return rows;
	const half = period / 2;
	const tolerance = Math.max(1, period * 0.15);
	for (const run of finiteRuns(samples, start, end)) {
		let previous: { at: number; bit: number } | undefined;
		let midpoint: number | undefined;
		let begin = 0;
		let finish = 0;
		let bits = "";
		function flush() {
			if (bits)
				rows.push({
					start: begin,
					end: finish,
					kind: "Manchester bits",
					detail: bits,
				});
			bits = "";
		}
		function add(at: number, bit: number) {
			midpoint = at;
			const from = Math.round(at - half);
			const to = Math.round(at + half);
			if (from < run.start || to > run.end) return;
			if (!bits) begin = from;
			bits += Boolean(bit) === riseIsOne ? "1" : "0";
			finish = to;
			if (bits.length === 32) flush();
		}
		for (const edge of edges(samples, run.start, run.end, threshold)) {
			if (rows.length >= maxRows) return rows;
			const spacing = previous ? edge.at - previous.at : 0;
			const oneBit = Math.abs(spacing - period) <= tolerance;
			if (midpoint !== undefined) {
				const after = edge.at - midpoint;
				if (
					Math.abs(after - period) <= tolerance &&
					(oneBit || Math.abs(spacing - half) <= tolerance)
				) {
					add(edge.at, edge.bit);
				} else if (
					previous?.at !== midpoint ||
					Math.abs(after - half) > tolerance
				) {
					flush();
					midpoint = undefined;
				}
			}
			if (midpoint === undefined && rows.length < maxRows) {
				// With no boundary transition between them, edges one bit apart
				// can both be midpoints. A half-bit-only stream is ambiguous.
				if (previous && oneBit) {
					add(previous.at, previous.bit);
					if (rows.length < maxRows) add(edge.at, edge.bit);
				} else if (!previous && firstEdgeIsMidpoint) {
					add(edge.at, edge.bit);
				}
			}
			previous = edge;
		}
		if (rows.length < maxRows) flush();
		if (rows.length >= maxRows) break;
	}
	return rows;
}

function* lowPulses(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
) {
	let falling = -1;
	for (const edge of edges(samples, start, end, threshold)) {
		if (!edge.bit) falling = edge.at;
		else if (falling >= 0) yield { start: falling, end: edge.at };
	}
	// An incomplete low is not a pulse, but must still terminate the last slot.
	if (falling >= 0 && !logic(samples, end - 1, threshold))
		yield { start: falling, end };
}

export function decodeOneWire(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
	us: number,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	if (!Number.isFinite(us) || us <= 0 || us > 1) return rows;
	for (const run of finiteRuns(samples, start, end)) {
		let resetEnd: number | undefined;
		let active = false;
		let bitCount = 0;
		let byte = 0;
		let byteStart = 0;
		let slot: { start: number; end: number } | undefined;
		function closeSlot(until: number) {
			if (!slot || rows.length >= maxRows) return;
			const slotEnd = Math.max(slot.end + 1, slot.start + Math.ceil(60 / us));
			if (slotEnd > until) {
				active = false;
				return;
			}
			if (!bitCount) byteStart = slot.start;
			byte |= Number((slot.end - slot.start) * us < 15) << bitCount;
			if (++bitCount === 8) {
				rows.push({
					start: byteStart,
					end: slotEnd,
					kind: "Byte",
					detail: hex(byte),
				});
				bitCount = byte = 0;
			}
		}
		function missingPresence(until: number) {
			if (resetEnd === undefined || rows.length >= maxRows) return;
			const deadline = resetEnd + Math.floor(60 / us) + 1;
			if (until < deadline) return;
			rows.push({
				start: resetEnd,
				end: deadline,
				kind: "Presence missing",
				detail: "No low within 60 µs of reset",
			});
			resetEnd = undefined;
		}
		for (const pulse of lowPulses(samples, run.start, run.end, threshold)) {
			closeSlot(pulse.start);
			slot = undefined;
			missingPresence(pulse.start);
			if (rows.length >= maxRows) return rows;
			if (pulse.end === run.end) break;
			const width = (pulse.end - pulse.start) * us;
			if (width >= 480) {
				resetEnd = pulse.end;
				active = false;
				bitCount = byte = 0;
				rows.push({ ...pulse, kind: "Reset", detail: `${rounded(width)} µs` });
			} else if (resetEnd !== undefined) {
				const delay = (pulse.start - resetEnd) * us;
				active = delay >= 15 && delay <= 60 && width >= 60 && width <= 240;
				rows.push({
					...pulse,
					kind: active ? "Presence" : "Presence timing error",
					detail: active
						? `${rounded(width)} µs`
						: `delay ${rounded(delay)} µs · width ${rounded(width)} µs`,
				});
				resetEnd = undefined;
			} else if (active && width >= 1 && width <= 120) {
				slot = pulse;
			} else {
				active = false;
			}
		}
		closeSlot(run.end);
		missingPresence(run.end);
		if (rows.length >= maxRows) break;
	}
	return rows;
}

export type LinChecksum = "classic" | "enhanced";

export function decodeLin(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
	period: number,
	dataBytes: number,
	checksum: LinChecksum,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	if (
		!Number.isFinite(period) ||
		period < 8 ||
		!Number.isInteger(dataBytes) ||
		dataBytes < 0 ||
		dataBytes > 8
	)
		return rows;
	for (const run of finiteRuns(samples, start, end)) {
		const bitAt = (at: number) => logic(samples, Math.floor(at), threshold);
		function readByte(from: number, before: number) {
			// Start and stop are checked at their centers; find the next start
			// from the preceding stop center so rounding does not skip an edge.
			let at = from;
			while (at < before && bitAt(at)) ++at;
			const finish = Math.round(at + 10 * period);
			if (at >= before || finish > run.end) return;
			let value = 0;
			for (let i = 0; i < 8; ++i) value |= bitAt(at + (i + 1.5) * period) << i;
			const stopAt = Math.floor(at + 9.5 * period);
			return {
				value,
				finish,
				stopAt,
				framed: !bitAt(at + 0.5 * period) && Boolean(bitAt(stopAt)),
			};
		}
		let consumed = run.start;
		for (const pulse of lowPulses(samples, run.start, run.end, threshold)) {
			if (rows.length >= maxRows) return rows;
			if (
				pulse.start < consumed ||
				pulse.end === run.end ||
				pulse.end - pulse.start < 13 * period - 1
			)
				continue;
			const headerEnd = Math.min(run.end, Math.ceil(pulse.start + 48 * period));
			const sync = readByte(pulse.end, headerEnd);
			if (!sync) continue;
			const report = (finish: number, detail: string) => {
				rows.push({ start: pulse.start, end: finish, kind: "LIN", detail });
				consumed = finish;
			};
			let detail = "";
			if (sync.finish - Math.round(10 * period) - pulse.end < period - 1)
				detail = "break delimiter error";
			else if (!sync.framed || sync.value !== 0x55)
				detail = "sync error (expected 0x55, 8N1)";
			if (detail) {
				report(sync.finish, detail);
				continue;
			}
			const pid = readByte(sync.stopAt, headerEnd);
			if (!pid) continue;
			const id = pid.value & 0x3f;
			const p0 = (id ^ (id >> 1) ^ (id >> 2) ^ (id >> 4)) & 1;
			const p1 = ~((id >> 1) ^ (id >> 3) ^ (id >> 4) ^ (id >> 5)) & 1;
			detail = `ID ${hex(id)}`;
			if (!pid.framed || pid.value !== (id | (p0 << 6) | (p1 << 7))) {
				report(
					pid.finish,
					`${detail} · ${pid.framed ? "PID parity error" : "PID framing error"}`,
				);
				continue;
			}
			if (dataBytes === 0) {
				report(pid.finish, `${detail} · header only`);
				continue;
			}
			const model = id === 60 || id === 61 ? "classic" : checksum;
			let sum = model === "enhanced" ? pid.value : 0;
			const responseEnd = Math.min(
				run.end,
				Math.ceil(pid.finish + 14 * (dataBytes + 1) * period),
			);
			let read = pid;
			for (let i = 0; i <= dataBytes; ++i) {
				const next = readByte(read.stopAt, responseEnd);
				if (!next) break;
				read = next;
				if (!read.framed) {
					report(read.finish, `${detail} · response framing error`);
					break;
				}
				if (i === dataBytes) {
					const valid = (sum ^ 0xff) === read.value;
					report(
						read.finish,
						`${detail} · ${model} checksum ${valid ? "OK" : `error (got ${hex(read.value)}, expected ${hex(sum ^ 0xff)})`}`,
					);
					break;
				}
				detail += ` ${hex(read.value)}`;
				sum += read.value;
				if (sum > 0xff) sum -= 0xff;
			}
		}
	}
	return rows;
}

export const CAN_MIN_SAMPLES_PER_BIT = 8;

export type CanFault = "crc" | "stuff" | "form" | "no-ack" | "unsupported";

export type CanFrame = {
	id?: number;
	extended?: boolean;
	remote?: boolean;
	dlc?: number;
	data: number[];
	faults: CanFault[];
	run: number;
};

function canSampler(
	samples: Float64Array,
	threshold: number,
	dominantHigh: boolean,
) {
	const dominant = Number(dominantHigh);
	return (at: number) => logic(samples, at, threshold) ^ dominant;
}

function readCanFrame(
	bitAt: (at: number) => number,
	sof: number,
	end: number,
	period: number,
	run: number,
	observe?: (label: string, index: number, bitNumber?: number) => void,
): Decoded | undefined {
	let boundary = sof;
	let scan = sof + 1;
	let sample = sof;
	let rawPrevious = 0;
	let previous = -1;
	let streak = 0;
	let crc = 0;
	const can: CanFrame = { data: [], faults: [], run };
	const finish = (detail: string): Decoded => ({
		start: sof,
		end: Math.round(boundary),
		kind: "CAN classic",
		detail,
		can,
	});
	const raw = () => {
		// Resynchronize near a nominal boundary on a recessive-to-dominant edge.
		const tolerance = period / 4;
		while (scan < end && scan <= boundary + tolerance) {
			const current = bitAt(scan);
			if (rawPrevious && !current && Math.abs(scan - boundary) <= tolerance)
				boundary = scan;
			rawPrevious = current;
			++scan;
		}
		if (Math.round(boundary + period) > end) return -1;
		sample = Math.floor(boundary + 0.75 * period);
		boundary += period;
		return bitAt(sample);
	};
	const stuff = () => {
		if (streak !== 5) return true;
		const bit = raw();
		if (bit < 0) return false;
		if (bit === previous) {
			can.faults.push("stuff");
			observe?.("Stuff error", sample);
			return false;
		}
		observe?.("Stuff bit", sample);
		previous = bit;
		streak = 1;
		return true;
	};
	const field = (label: string, count = 1, feed = true) => {
		let value = 0;
		for (let i = count - 1; i >= 0; --i) {
			if (!stuff()) return -1;
			const bit = raw();
			if (bit < 0) return -1;
			observe?.(label, sample, count === 1 ? undefined : i);
			streak = bit === previous ? streak + 1 : 1;
			previous = bit;
			value = (value << 1) | bit;
			if (feed) {
				const feedback = (crc >> 14) ^ bit;
				crc = ((crc << 1) & 0x7fff) ^ (feedback ? 0x4599 : 0);
			}
		}
		return value;
	};
	const tail = (label: string, bitNumber?: number) => {
		const bit = raw();
		if (bit >= 0) observe?.(label, sample, bitNumber);
		return bit;
	};
	let detail = "";
	const incomplete = () =>
		can.faults.length
			? finish(detail ? `${detail} · stuffing error` : "stuffing error")
			: undefined;

	if (field("SOF") !== 0) return;
	const base = field("ID A", 11);
	if (base < 0) return incomplete();
	const rtrOrSrr = field("RTR/SRR");
	if (rtrOrSrr < 0) return incomplete();
	const ide = field("IDE");
	if (ide < 0) return incomplete();
	can.extended = ide === 1;
	let reserved = 0;
	if (can.extended) {
		const extension = field("ID B", 18);
		if (extension < 0) return incomplete();
		can.id = (base << 18) | extension;
		reserved = rtrOrSrr ^ 1; // Extended SRR must be recessive.
		const rtr = field("RTR");
		if (rtr < 0) return incomplete();
		can.remote = rtr === 1;
	} else {
		can.id = base;
		can.remote = rtrOrSrr === 1;
	}
	const fdf = field(can.extended ? "r1" : "r0");
	if (fdf < 0) return incomplete();
	if (fdf === 1) {
		can.faults.push("unsupported");
		return finish(
			"CAN FD or invalid reserved bit; only classic frames are decoded",
		);
	}
	if (can.extended) {
		const r0 = field("r0");
		if (r0 < 0) return incomplete();
		reserved |= r0;
	}
	const dlc = field("DLC", 4);
	if (dlc < 0) return incomplete();
	can.dlc = dlc;

	detail = `${can.extended ? "Extended" : "Standard"} ID ${hex(can.id, can.extended ? 8 : 3)} · DLC ${dlc}`;
	if (can.remote) detail += " · remote request";
	else {
		if (dlc) detail += " ·";
		for (let i = 0; i < Math.min(8, dlc); ++i) {
			const byte = field(observe ? `Data ${i}` : "", 8);
			if (byte < 0) return incomplete();
			can.data.push(byte);
			detail += ` ${hex(byte)}`;
		}
	}
	const received = field("CRC", 15, false);
	if (received < 0 || !stuff()) return incomplete();

	let form = reserved === 0;
	const delimiter = tail("CRC delimiter");
	const ack = tail("ACK");
	const ackDelimiter = tail("ACK delimiter");
	if (ackDelimiter < 0) return;
	form &&= delimiter === 1 && ackDelimiter === 1;
	for (let i = 6; i >= 0; --i) {
		const bit = tail("EOF", i);
		if (bit < 0) return;
		form &&= bit === 1;
	}
	const crcOk = received === crc;
	if (!crcOk) can.faults.push("crc");
	if (ack) can.faults.push("no-ack");
	if (!form) can.faults.push("form");
	return finish(
		`${detail} · CRC ${crcOk ? "OK" : "error"} · ${ack ? "no ACK" : "ACK"}${form ? "" : " · form error"}`,
	);
}

export function decodeCan(
	samples: Float64Array,
	start: number,
	end: number,
	threshold: number,
	period: number,
	dominantHigh: boolean,
	maxRows = Infinity,
): Decoded[] {
	const rows: Decoded[] = [];
	if (!Number.isFinite(period) || period < CAN_MIN_SAMPLES_PER_BIT) return rows;
	const bitAt = canSampler(samples, threshold, dominantHigh);
	const dominant = Number(dominantHigh);
	for (const run of finiteRuns(samples, start, end)) {
		let idleStart = run.start;
		let consumed = run.start;
		for (const edge of edges(samples, run.start, run.end, threshold)) {
			if (rows.length >= maxRows) return rows;
			if (edge.bit !== dominant) {
				idleStart = edge.at;
				continue;
			}
			if (edge.at < consumed || edge.at - idleStart < 11 * period - 1) continue;
			const row = readCanFrame(bitAt, edge.at, run.end, period, run.start);
			if (!row) continue;
			rows.push(row);
			consumed = row.end;
		}
	}
	return rows;
}

export function inspectCan(
	samples: Float64Array,
	row: Decoded,
	threshold: number,
	period: number,
	dominantHigh: boolean,
): BitInspection | undefined {
	const { can } = row;
	if (
		!can ||
		!Number.isFinite(period) ||
		period < CAN_MIN_SAMPLES_PER_BIT ||
		!coversRange(samples, row.start, row.end)
	)
		return;
	const bitAt = canSampler(samples, threshold, dominantHigh);
	const bits: BitDecision[] = [];
	const parsed = readCanFrame(
		bitAt,
		row.start,
		row.end,
		period,
		can.run,
		(label, index, bit) => {
			if (label === "RTR/SRR" && can.extended !== undefined)
				label = can.extended ? "SRR" : "RTR";
			bits.push({
				label: bit === undefined ? label : `${label} bit ${bit}`,
				index,
				readings: [{ value: samples[index], logic: bitAt(index) }],
			});
		},
	);
	if (parsed?.end !== row.end) return;
	return { threshold, samplesPerBit: period, roles: ["CAN"], bits };
}
