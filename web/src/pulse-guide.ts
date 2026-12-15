import { node } from "./dom.ts";
import { compensation, missingPulse, spiBursts } from "./lesson.ts";
import type { Frame, View } from "./record.ts";

export function pulseGuide(
	replay: (frame: Frame, view?: View) => void,
	snapshot: () => View,
	select: (a: number, b: number) => void,
) {
	let recordedEdges: { first: number; second: number; us: number } | undefined;
	let activeFrame: Frame | undefined;
	const panel = node("#lesson");
	const title = node("#lesson-title");
	title.tabIndex = -1;
	const challenge = node("#lesson-challenge");
	const attenuation = node<HTMLSelectElement>("#lesson-probe");
	const simulate = node<HTMLInputElement>("#lesson-clip");
	const edge = node<HTMLButtonElement>("#lesson-edge");
	const period = node<HTMLButtonElement>("#lesson-period");
	const closeButton = node<HTMLButtonElement>("#lesson-close");
	const hint = node("#lesson-hint");
	const recordedControls = [
		edge,
		period,
		attenuation.closest("label"),
		simulate.closest("label"),
	];
	const launchers = [
		node<HTMLButtonElement>("#learn"),
		node<HTMLButtonElement>("#learn-missing"),
		node<HTMLButtonElement>("#learn-spi"),
	];
	const next = action("", openMissing);
	closeButton.before(next);
	const bench = node<HTMLButtonElement>("nav [data-mode=bench]");
	function action(label: string, handler: () => void) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = label;
		button.onclick = handler;
		return button;
	}
	function feedback(message: string, correct = false) {
		hint.textContent = message;
		hint.classList.toggle("lesson-correct", correct);
	}
	function heading(
		label: string,
		following: string,
		openNext: () => void,
		synthetic: boolean,
	) {
		title.textContent = label;
		next.textContent = following;
		next.onclick = openNext;
		for (const control of recordedControls)
			if (control) control.hidden = synthetic;
		challenge.hidden = !synthetic;
		challenge.replaceChildren();
		feedback("");
	}
	function show(frame: Frame, view?: View) {
		activeFrame = frame;
		panel.hidden = false;
		replay(frame, view);
	}
	function recorded() {
		const gate = recordedEdges ? snapshot() : undefined;
		const { frame, rails, first, second } = compensation(
			attenuation.value === "10" ? 10 : 1,
			simulate.checked,
		);
		recordedEdges = { first, second, us: frame.us };
		show(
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
		feedback(
			rails
				? `${rails} samples at the ADC rails. The flat top hides the real peak. Use a larger V/div to avoid clipping.`
				: attenuation.value === "10"
					? "The probe was ×1. Selecting ×10 multiplies reported volts by ten without changing timing. Match the physical switch."
					: "The probe was ×1. Find a rising edge, then select the next rise to measure Δt. This is a timing exercise, not absolute calibration.",
		);
	}
	function openRecorded() {
		bench.click();
		heading(
			"CH4 · 1 kHz compensation",
			"Next: missing pulse",
			openMissing,
			false,
		);
		recorded();
		title.focus();
	}
	attenuation.onchange = simulate.onchange = recorded;
	edge.onclick = () => {
		if (!recordedEdges) return;
		const { first, us } = recordedEdges;
		select(first - 1, first);
		feedback(
			`The first rising crossing is bracketed by these two samples, ${us} µs apart. Select one period to compare successive rising edges.`,
		);
	};
	period.onclick = () => {
		if (!recordedEdges) return;
		const { first, second, us } = recordedEdges;
		select(first, second);
		feedback(
			`Δt = ${Number(((second - first) * us).toFixed(1))} µs between rising samples. Change the readout factor and compare A and B. The timing should stay fixed.`,
		);
	};
	function prompt(text: string) {
		const question = document.createElement("p");
		question.textContent = text;
		challenge.replaceChildren(question);
	}
	function openMissing() {
		bench.click();
		recordedEdges = undefined;
		const { frame, choices, check } = missingPulse();
		heading("Synthetic · Missing pulse", "Next: SPI burst", openSpi, true);
		prompt(
			"CH4 should rise every 100 µs at the 1.65 V threshold. Which interval brackets the missing pulse? Drag an A/B region on the trace or choose an interval.",
		);
		function grade(region: View["region"]) {
			const { message, correct } = check(region);
			feedback(message, correct);
		}
		challenge.append(
			action("Check A/B region", () => grade(snapshot().region)),
			...choices.map((region) =>
				action(`${region.start}–${region.end} µs`, () => {
					select(region.start, region.end);
					grade(region);
				}),
			),
		);
		show(frame);
		title.focus();
	}
	const byteLabel = (bits: string) =>
		`0x${parseInt(bits, 2).toString(16).toUpperCase().padStart(2, "0")}`;
	function openSpi() {
		recordedEdges = undefined;
		const { frame, view, bursts, clockUs } = spiBursts();
		heading(
			"Synthetic · Bursty SPI",
			"Back to recorded pulse",
			openRecorded,
			true,
		);
		function question(index: number) {
			const { row, bits, samples, window } = bursts[index];
			const correct = byteLabel(bits);
			const reversed = byteLabel([...bits].reverse().join(""));
			const answers = index === 0 ? [reversed, correct] : [correct, reversed];
			prompt(
				`Burst ${index + 1} of ${bursts.length}: What byte does CH2 (MOSI) carry? In Mode 0, read the rising edges of CH1 (SCLK) while CH3 (CS) is low. Use 1.65 V and read MSB first.`,
			);
			feedback("");
			challenge.append(
				...answers.map((answer) =>
					action(answer, () => {
						select(row.start, row.end);
						feedback(
							answer === correct
								? `Correct. ${row.detail}: ${bits} on rising SCLK samples ${samples.join(", ")}. SCLK period: ${clockUs} µs (${samples[1] - samples[0]} samples at 125 ns/sample).`
								: "That reads the bits LSB first. Start at the first rising SCLK edge after CS goes low and read the most significant bit first.",
							answer === correct,
						);
					}),
				),
				action("No complete byte", () => {
					select(window.start - 1, window.end + 1);
					feedback(
						"CS stays low for eight rising SCLK edges here. Count the edges inside this selection; a high CS separates bursts.",
					);
				}),
				action("Select CS window", () => {
					select(window.start - 1, window.end + 1);
					feedback(
						`CS goes low at sample ${window.start} and high at sample ${window.end}. The selection includes an idle sample before assertion so the SPI decoder sees the boundary.`,
					);
				}),
				action(index === 0 ? "Next burst" : "First burst", () => {
					const target = 1 - index;
					question(target);
					const { start, end } = bursts[target].window;
					select(start - 1, end + 1);
					title.focus();
				}),
			);
		}
		question(0);
		show(frame, view);
		title.focus();
	}
	launchers[0].onclick = openRecorded;
	launchers[1].onclick = openMissing;
	launchers[2].onclick = openSpi;
	function close() {
		panel.hidden = true;
		activeFrame = undefined;
		recordedEdges = undefined;
		challenge.replaceChildren();
	}
	closeButton.onclick = () => {
		close();
		node("#commands").focus();
	};
	return {
		display(frame: Frame) {
			if (activeFrame && frame !== activeFrame) close();
		},
		disable(busy: boolean) {
			const fields = panel.querySelectorAll<
				HTMLButtonElement | HTMLInputElement | HTMLSelectElement
			>("button,input,select");
			for (const field of fields) field.disabled = busy;
			for (const launcher of launchers) launcher.disabled = busy;
		},
	};
}
