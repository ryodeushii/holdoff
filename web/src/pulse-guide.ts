import { node } from "./dom.ts";
import { compensation } from "./lesson.ts";
import type { Frame, View } from "./record.ts";

export function pulseGuide(
	replay: (frame: Frame, view?: View) => void,
	snapshot: () => View,
	select: (a: number, b: number) => void,
) {
	let exercise: ReturnType<typeof compensation> | undefined;
	const panel = node("#lesson");
	const fields = panel.querySelectorAll<
		HTMLButtonElement | HTMLInputElement | HTMLSelectElement
	>("button,input,select");
	const attenuation = node<HTMLSelectElement>("#lesson-probe");
	const simulate = node<HTMLInputElement>("#lesson-clip");
	const hint = node("#lesson-hint");
	function lesson() {
		const gate = exercise ? snapshot() : undefined;
		exercise = compensation(
			attenuation.value === "10" ? 10 : 1,
			simulate.checked,
		);
		const { frame, rails } = exercise;
		replay(
			frame,
			gate
				? {
						first: gate.first,
						span: gate.span,
						cursor: gate.cursor,
						region: gate.region,
						math: "",
						shifts: gate.shifts,
					}
				: undefined,
		);
		panel.hidden = false;
		hint.textContent = rails
			? `${rails} samples at the ADC rails. The flat top hides the real peak. Use a larger V/div to avoid clipping.`
			: attenuation.value === "10"
				? "The probe was ×1. Selecting ×10 multiplies reported volts by ten without changing timing. Match the physical switch."
				: "The probe was ×1. Find a rising edge, then select the next rise to measure Δt. This is a timing exercise, not absolute calibration.";
	}
	node("#learn").onclick = () => {
		node<HTMLButtonElement>("nav [data-mode=bench]").click();
		lesson();
	};
	attenuation.onchange = simulate.onchange = lesson;
	node("#lesson-edge").onclick = () => {
		if (!exercise) return;
		select(exercise.first - 1, exercise.first);
		hint.textContent = `The first rising crossing is bracketed by these two samples, ${exercise.frame.us} µs apart. Select one period to compare successive rising edges.`;
	};
	node("#lesson-period").onclick = () => {
		if (!exercise) return;
		const { first, second, frame } = exercise;
		select(first, second);
		hint.textContent = `Δt = ${Number(((second - first) * frame.us).toFixed(1))} µs between rising samples. Change the readout factor and compare A and B. The timing should stay fixed.`;
	};
	function close() {
		panel.hidden = true;
		exercise = undefined;
	}
	node("#lesson-close").onclick = close;
	return {
		display(frame: Frame) {
			if (exercise && frame !== exercise.frame) close();
		},
		disable(busy: boolean) {
			for (const field of fields) field.disabled = busy;
		},
	};
}
