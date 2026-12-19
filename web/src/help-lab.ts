import { type ChannelQuality, qualityLimits } from "./capture-quality.ts";
import type { LabUnavailableReason } from "./lab-data.ts";

export const qualityMethod = [
	"These checks use the original samples in this gate. They flag measurement risks, not pass/fail limits or accuracy bounds.",
	"Codes 0 and 255 flag possible clipping. Codes 1 and 254 flag operation near the ADC rail. Clipping elsewhere in the signal chain may leave no rail hits.",
	`Fewer than ${qualityLimits.minimumCodeSpan} ADC steps limit swing measurements: a one-code error changes a 16-step swing by about 6%. The code span reports observed steps, not effective ADC bits.`,
	"The voltage per code includes probe scaling and the recorded fit, if applied. A two-point fit corrects gain and offset only. It does not establish accuracy, bandwidth, or timing.",
	`The noise indicator estimates typical deviation from a straight line through neighboring samples. It needs ${qualityLimits.minimumTriplets} valid triplets. Gaps interrupt triplets.`,
	`High noise is flagged when that estimate reaches ${qualityLimits.noiseFraction * 100}% of the 5th–95th percentile swing and at least one ADC step, if known. Fast signal changes can also raise the estimate.`,
	"Timing uses the recorded sample interval and interpolated crossings. Interpolation does not improve the sample rate or correct channel and probe skew.",
];

export function qualityAdvice({
	valid,
	rails,
	codeSpan,
	lowResolution,
	noise,
	excessNoise,
	missing,
}: ChannelQuality) {
	if (!valid) return "Move the gate to an interval with captured samples.";
	const advice = [];
	if (rails)
		advice.push(
			"Increase V/div or adjust the input offset, then capture again. Check amplitude and edge readings after recapture.",
		);
	else if (rails === undefined)
		advice.push(
			"Clipping and ADC resolution cannot be checked without raw codes.",
		);
	if (lowResolution && !rails)
		advice.push(
			codeSpan === 0
				? "The signal stayed at one code. To measure a swing, gate the transition or use a smaller V/div without clipping."
				: "Use a smaller V/div without clipping, or widen the gate to include both levels.",
		);
	if (excessNoise)
		advice.push(
			"Use a faster sample rate to distinguish edges from noise. To check noise alone, gate a stable level.",
		);
	else if (!noise)
		advice.push(
			"Include more uninterrupted samples to check for rapid variation.",
		);
	if (missing)
		advice.push(
			"Missing samples break pulses and cycles. Move or widen the gate to include complete events.",
		);
	return advice.join(" ");
}

export const labUnavailable: Record<LabUnavailableReason, string> = {
	input: "This input has no captured samples. Select a captured input.",
	samples:
		"The gate has fewer than four valid samples on this input. Widen it or move it past gaps.",
	levels:
		"The estimated low and high levels are too close. Raw captures need a swing greater than ¼ division. Include both levels or use a smaller V/div.",
	rise: "The gate has no complete 10–90% rise lasting at least one sample interval. Include the whole rise. If it is too fast to resolve, use a faster sample rate.",
	fall: "The gate has no complete 90–10% fall lasting at least one sample interval. Include the whole fall. If it is too fast to resolve, use a faster sample rate.",
	"high-pulse":
		"The gate has no uninterrupted rise-to-fall pulse at least two sample intervals wide. Include both edges of a high pulse. For narrow pulses, use a faster sample rate.",
	"low-pulse":
		"The gate has no uninterrupted fall-to-rise pulse at least two sample intervals wide. Include both edges of a low pulse. For narrow pulses, use a faster sample rate.",
	cycle:
		"The gate has no complete rising-to-rising cycle. Widen it to include rise, fall, and the next rise without a gap. Each pulse width must span at least two sample intervals.",
	"two-periods":
		"Period jitter needs at least two complete rising-to-rising cycles in this gate. Widen the gate to include both. Separate frames cannot supply the missing cycles.",
	"adjacent-periods":
		"Cycle-to-cycle jitter needs two complete cycles that share a rising edge. Include three successive rising edges, with complete high and low pulses and no gaps.",
	"high-settling":
		"No complete high pulse settled within 2% of the estimated high level for three consecutive samples. Include a high pulse with a settled plateau.",
	"low-settling":
		"No complete low pulse settled within 2% of the estimated low level for three consecutive samples. Include a low pulse with a settled plateau.",
	reference:
		"No reference is selected. Choose another captured input under Phase/delay reference. If none is listed, open or record a capture with both inputs.",
	"reference-samples":
		"The gate has fewer than four valid samples on the reference. Widen it or move it past gaps.",
	"reference-levels":
		"The reference has no resolvable low and high levels in this gate. Include more of both levels or choose another captured reference.",
	"reference-edges":
		"One or both inputs have no complete rising transition in the gate. Include a complete rise on each input without gaps.",
	"reference-cycles":
		"One or both inputs have no complete rising-to-rising cycle. Widen the gate to include multiple complete cycles on both inputs. For delay only, you can gate one corresponding rise on each input.",
	"reference-periods":
		"The input and reference periods are not stable and similar enough to pair. Check that they share a repetition rate and gate a stable interval. For delay only, you can gate one corresponding rise on each input.",
	"isolated-pair":
		"The two rises do not form an uninterrupted pair on the shared timebase. Gate corresponding rising edges with no missing samples between them.",
	"periodic-pairs":
		"The gate needs at least two unambiguous rising-edge pairs with consistent offsets of less than half a cycle. Widen the gate or choose a stable interval shared by both inputs.",
};

const eventsTab =
	"Find conditions in recorded samples or stop a live acquisition on a software match. This does not change the hardware trigger.";

const hysteresisHelp =
	"Set the voltage margin on each side of the threshold. Inside this band the previous state holds. Zero uses a single threshold.";
const byId: Record<string, string> = {
	"event-toggle": eventsTab,
	"event-kind":
		"Choose what to look for in each raw capture, such as a pulse, a late edge, contact bounce, or a protocol byte. Matches cannot span captures.",
	"event-logic":
		"AND requires all terms at the same sample. OR matches entry into any term. This is a software check within one capture.",
	"event-logic-count":
		"Choose two to four different recorded inputs. No condition can match across a gap.",
	"event-logic-first":
		"An edge is true on its crossing sample. A level stays true until the opposite threshold is crossed.",
	"event-hysteresis": hysteresisHelp,
	"event-other-hysteresis": hysteresisHelp,
	"event-third-hysteresis": hysteresisHelp,
	"event-guard-hysteresis": hysteresisHelp,
	"event-channel":
		"Choose the captured channel to test. For a timed sequence, this channel supplies the first edge; for analog settling, it is the response being measured.",
	"event-direction":
		"Choose rising steps, falling steps, or both. For contact bounce, wiring determines which direction counts as a press.",
	"event-wiring":
		"Active low means a press pulls the voltage low. Active high means a press drives it high.",
	"event-contact-low":
		"Voltage at or below which the contact becomes low. Between the two thresholds, the previous state holds.",
	"event-contact-high":
		"Voltage at or above which the contact becomes high. Keep it above the low threshold to avoid counting noise as extra edges.",
	"event-source":
		"Time the step from the measured input or from a simultaneously captured reference, such as the drive signal.",
	"event-step":
		"Voltage crossing on the start input that begins the settling measurement.",
	"event-estimate":
		"Use one known final voltage or estimate it from the final samples of each step. An estimated tail must fit inside the tolerance band.",
	"event-tail":
		"Length of the final interval to average for the target, in µs. Choose a tail long enough to show a stable level within the step.",
	"event-target":
		"Expected final voltage for every step. The tolerance band is centered on this value.",
	"event-unit":
		"Use an absolute voltage tolerance or a percentage of the change from the sample before the step to its target.",
	"event-band":
		"Maximum allowed deviation on either side of the final target, in volts or percent of the step.",
	"event-strict":
		"Stable window accepts the first sustained entry and reports later excursions. To end of step requires the final entry to hold through the end of the step.",
	"event-contact-hold":
		"How long the contact must stay in the new state to confirm it, in µs. Bounce time ends at the final entry, not at confirmation.",
	"event-step-hold":
		"How long the signal must stay in the tolerance band to confirm entry, in µs. This check does not add to the measured settling time.",
	"event-glitch":
		"Ignore fully observed pulses shorter than this many µs. Set zero to keep all resolved pulses.",
	"event-reversals":
		"Most extra edges allowed after the initial contact edge. Returning to the old state and then re-entering the new one counts as two edges.",
	"event-break-limit":
		"Longest allowed temporary return to the original contact state, in µs.",
	"event-settle-limit":
		"Maximum time from the first contact or step crossing to the confirmed entry, in µs. The confirmation window itself is not part of this time.",
	"event-verdict":
		"Search for all confirmed events or only confirmed events that exceed a limit. Analyze history still includes incomplete observations.",
	"event-edge":
		"Choose which direction crosses the threshold. Period and jitter use consecutive crossings in this same direction.",
	"event-polarity":
		"Positive pulses go above their starting threshold; negative pulses go below it. A runt returns before reaching the other threshold.",
	"event-hold-state":
		"Choose the side of the threshold to time. High includes the threshold itself; Low is strictly below it.",
	"event-level":
		"Voltage that separates high from low. The search uses the captured voltages, not a display offset or filter.",
	"event-min-period-us":
		"Shortest acceptable time between consecutive crossings, in µs. A period equal to this limit does not match.",
	"event-max-period-us":
		"Longest acceptable time between consecutive crossings, in µs. A period equal to this limit does not match.",
	"event-max-jitter-us":
		"Match when two adjacent periods differ by more than this many µs. The estimate uses three crossings in the selected direction.",
	"event-other-channel":
		"For a timed sequence, choose the input for the following edge. For logic, choose a different channel for the second condition.",
	"event-other-edge":
		"Choose the crossing direction for the second input. A timed sequence requires this edge to follow the first one.",
	"event-other-state":
		"Required state of the second input at the sample where the first edge is detected. High includes its threshold voltage.",
	"event-other-level":
		"Voltage that defines the second input’s edge or qualifying level, independently of the first input’s threshold.",
	"event-width-comparison":
		"Longer and shorter comparisons exclude equality. A width range includes both endpoints.",
	"event-width-us":
		"Compare the time spent on the active side of the threshold with this value in µs. Both pulse edges must be captured.",
	"event-min-width-us": "Shortest pulse to match, in µs, including equality.",
	"event-max-width-us": "Longest pulse to match, in µs, including equality.",
	"event-sequence-length":
		"Match A followed by B, or require C after B as well. Choose a separate delay range for each pair.",
	"event-min-us":
		"Shortest allowed delay from A to B, in µs, including equality. B must still be later than A when the minimum is zero.",
	"event-max-us":
		"Longest allowed delay from A to B, in µs, including equality. Missing samples interrupt the sequence.",
	"event-third-channel": "Choose the captured input for edge C.",
	"event-third-edge": "Choose the threshold crossing direction for edge C.",
	"event-third-level": "Threshold voltage for edge C, independent of A and B.",
	"event-third-min-us":
		"Shortest allowed delay from B to C, in µs, including equality. C must still be later than B when the minimum is zero.",
	"event-third-max-us":
		"Longest allowed delay from B to C, in µs, including equality. Missing samples interrupt the sequence.",
	"event-holdoff-us":
		"Minimum time from the final sample of an accepted match to the start of the next. A start exactly at this limit is allowed. Gaps and capture boundaries reset holdoff. Set zero to turn it off.",
	"event-guard-state":
		"Optionally require a voltage level at the sample that completes the match. A timed sequence checks B for two edges or C for three edges.",
	"event-guard-channel":
		"Choose the captured input to check at the final edge.",
	"event-guard-level":
		"Voltage threshold for the guard input. High means at or above this voltage; Low means below it.",
	"event-window-direction":
		"Match the first sample inside the voltage window on entry, or the first outside sample on exit. Both voltage limits are inside the window.",
	"event-low":
		"Bottom of the voltage window. For a runt, this is where a positive pulse starts or the level a negative pulse must reach to count as full.",
	"event-high":
		"Top of the voltage window. For a runt, this is where a negative pulse starts or the level a positive pulse must reach to count as full.",
	"event-timeout-us":
		"Minimum uninterrupted time on the selected side of the threshold, in µs. Missing samples restart the timer.",
	"event-protocol":
		"Choose how to decode the physical inputs before matching. Protocol matches cannot join bytes or faults across captures.",
	"event-protocol-uart-match":
		"Find an exact byte or a break: a falling edge followed by more than 10 bit times low.",
	"event-protocol-i2c-match":
		"Find a byte, a rejected address, or a rejected write-data byte. The controller’s normal NACK at the end of a read does not match.",
	"event-protocol-can-fault":
		"Find a Classic CAN frame by ID or payload, or select a specific decode fault or any fault. CAN FD payloads are not decoded.",
	"event-protocol-can-format":
		"Distinguish standard 11-bit IDs from extended 29-bit IDs, even when their numeric values are equal.",
	"event-protocol-can-id":
		"Enter a hexadecimal CAN identifier, such as 123 or 0x123. Leave blank to ignore the ID.",
	"event-protocol-can-byte":
		"Enter one hexadecimal payload byte from 00 to FF. Leave blank to ignore the payload.",
	"event-protocol-can-index":
		"Optionally require the byte value at index 0 through 7, starting with the first payload byte at index 0.",
	"event-protocol-can-bitrate":
		"Enter the nominal bit rate in bits per second. Events needs at least eight captured samples per bit.",
	"event-protocol-can-polarity":
		"Choose whether a dominant bit (logical zero) is below the threshold or at or above it.",
	"event-protocol-byte":
		"Enter one hexadecimal byte, such as A5 or 0xA5. For an I²C address match, include the R/W bit in the byte.",
	"event-protocol-threshold":
		"One logic decision voltage for all selected bus lines. Samples at or above it are high.",
	"event-protocol-first":
		"Assign the physical input for UART RX, SPI SCLK, I²C SCL, or the sampled Classic CAN signal.",
	"event-protocol-second":
		"Assign the physical input carrying the selected SPI data line or the I²C SDA signal.",
	"event-protocol-baud":
		"Enter the UART bit rate in bits per second. Use non-inverted 8N1 with at least four captured samples per bit.",
	"event-protocol-spi-role":
		"Identify whether the selected data input carries controller-to-device (MOSI) or device-to-controller (MISO) data.",
	"event-protocol-spi-mode":
		"Match your bus’s clock idle level (CPOL) and sampling edge (CPHA), or the decoder can read the wrong byte.",
	"event-protocol-spi-order":
		"Choose whether the most or least significant bit arrives first. This controls how the sampled bits form a byte.",
	"event-protocol-cs":
		"Use chip select to mark the start of each SPI transfer. Without it, byte alignment starts at the first qualifying clock edge after a gap or capture boundary.",
	"event-protocol-cs-polarity":
		"Choose the chip-select level that marks an active SPI transfer. Inactive intervals are not decoded.",
	"event-protocol-i2c-field":
		"Search data bytes or the address byte including R/W. For example, enter A1 to match a read from 7-bit address 0x50.",
	"event-prev":
		"Search backward through retained captures and select the matching samples. Press again to cancel a search in progress.",
	"event-next":
		"Search forward through retained captures and select the matching samples. Press again to cancel a search in progress.",
	"event-arm":
		"Check incoming captures and stop at the first software match without creating a recording. Events between captures can be missed.",
	"capture-count":
		"Number of matches to collect, from 1 to 128. Multiple matches in one frame count separately.",
	"capture-before":
		"Number of whole frames to keep before each matching frame. Buffering starts when you arm, so early events may have less context.",
	"capture-after":
		"Number of whole frames to keep after each matching frame. Overlapping context is saved once.",
	"capture-start":
		"Save matches and nearby frames to local History. After the last requested match, acquisition continues until its trailing context is saved.",
	"capture-budget":
		"Worst-case raw storage if none of the context windows overlap. It does not include recording metadata or guarantee available browser storage.",
	"transient-scan":
		"Measure all contact or step transitions in retained captures, including incomplete events and regardless of the search’s verdict filter. Press again to cancel.",
	"transient-target":
		"Copy the mean voltage of a stable waveform selection into the fixed target. Use at least two valid samples and a tolerance in volts.",
	"transient-save":
		"Download one CSV with the condition, event measurements, frame and sample references, and incomplete observations. It does not contain the raw waveforms.",
	"transient-pin":
		"Keep the current statistics visible while you characterize another capture or change settings. The comparison stays in this tab.",
	"debounce-margin":
		"Add this many µs to the longest observed bounce for each direction. The result estimates a debounce window; it does not bound future bounce.",
	"transient-dismiss":
		"Remove the held comparison without changing the current analysis or saved captures.",
	"transient-back":
		"Show the preceding group of up to 50 measured transitions.",
	"transient-list":
		"Open a transition’s source frame and select its measured interval. The evidence plot shows the raw trace and timing marks.",
	"transient-more": "Show the next group of up to 50 measured transitions.",
};

const labFields: Record<string, string> = {
	"pin-trace":
		"Raw reads the selected physical input. Display follows channel processing. Math follows the named formula slot.",
	"gate-extremum":
		"Locate the sample that produced this minimum or maximum in the current record.",
	"gate-stats-reset":
		"Clear the selected gate’s displayed-frame history without counting the current frame again.",
	"pin-metric":
		"Timing uses resolved cycles. Frequency is the reciprocal of mean period. Level statistics use finite samples in the selected trace’s own units.",
	"pin-range":
		"Save this input and the selected sample range, or the current measurement range if nothing is selected. Pin up to eight gates.",
	"gates-csv":
		"Save all pinned measurements and interval evidence from this frame, including unresolved intervals, regardless of sorting or pagination.",
	"gate-focus":
		"Select the saved range on the waveform and inspect its cycle distribution. This does not move any saved gate.",
	"gate-remove":
		"Remove this measurement, leaving samples and pinned notes unchanged.",
	"cycle-order":
		"Sort individual intervals or isolate unresolved observations. The histogram always includes all resolved cycles in this gate.",
	"cycle-link":
		"Select these original samples. Crossing interpolation can make the measured duration differ from the selected sample span.",
	"cycles-back": "Show the preceding group of observations.",
	"cycles-more": "Show the next group of observations.",
	input:
		"Choose which captured input to measure. The Lab uses original voltages, not display filters or offsets.",
	reference:
		"Choose a second captured input for phase and delay. The Lab compares rising midpoint crossings from the same capture.",
	gate: "Measurements use the selected waveform interval. Without a selection, they use the visible range with invalid boundary samples trimmed. The gate includes its start and excludes its end.",
	metric:
		"Choose which estimate to plot and summarize across up to 128 displayed frames with the same setup, inputs, and gate.",
	clear:
		"Discard accumulated frame estimates. This does not delete captures or change the current gate.",
	filter:
		"Choose whether to show extremes, IQR outliers, unresolved estimates, or all observed frames. This does not change statistics or the CSV export.",
	"mask-start":
		"Left edge of the forbidden rectangle, in µs from the start of the capture. It must precede the end time.",
	"mask-end":
		"Right edge of the forbidden rectangle, in µs from the start of the capture. The gate must cover the whole rectangle for a pass.",
	"mask-min":
		"Bottom edge of the forbidden rectangle in volts. Touching the edge counts as a failure.",
	"mask-max":
		"Top edge of the forbidden rectangle in volts. Set this above the minimum.",
	"mask-on":
		"Test the selected input against the rectangle. Any contact fails; a pass requires valid samples across the full rectangle’s time range.",
	hit: "Select a short interval around the first contact with the rectangle so you can inspect the waveform there.",
	"test-freeze":
		"Copy this input, gate, metric limits and enabled mask. Freeze again after editing. This does not start a test.",
	"test-compare":
		"Include the recorded reference, alignment, time shift and envelope or flat tolerance from Compare. Only the frozen gate is tested.",
	"test-add-limit":
		"Add the current metric and limits to the frozen gate without changing the existing checks. This clears earlier results.",
	"test-remove-limit":
		"Remove this additional check and clear earlier results. The primary checks stay frozen.",
	"test-load":
		"Read a local test definition without applying its acquisition settings or starting the scope.",
	"test-save":
		"Save the frozen checks and any included reference as a local JSON file.",
	"test-restore":
		"Load the checks saved with this recording. Choose Test history to reconstruct the results, including after an interruption.",
	"test-verify":
		"Replay the recording and compare its verdicts with those saved during acquisition. This does not start a capture.",
	"test-save-live":
		"Save live test evidence to compare with the corresponding recording later.",
	"test-load-live":
		"Load saved verdicts for comparison with the matching recording and test.",
	"test-replay":
		"Apply the frozen test to the current history, not just displayed frames. Replaces the previous log when the scan finishes.",
	"test-count":
		"Maximum frames to record, limited by 128 MiB of raw data or 32,768 frames.",
	"test-duration":
		"Maximum live acquisition time in seconds, including waits for a trigger.",
	"test-run":
		"Acquire with current scope settings and save each frame to browser History before testing it. Stop ends the test. Generator output is unchanged.",
	"test-first": "Jump to the first failed frame in the tested history.",
	"test-results":
		"Download the last test log, including unresolved frames and the reason for each verdict.",
	"scan-trend":
		"Plot the selected metric across retained frames using the same time gate. This scan does not check limits or issue a verdict.",
	check:
		"Check each retained frame against the metric limits, the enabled mask, or both. Incomplete evidence cannot pass.",
	"audit-csv":
		"Download the audit settings and a verdict with its reason for each checked frame.",
	report:
		"Download the gate estimates, unavailable reasons, capture quality, mask status, and the selected metric’s frame statistics.",
	csv: "Download gate estimates, unavailable reasons, capture quality, and all observed points for the selected statistics metric.",
};

const metrics: Record<string, string> = {
	rise: "Mean time to rise from 10% to 90% of the estimated swing, in µs.",
	fall: "Mean time to fall from 90% to 10% of the estimated swing, in µs.",
	high: "Mean duration above the midpoint of the estimated swing, in µs, for complete high pulses.",
	low: "Mean duration below the midpoint of the estimated swing, in µs, for complete low pulses.",
	duty: "Mean percentage of time high across complete rising-to-rising cycles.",
	period: "Mean time between consecutive rising midpoint crossings, in µs.",
	frequency:
		"Reciprocal of the mean period, in hertz. It uses complete cycles within the gate.",
	periodJitter:
		"Population standard deviation of complete periods in the gate, in µs.",
	cycleToCycle:
		"Largest absolute difference between adjacent periods, in µs. A sample gap breaks adjacency.",
	amplitude:
		"Estimated high level minus low level, in volts. Unlike peak-to-peak voltage, this does not use isolated extremes.",
	overshoot:
		"Largest excursion above a settled high level, as a percentage of the estimated swing.",
	undershoot:
		"Largest excursion below a settled low level, as a percentage of the estimated swing.",
	risingSlew: "The 10–90% voltage swing divided by mean rise time, in V/µs.",
	fallingSlew:
		"Signed slope in V/µs: the voltage change from 90% to 10% divided by mean fall time.",
	phase:
		"Relative phase in degrees, wrapped to ±180°. A negative angle means the selected input lags the reference.",
	delay:
		"Time from the reference’s rising midpoint crossing to the selected input’s crossing, in µs. For periodic signals, offsets beyond half a cycle are ambiguous.",
};

const switchingFields: Record<string, string> = {
	"drive-mode":
		"Set drive thresholds in volts or as percentages of the estimated drive swing in the gate. The two modes keep separate values.",
	"output-mode":
		"Set output thresholds in volts or as percentages of the estimated output swing in the gate. The two modes keep separate values.",
	"drive-low":
		"Sets the width of the noise band below the drive midpoint. An edge must clear that band before it counts.",
	"drive-mid":
		"Drive crossing used as the time reference when pairing a drive edge with an output edge.",
	"drive-high":
		"Sets the width of the noise band above the drive midpoint. An edge must clear that band before it counts.",
	"output-low":
		"Lower crossing used to time the output rise or fall. This is separate from the VIL logic limit.",
	"output-mid":
		"Output crossing used for delay and as the boundary between high and low for duty.",
	"output-high":
		"Upper crossing used to time the output rise or fall. This is separate from the VIH logic limit.",
	"drive-edge":
		"Choose which direction on the drive starts the selected delay measurement. Opposite delay reverses both selected directions.",
	"output-edge":
		"Choose the output direction to pair with the selected drive edge. Multiple candidate edges make the pair ambiguous.",
	vil: "Highest voltage that qualifies as logic low. The output must reach this value or lower before the next drive edge when low is expected.",
	vih: "Lowest voltage that qualifies as logic high. The output must reach this value or higher before the next drive edge when high is expected.",
	polarity:
		"Choose whether the output should follow or invert the drive state for the logic check. This does not change the selected delay edges.",
	maxDelayUs:
		"Upper limit in µs for median delay on the selected pair of edge directions. Leave blank to skip this check.",
	maxOppositeDelayUs:
		"Upper limit in µs for median delay on the reverse pair of edge directions. Leave blank to skip this check.",
	maxRiseUs:
		"Upper limit in µs for median output rise time between its low and high thresholds. Leave blank to skip this check.",
	maxFallUs:
		"Upper limit in µs for median output fall time between its high and low thresholds. Leave blank to skip this check.",
	minDutyPct:
		"Minimum percentage of measured time the output can spend above its midpoint. Leave blank for no lower limit.",
	maxDutyPct:
		"Maximum percentage of measured time the output can spend above its midpoint. Leave blank for no upper limit.",
};

const switchingReadings: Record<string, string> = {
	delayUs:
		"Median time from the selected drive midpoint crossing to the matching output midpoint crossing.",
	oppositeDelayUs:
		"Median delay after reversing both the selected drive and output edge directions.",
	pairs:
		"Number of unambiguous pairs used for selected delay. A delay limit needs at least two pairs.",
	riseUs:
		"Median time for the output to rise from its low threshold to its high threshold.",
	fallUs:
		"Median time for the output to fall from its high threshold to its low threshold.",
	duty: "Percentage of measured time the output is at or above its midpoint. The Lab uses complete drive cycles when available.",
	minV: "Lowest captured output voltage within the measurement gate.",
	maxV: "Highest captured output voltage within the measurement gate.",
	driveMid:
		"Actual drive midpoint in volts. In percent mode, it is calculated from this capture’s estimated drive swing.",
	outputMid:
		"Actual output midpoint in volts. In percent mode, it is calculated from this capture’s estimated output swing.",
	drivePeriodUs:
		"Median time between same-direction drive crossings in complete cycles.",
};

function lookup(table: Record<string, string>, key: string | undefined) {
	return key !== undefined && Object.hasOwn(table, key)
		? table[key]
		: undefined;
}

function controlHelp(e: HTMLElement): string | undefined {
	const { dataset, id } = e;
	if (dataset.labUnavailable) {
		return dataset.trend
			? `Unavailable in the current gate. ${dataset.labUnavailable} Select to view frame statistics.`
			: dataset.labUnavailable;
	}
	const help = lookup(byId, id) ?? lookup(labFields, dataset.lab);
	if (help) return help;
	if (dataset.trend || dataset.reading) {
		const metric = lookup(metrics, dataset.trend ?? dataset.reading);
		return metric && dataset.trend
			? `${metric} Select to view frame statistics.`
			: metric;
	}
	if (dataset.switchingField && e.closest(".switching-lab"))
		return lookup(switchingFields, dataset.switchingField);
	if (dataset.switchingReading)
		return lookup(switchingReadings, dataset.switchingReading);

	switch (e.localName) {
		case "button":
			if (dataset.pane === "lab" && e.closest("#dock"))
				return "Measure captured voltages in the waveform gate, track per-frame statistics, or check retained history against limits.";
			if (dataset.pane === "events" && e.closest("#dock")) return eventsTab;
			if (e.closest("[data-lab='evidence-rows']"))
				return "Open the source of this estimate if it is still retained. The observed frame number is not a recording index.";
			if (e.closest(".event-timeline-rows"))
				return "Open this saved frame and highlight the matching samples. Use the History slider to inspect the surrounding frames.";
			if (e.closest(".lab-audit-trend")) {
				if (dataset.min !== undefined)
					return "Open the retained frame with the lowest resolved estimate.";
				if (dataset.max !== undefined)
					return "Open the retained frame with the highest resolved estimate.";
				if (dataset.previous !== undefined)
					return "Open the previous frame flagged by the IQR outlier rule. An outlier is not necessarily a failure.";
				if (dataset.next !== undefined)
					return "Open the next frame flagged by the IQR outlier rule. An outlier is not necessarily a failure.";
				if (dataset.open !== undefined)
					return "Load the waveform for the retained frame selected on the trend.";
			}
			break;
		case "select":
			if (dataset.switchingLab === "drive")
				return "Choose the captured drive signal that starts each delay measurement.";
			if (dataset.switchingLab === "output")
				return "Choose the captured response signal for delay, rise and fall, duty, and the logic voltage checks.";
			if (e.closest("[data-lab='audit']"))
				return "Choose the metric to estimate on every retained frame. Changing the metric clears its previous limits.";
			break;
		case "input":
			if (e.matches(".lab-audit-trend input[type='range']"))
				return "Preview the estimate by retained frame number, not elapsed time. Choose Open frame to load the waveform.";
			if (e.closest(".event-timeline-search"))
				return "Filter saved markers by frame number, sample interval or event details. This does not search the waveform again.";
			if (e.closest("[data-lab='audit']")) {
				if (e.getAttribute("placeholder") === "No lower limit")
					return "Lowest acceptable value in the selected metric’s units. Equality passes; leave blank to omit the lower bound.";
				if (e.getAttribute("placeholder") === "No upper limit")
					return "Highest acceptable value in the selected metric’s units. Equality passes; leave blank to omit the upper bound.";
			}
			break;
		case "canvas":
			if (e.parentElement?.id === "transient-plot")
				return "See the raw transition with its start, settled entry, and confirmation marked. Shading shows the contact thresholds or the analog tolerance band. Scroll or pinch to zoom the time axis and drag to pan; the line above then gives the time range on show. With the plot focused, + and − zoom, Left and Right pan and 0 shows the whole transition.";
			break;
	}
	return undefined;
}

export function labHelp(e: HTMLElement): string | undefined {
	const direct = controlHelp(e);
	if (direct) return direct;
	if (e.localName === "label") {
		const control = e.querySelector<HTMLElement>(
			":scope > input, :scope > select",
		);
		return control ? controlHelp(control) : undefined;
	}
	if (e.localName === "dt") {
		const reading = e.nextElementSibling?.getAttribute(
			"data-switching-reading",
		);
		return lookup(switchingReadings, reading ?? undefined);
	}
	if (e.localName !== "summary") return undefined;
	const panel = e.parentElement;
	if (!panel) return undefined;
	switch (panel.dataset.lab) {
		case "quality":
			return "Check for clipping, limited ADC resolution, and rapid variation in the gate. See the voltage conversion and calibration recorded for each selected input.";
		case "gates":
			return "Measure independent sample ranges on the current record. Cycle counts are separate from frame statistics.";
		case "switching":
			return "Measure delays and transitions between two captured inputs and check that the output reaches its expected logic levels.";
		case "statistics":
			return "Summarize one estimate per displayed frame, not every acquired frame. Unresolved values are counted but excluded from the statistics.";
		case "mask":
			return "Define a forbidden rectangle in time and voltage. A trace that touches it fails, including contact between adjacent samples joined by a straight line.";
		case "audit":
			return "Apply the current input and time gate to every retained frame. Use a trend to inspect variation or add limits to get a verdict.";
	}
	if (panel.id === "event-capture")
		return "Collect several live matches in a local recording and keep whole frames around each one. The scope can miss activity between acquisitions.";
	if (panel.classList.contains("lab-method"))
		return "See how levels, crossings, masks, and frame statistics are estimated, including when a result cannot be resolved.";
	if (panel.classList.contains("switching-lab-help"))
		return "See which edges count, how logic levels are checked, and how much evidence a switching limit requires.";
	if (panel.classList.contains("event-timeline-settings"))
		return "See the exact software condition saved when the event recording was armed.";
	if (panel.classList.contains("event-timeline-gaps"))
		return "See where acquired frames were deliberately left out of the recording. The count does not measure activity missed between acquisitions.";
	return undefined;
}
