import { qualitySummary } from "./capture-quality.ts";
import { edgeTiming, timingLabel } from "./edge-timing.ts";
import type { Frame, View } from "./record.ts";
import { describeMode } from "./trigger.ts";

type ChannelReading = {
	label: string;
	unit: string;
	cursor: string;
	a: string;
	b: string;
	delta: string;
};

export type PlotReadout = {
	interval: string;
	processing: string;
	channels: ChannelReading[];
	math?: string;
	overlays?: string;
};

export type PlotMetadata = {
	title: string;
	timing: string;
	details: string[];
};

// The workspace returns validated, saved display settings in the session view.
type Processing = {
	channels?: Partial<
		Record<number, { gain: number; factor: number; offset: number }>
	>;
};
const number = (value: number) => Number(value.toPrecision(6));
const withUnit = (value: string, unit: string) =>
	value === "—" ? value : `${value} ${unit}`;

export function plotMetadata(
	frame: Frame,
	view: View,
	readout: PlotReadout,
): PlotMetadata {
	const time = (samples: number) => `${number(samples * frame.us)} µs`;
	const size = frame.values[0].length;
	const scale = readout.interval.split(" · ").at(-1);
	const timing = [
		`Visible ${number(view.first * frame.us)}–${time(view.first + view.span)}`,
		scale,
		`${number(1 / frame.us)} MS/s · ${size.toLocaleString("en-US")} samples`,
	]
		.filter(Boolean)
		.join(" · ");
	const details: string[] = [];
	if (frame.triggered) {
		const trigger = frame.trigger;
		details.push(
			trigger
				? `Triggered · CH${trigger.channel} ${describeMode(frame.acquisition?.settings.mode, trigger.falling)} at ${number(trigger.level)} V · nominal T ${time(trigger.sample)}`
				: `Triggered · T ${time(Math.floor(size / 2))} (record center)`,
		);
		const edge = edgeTiming(frame);
		if (edge)
			details.push(
				`Nearest recorded crossing ${time(edge.sample)} · edge − T ${timingLabel(edge.offsetUs)} · sample interval ${timingLabel(frame.us)}`,
			);
	} else if (frame.triggered === false) details.push("Auto · untriggered");
	if (frame.setup) details.push(frame.setup);
	if (frame.raw) {
		details.push(
			`Recorded inputs · ${view.region ? "selection" : "visible range"} · ${frame.acquisition?.profile ?? "Unverified voltage scale"} · ADC step is not accuracy`,
		);
		details.push(
			...qualitySummary(
				frame,
				view.region?.start ?? view.first,
				view.region?.end ?? view.first + view.span,
			),
		);
	}
	if (readout.processing) details.push(`Display: ${readout.processing}`);
	if (readout.math) details.push(`Math: ${readout.math}`);
	if (readout.overlays) details.push(readout.overlays);
	details.push(`Time cursor ${time(view.cursor)}`);
	if (view.region) {
		const { start, end } = view.region;
		const count = end - start;
		const hz = 1e6 / (count * frame.us);
		const rate =
			hz >= 1e6
				? `${number(hz / 1e6)} MHz`
				: hz >= 1e3
					? `${number(hz / 1e3)} kHz`
					: `${number(hz)} Hz`;
		details.push(
			`A ${time(start)} · B ${time(end)} · Δt ${time(count)} · 1/Δt ${rate} · ${count} samples`,
		);
	}

	const processing = view.processing as Processing | undefined;
	for (const [i, reading] of readout.channels.entries()) {
		const { label, unit, cursor, a, b, delta } = reading;
		const channel = frame.channels[i];
		const transform = processing?.channels?.[channel];
		const factor = transform?.factor ?? 1;
		const gain = transform?.gain ?? 1;
		const row = [label];
		if (channel)
			row.push(
				`${number((frame.ranges[i] * Math.abs(factor)) / gain)} ${unit}/div`,
			);
		row.push(`Cursor ${withUnit(cursor, unit)}`);
		if (view.region)
			row.push(
				`A ${withUnit(a, unit)}`,
				`B ${withUnit(b, unit)}`,
				`B − A ${withUnit(delta, unit)}`,
			);
		if (transform && (factor !== 1 || transform.offset || unit !== "V")) {
			const offset = transform.offset
				? `, offset ${number(transform.offset)} ${unit}`
				: "";
			row.push(`Calibration ${number(factor)} ${unit}/V${offset}`);
		}
		details.push(row.join(" · "));
	}
	if (view.voltage) {
		const { channel, y1, y2 } = view.voltage;
		const unit =
			readout.channels[
				channel === "M"
					? frame.channels.length
					: frame.channels.indexOf(channel)
			]?.unit ?? "V";
		details.push(
			`${channel === "M" ? "M" : `CH${channel}`} · Y1 ${number(y1)} ${unit} · Y2 ${number(y2)} ${unit} · Δ ${number(Math.abs(y2 - y1))} ${unit}`,
		);
	}
	return { title: frame.name, timing, details };
}
