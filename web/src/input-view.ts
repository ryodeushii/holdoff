import type { Frame, View } from "./record.ts";
import type { Settings } from "./settings.ts";

// A channel edit is not a new acquisition. Reuse the original voltage arrays,
// never reinterpret the old interleaved ADC buffer with the new channel layout.
export function selectedInputs(
	frame: Frame,
	settings: Settings,
): Frame | undefined {
	const indices = frame.channels.flatMap((id, i) =>
		settings.channels[id - 1].enabled ? [i] : [],
	);
	if (indices.length === frame.channels.length) return frame;
	if (!indices.length) return;
	const channels = indices.map((i) => frame.channels[i]);
	const trigger =
		frame.trigger && channels.includes(frame.trigger.channel)
			? frame.trigger
			: undefined;
	return {
		name: frame.name,
		channels,
		values: indices.map((i) => frame.values[i]),
		ranges: indices.map((i) => frame.ranges[i]),
		us: frame.us,
		notes: frame.notes,
		trigger,
		triggered:
			frame.trigger && !trigger && frame.triggered ? null : frame.triggered,
		setup:
			"Previous capture · Selected inputs only · Voltage samples without raw ADC codes",
	};
}

export function selectedView(frame: Frame, view: View, visible: Frame): View {
	const { first, span, cursor, region, voltage } = view;
	return {
		first,
		span,
		cursor,
		region,
		gates: view.gates,
		math: "",
		shifts: view.shifts.map((_, i) =>
			i < visible.channels.length
				? view.shifts[frame.channels.indexOf(visible.channels[i])]
				: 0,
		),
		voltage:
			typeof voltage?.channel === "number" &&
			visible.channels.includes(voltage.channel)
				? voltage
				: undefined,
	};
}
