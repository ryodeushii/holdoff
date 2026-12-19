const byId: Record<string, string> = {
	math: "Apply quick arithmetic to recorded inputs on trace M. Use the Math panel to enter an expression or edit M2 and M3.",
	info: "Shows the active display processing and capture settings. Display processing does not overwrite recorded samples.",
	"power-voltage":
		"Choose the recorded voltage across a grounded load. The calculator multiplies this voltage by the shunt current to find power.",
	"power-high":
		"Choose the recorded voltage at the shunt's high terminal, measured relative to the common circuit reference.",
	"power-low":
		"Choose the recorded voltage at the shunt's low terminal. Use Common ground only if that terminal is at the circuit reference.",
	"power-ohms":
		"Enter the shunt resistance in ohms. For example, 100 mV across a 0.1 Ω shunt is 1 A.",
	"power-direction":
		"Set which direction through the shunt counts as positive current. Choose the direction into the load to make power delivered to it positive.",
	"power-gate":
		"The readings use original recorded voltages in the waveform selection, or the visible range if nothing is selected.",
	"power-rms":
		"Reports the root mean square of valid current samples in amperes. Current direction does not affect RMS.",
	"power-mean":
		"Averages the valid instantaneous power samples in watts. Positive and negative power can cancel.",
	"power-net":
		"Integrates signed power over time in joules. Gaps between valid samples are not bridged.",
	"power-positive":
		"Reports energy from the positive portions of the power trace, in joules.",
	"power-negative":
		"Reports energy from the negative portions of the power trace, in joules.",
	"power-coverage":
		"Shows how many samples contributed to current and power, and how many adjacent sample pairs contributed to energy.",
	"power-plot":
		"Replace M, M2 and M3 with full-record traces for current, power and cumulative energy.",
	"power-export":
		"Export voltage, current, power and energy samples from the selection or visible range. Cumulative energy starts at zero in each valid segment.",
};

const displayFields: Record<string, string> = {
	mode: "Raw uses one capture. Averaging reduces repeat-to-repeat noise, while Envelope shows the minimum and maximum across aligned, triggered captures.",
	depth:
		"Set how many consecutive triggered captures to combine for Average or Envelope, from 2 to 16.",
	persistence:
		"Keep up to 16 earlier captures as fading trails, so occasional changes remain visible. Set 0 to turn trails off.",
	layout:
		"Stacked separates traces into lanes. Overlay puts them in the same plot area for direct comparison.",
	filterType:
		"Low-pass keeps lower frequencies. High-pass removes DC and attenuates lower frequencies. Band-pass keeps a band; notch rejects it. Only displayed inputs are filtered.",
	lowerHz:
		"Lower −3 dB edge of the pass or rejection band in hertz. Keep it below the upper edge.",
	upperHz:
		"Upper −3 dB edge in hertz. Both edges must be below half the sample rate.",
	cutoffHz:
		"Set the digital filter's −3 dB frequency in hertz. The filter is bypassed at or above half the sample rate.",
	channel:
		"Choose which physical channel to edit. The settings below are stored separately for each channel.",
	deskewNs:
		"Shift the displayed trace in nanoseconds using linear interpolation. Enter a positive value to advance a late trace.",
	gain: "Magnify the trace vertically without changing sample values. At 2×, each vertical division represents half as many units.",
	invert:
		"Reverse the sign of the voltage before applying the transducer factor and offset.",
	factor:
		"Multiply the signed voltage by this number to get the display quantity before offset. For a sensor that outputs 1 V per 10 kPa, enter 10 with unit kPa.",
	offset:
		"Add this amount in display units after multiplying by the transducer factor. Use it to correct a sensor's zero reading.",
	unit: "Enter the unit shown for the converted trace, such as kPa. The transducer factor and offset set the conversion; the unit name does not.",
};

const modes: Record<string, string> = {
	fft: "Measure frequency content after removing DC. The FFT uses the waveform selection if present, otherwise the visible range.",
	noise:
		"Inspect DC, RMS, a sample histogram and power spectral density. Use a selection or the visible range. The mains and ADC checks flag possible sources, not diagnoses.",
	waterfall:
		"See how frequency content changes over the visible range. Time runs left to right, and brighter colors show larger amplitudes.",
	pwm: "Measure frequency and duty cycle from complete pulses in this record. Set which logic level counts as active.",
	manchester:
		"Recover bits from mid-bit transitions. Set the bit rate and choose whether a rising or falling transition represents 1.",
	onewire:
		"Decode standard-speed 1-Wire traffic from a reset pulse. Include the reset in the record and capture at 1 MS/s or faster.",
	lin: "Decode LIN headers and responses. Match the bit rate, response length and checksum to the bus.",
	can: "Decode Classic CAN from one trace. Set the bit rate and dominant level to match the captured signal; CAN FD is not supported.",
	uart: "Decode a non-inverted UART signal with eight data bits, no parity and one stop bit (8N1).",
	i2c: "Decode START, address, data and ACK/NACK from separate clock and data traces.",
	spi: "Decode eight-bit transfers from SCLK and at least one data line. Assign CS if captured to establish byte boundaries.",
};

// The generated fields have no identifiers; these entries follow their label order.
const analysisFields: Record<string, readonly string[]> = {
	fft: [
		"Choose the input or math trace to analyze. Peak readings use that trace's units.",
		"Taper the ends of the sample interval to reduce leakage into neighboring frequencies. Hann is a good starting point; rectangular gives narrower peaks but more leakage when cycles do not fit the interval.",
		"Set the number of samples in each waterfall time slice. More samples separate closer frequencies but make brief changes harder to see.",
	],
	uart: [
		"Choose the captured UART receive signal. It should idle high and go low at the start of a byte.",
		"Enter the UART baud rate, such as 115200. The capture needs at least four samples per bit.",
		"Set the logic threshold in RX trace units. Samples at or above it count as 1.",
	],
	i2c: [
		"Choose the I²C clock trace. The decoder reads SDA on rising SCL edges.",
		"Choose the I²C data trace, separate from SCL. Changes on SDA while SCL is high identify START and STOP conditions.",
		"Set one logic threshold for SCL and SDA, in each trace's units. Samples at or above it count as 1.",
	],
	spi: [
		"Choose the captured SPI clock. The SPI mode tells the decoder which edge to sample on.",
		"Choose the controller-to-peripheral data line. Leave it Off if only the other data line was captured.",
		"Choose the peripheral-to-controller data line. Leave it Off if only the other data line was captured.",
		"Choose the chip-select trace to establish byte boundaries. Without CS, the decoder starts on the first sampling edge after a gap, which may be mid-byte.",
		"Modes 0 and 1 idle low; 2 and 3 idle high. Modes 0 and 2 sample the first edge, and 1 and 3 sample the second.",
		"Choose which bit the device sends first in each byte: most significant (MSB) or least significant (LSB).",
		"Choose the CS level during a transfer. For active-low CS, the decoder reads clock edges while CS is low.",
		"Set one logic threshold for all assigned SPI lines, in each trace's units. Samples at or above it count as 1.",
	],
	bus: [
		"Choose the trace that carries the bus signal or pulses. Decoding uses the displayed trace values.",
		"Set the logic threshold in the selected trace's units. Samples at or above it count as 1.",
		"Enter the nominal bit rate in bits per second. The capture needs at least eight samples per bit.",
		"Choose which pulse level counts toward PWM on-time. Choose Low for a signal that is active when low.",
		"Set whether the captured CAN signal is high or low for a dominant bit (logical 0).",
		"Choose which Manchester mid-bit transition represents 1. The opposite transition represents 0.",
		"Auto uses edges one bit apart to establish Manchester alignment. Choose Mid-bit only if the first edge in the capture segment is at mid-bit.",
		"Set the number of LIN response data bytes, excluding the checksum byte. Match the length expected for the decoded frame ID.",
		"Enhanced includes the protected identifier in the LIN checksum; Classic covers only the data. Diagnostic IDs 60 and 61 always use Classic.",
	],
};

const analysisTargets: Record<string, string> = {
	".decoder-slots [data-slot=A]":
		"Edit decoder A. Both decoders use the same record, with independent channels, thresholds and protocol settings.",
	".decoder-slots [data-slot=B]":
		"Add decoder B by copying A, or edit the existing second decoder. Choose its protocol under Analysis.",
	"[data-remove-decoder]":
		"Remove decoder B from this timeline. Decoder A and the captured samples are unchanged.",
	".decoder-filters [name=source]":
		"Show only A, only B or both in the timeline and CSV. This does not change which decoder you edit.",
	".decoder-filters [name=address]":
		"Filter I²C byte rows by exact device address. Enter a decimal number or a hex value such as 0x50.",
	".decoder-filters [name=direction]":
		"Show byte rows from I²C read or write transfers. Other protocols have no I²C direction.",
	".decoder-filters [name=response]":
		"Filter by the ninth I²C bit. A write data NACK is distinct from the controller ending a read with NACK.",
	".decoder-filters button":
		"Clear text and field filters without changing either decoder.",
	"[data-prev-event]":
		"Select the previous matching event in record order, wrapping from first to last.",
	"[data-next-event]":
		"Select the next matching event, including events outside the current zoom.",
	"[data-locate-event]":
		"Select the first matching event that overlaps the selected waveform interval.",
	"[data-prev-page]":
		"Show the previous page of matching events without changing the waveform.",
	"[data-next-page]":
		"Show the next page of matching events without changing the waveform.",
	"[data-fields='search'] input":
		"Filter decoded events by text such as an ID, byte value or NACK. Every space-separated term must match; capitalization does not matter.",
	"[data-fields='search'] button":
		"Export matching events to CSV. With a selection, include events that overlap it even if they extend beyond it or are outside the current view.",
	".spi-guide > summary":
		"Check signal assignments and the estimated clock rate, sampling edge and samples per bit. This evidence does not set the SPI mode or change any settings.",
	".can-panel summary":
		"Group Classic CAN data frames in this record by ID and format. The timeline filters below do not change the groups.",
	".can-detect":
		"Try common rates against the selected trace. Apply a rate only if complete CRC-valid frames support one candidate. This changes software decoding only.",
	"[name=can-id]":
		"Enter an 11-bit or 29-bit hexadecimal identifier, with or without 0x. Blank matches any ID.",
	"[name=can-format]":
		"Distinguish standard 11-bit and extended 29-bit identifiers even when their numeric values match.",
	"[name=can-byte]":
		"Find one hexadecimal payload byte (00–FF). Select a position to restrict the match.",
	"[name=can-index]":
		"The first payload byte is index 0. Leave Any to match the byte anywhere in the data.",
	"[name=can-fault]":
		"Restrict the timeline to a specific decoder fault. A bad CRC can also mean the rate or threshold is wrong.",
	"[name=can-limit]":
		"Flag intervals longer than this many microseconds between consecutive valid frames of one ID. Nothing is inferred across gaps.",
	".can-groups button":
		"Filter the timeline to this ID and locate the frame on the waveform.",
	".spi-clock":
		"Estimates clock rate from recurring edge intervals in the visible range, omitting pauses and other rates. Sparse sampling makes the estimate less reliable.",
	".signal-acquisition":
		"Bin spacing is the distance between displayed bins; 1/T reflects the actual capture duration. A longer gate separates nearby frequencies better than a finer bin grid alone.",
	"canvas.signal-spectrum":
		"In FFT, the vertical axis shows peak amplitude in decibels relative to one trace unit; click a bin to place the active marker. In Waterfall, read time left to right and frequency bottom to top. In both, scroll or pinch to zoom the frequency axis and drag to pan. With the plot focused, + and − zoom, the arrow keys pan and 0 shows the full span.",
	".signal-spectrum-diagnostics":
		"Compares RMS inside the strongest peak's main lobe with RMS outside it. The outside reading includes distortion and leakage, not just noise.",
	"[data-noise-histogram]":
		"The bars count finite samples by trace amplitude. Missing samples do not enter any bin. DC mean and RMS use the same samples. Scroll or pinch to zoom the amplitude axis and drag to pan; the count axis follows the bins in view. With the plot focused, + and − zoom, Left and Right pan and 0 shows every bin.",
	"[data-noise-psd]":
		"One-sided power spectral density from a Hann FFT. The vertical scale shows decibels relative to one trace unit squared per hertz and follows the strongest bin in view. The plot excludes DC. Scroll or pinch to zoom the frequency axis and drag to pan. With the plot focused, + and − zoom, Left and Right pan and 0 shows the full band.",
	"[data-psd-range] select":
		"View the full sample band or jump to 0–500 Hz. Custom shows after you zoom the plot yourself. This does not change the estimates or the CSV.",
	"[data-noise-export]":
		"Export the full one-sided FFT with peak amplitude, power and amplitude density, and the intervals requested and used.",
	".signal-noise-method > summary":
		"Review the evidence thresholds, the usable capture interval and the limits of source identification.",
	".signal-noise > summary":
		"Measure RMS and band-averaged amplitude density. Use one marker for a bin, two for a band or neither for all AC bins.",
	"[name=noise-mode]":
		"Keep all AC bins or omit the estimated peak and harmonic lobes. This is not a calibrated noise floor.",
	".signal-noise button":
		"Export the full one-sided spectrum with density, analysis interval, window and frequency resolution.",
	".signal-density":
		"Density is retained RMS divided by the square root of the retained bandwidth. ENBW is the equivalent noise bandwidth of the FFT window.",
	".signal-frequency > .signal-fields select":
		"Choose whether M1 or M2 moves when you click the FFT plot or enter a target frequency.",
	".signal-frequency input":
		"Enter a target in hertz to read the nearest FFT bin. Use Up or Down to move one bin, or hold Shift to move ten.",
	".signal-frequency > .signal-fields > button":
		"Remove both frequency markers and clear the frequency difference, band power and band RMS readings.",
	".signal-zoom":
		"Zoom the frequency axis and centre it on the active marker, or on the peak when that marker is unset. Full span returns to 0 Hz through Nyquist. Zoom changes the plot only; readings and exports use every bin.",
	".signal-frequency-readings":
		"Marker readings show the nearest bin's frequency and peak amplitude. Δf is the absolute separation between M1 and M2.",
	".signal-band-power":
		"Estimates window-power corrected power and RMS between the two marker bins, including both endpoints and excluding DC. Leakage outside those bins is not counted.",
	".signal-harmonics > summary":
		"Estimate harmonics at multiples of the dominant peak, up to H10 when resolvable. dBc is the level relative to that peak, not an absolute amplitude.",
	".signal-harmonics button":
		"Export harmonic estimates for the current FFT gate, with frequencies, peak amplitudes and levels relative to H1.",
	".signal-results > button[data-event]":
		"Select this event on the waveform. Inspect sampled bits for UART, I²C, SPI and Classic CAN.",
	".signal-bits h3":
		"Inspect how this byte was decoded. Each row lists the sample time and the measured values used to decide its logic levels.",
	".signal-bits .signal-inspection-summary":
		"Shows the threshold and bit timing. Classic CAN samples at 75% of each nominal bit, UART near the center, I²C and SPI at clock edges.",
	".signal-bits button[data-sample]":
		"Select the exact sample in the waveform that the decoder used for this bit decision.",
	".signal-back":
		"Return to the inspected event in the timeline without changing the selected sample.",
	".signal-byte-range":
		"Select the whole byte again after inspecting a single sample.",
};

const mathTargets: Record<string, string> = {
	"button[data-slot]":
		"Choose which math trace to edit. Each slot keeps its own draft and applied formula.",
	"input[data-division]":
		"Set the value of one vertical grid division in the formula's result units. Leave it blank for automatic scaling.",
	"button[data-fit]":
		"Reset the selected math trace to automatic vertical scaling without changing its formula.",
	"button[data-clear-math]":
		"Turn off M, M2 and M3 and clear their drafts and manual scales. Saved formula presets are kept.",
	"select[data-math-library]":
		"Load an example or a preset saved in this browser into the draft. It does not change the plotted trace until you apply it.",
	".math-preset input":
		"Name a formula so you can reuse it later in this browser. Selecting an existing preset lets you rename or update it.",
	"button[data-math-save]":
		"Save this draft formula to the browser's library or update the selected preset without changing the plotted trace.",
	"button[data-math-forget]":
		"Delete the selected formula from this browser's library. The current draft and applied trace are kept.",
	".math-source textarea":
		"Write a formula using recorded inputs CH1–CH4, pinned references REF1–REF4, or quantities like 0.1Ω. For example, CH1 / 0.1Ω converts shunt voltage to current.",
	".math-completions > button":
		"Insert this input, reference or function at the caret. Tab inserts the first suggestion.",
	".math-preview canvas, [data-math-summary]":
		"Preview the draft across the full record, independent of the waveform selection. Gaps mark samples where the formula could not return a value.",
	".math-unit":
		"Shows the unit derived from the formula. Dividing volts by ohms, for example, gives amperes.",
	"button[data-math-apply]":
		"Replace the selected math trace with this draft. Ctrl+Enter or Command+Enter applies it from the expression field.",
	"button[data-math-remove]":
		"Turn off the selected math trace without changing the other slots or deleting any saved preset.",
	"#power-panel > summary":
		"Calculate current, power and energy from a shunt and a recorded load voltage. The readouts use original input samples, before display processing.",
};

function targetHelp(e: HTMLElement, targets: Record<string, string>) {
	for (const selector in targets) {
		if (e.matches(selector)) return targets[selector];
	}
}

export function analysisHelp(e: HTMLElement): string | undefined {
	if (e.matches("label")) {
		e = (e as HTMLLabelElement).control ?? e;
	}
	if (Object.hasOwn(byId, e.id)) return byId[e.id];
	if (e.matches("nav button[data-mode='analysis']"))
		return "Measure frequency and noise or decode up to two buses on the same record. A waveform selection sets the Noise and FFT gate and limits decoder CSV export to overlapping events.";
	if (e.matches("#dock button[data-pane='processing']"))
		return "Adjust trace layout, scaling, filtering and capture trails without overwriting the recording.";
	if (e.matches("#dock button[data-pane='expressions']"))
		return "Create up to three derived traces from recorded channels, a pinned reference or quantities with units.";
	if (e.matches(".processing-editor :is(input, select)[name]")) {
		const name = (e as HTMLInputElement | HTMLSelectElement).name;
		return Object.hasOwn(displayFields, name) ? displayFields[name] : undefined;
	}
	if (e.closest("#expressions")) return targetHelp(e, mathTargets);
	if (!e.closest("#analysis")) return;
	if (e.matches(".signal-mode select")) {
		const { value } = e as HTMLSelectElement;
		return Object.hasOwn(modes, value) ? modes[value] : undefined;
	}
	if (e.matches(".signal-field > :is(input, select)")) {
		const label = e.parentElement;
		const group = label?.parentElement?.dataset.fields;
		if (group && Object.hasOwn(analysisFields, group)) {
			let index = 0;
			for (
				let sibling = label?.previousElementSibling;
				sibling;
				sibling = sibling.previousElementSibling
			) {
				if (sibling.matches("label.signal-field")) index++;
			}
			return analysisFields[group][index];
		}
	}
	return targetHelp(e, analysisTargets);
}
