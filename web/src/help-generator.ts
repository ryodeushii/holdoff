const stopOutput =
	"Stop the generator, including a burst or sweep. If shutdown is not confirmed, unplug USB power before changing cables.";
const outputState =
	"Idle means this tab is not driving the generator. It does not confirm zero voltage or rule out output from another tab. If shutdown is unconfirmed, unplug USB power before changing cables.";

const helpById: Record<string, string> = {
	generator:
		"Open the floating generator controls. This does not start or stop output. Idle describes this tab, not measured voltage.",
	"generator-indicator": outputState,
	"generator-place":
		"Move the controls between the Generator tab and the floating remote without changing output.",
	"generator-collapse":
		"Hide or show the waveform settings while keeping the remote’s output controls visible.",
	"generator-close":
		"Hide the remote without stopping output. Use Stop output to turn the generator off.",
	"generator-state": outputState,
	"generator-stop": stopOutput,
	"output-stop": stopOutput,
	"output-summary":
		"Shows the active request, not the waveform draft or measured voltage. If output is unknown, unplug USB power before changing cables.",
	"generator-mode":
		"Continuous repeats until stopped. Finite burst sends a set number of cycles and can capture a direct loopback.",
	shape:
		"Choose a waveform shape. Arbitrary repeats a 4,096-sample table that you prepare in the editor.",
	frequency:
		"Set the repeat rate in the selected unit. For Arbitrary, one repeat plays the entire table, even if it contains several signal cycles.",
	"frequency-unit":
		"Change how the frequency is entered and displayed without changing its value in hertz.",
	"frequency-limits":
		"These are the overall limits in whole hertz. Arbitrary tables and very short waveform segments can restrict the maximum frequency.",
	"frequency-mapped":
		"Shows the requested frequency in whole hertz and the time for one repeat.",
	amplitude:
		"Set the requested difference between the highest and lowest voltage. For example, 2 Vpp at zero offset requests −1 V to +1 V.",
	offset:
		"Move both requested peaks up or down by this voltage without changing their separation.",
	"voltage-limits":
		"The ±3.5 V limit applies to requested peaks, not the physical output. Actual peaks can be higher.",
	"generator-duty":
		"Set the percentage of each square-wave period spent high, from 1% to 99% in whole steps.",
	"generator-pulse-width":
		"Set how long each square-wave pulse stays high, in microseconds. The app rounds this to a whole percent of the period.",
	"generator-pulse-hint":
		"The effective pulse width depends on frequency and whole-percent duty. Changing the frequency changes the width at the same duty.",
	"generator-symmetry":
		"Set the percentage of the triangle period spent rising. The rest of the period is the fall.",
	"generator-phase":
		"Advance the starting point within a cycle by this many degrees. A 90° advance starts one quarter of a cycle later in the waveform.",
	"generator-steps":
		"Set the number of flat voltage levels in each rising staircase cycle, from 2 to 64.",
	cycles:
		"Set how many whole repeats to send. Burst duration is cycle count divided by frequency, excluding setup and shutdown.",
	"generator-cycle-limit":
		"The maximum depends on frequency and is capped at 65,535 cycles or 250 ms, whichever is shorter. Loopback needs a longer minimum to capture the burst.",
	loopback:
		"Output only uses no scope input. A loopback burst requires a direct BNC cable from generator OUT to the selected input with no other circuit attached.",
	wired:
		"Confirm the direct OUT-to-input BNC connection only after disconnecting any other circuit from that input. Changing the draft clears this confirmation.",
	"external-info":
		"The preview does not bound the actual output voltage. Stop output before closing the browser tab.",
	"generator-offline":
		"You can prepare and preview a waveform without a hardware connection. Preview does not energize the output.",
	"generator-hint":
		"Explains why the draft cannot be sent or whether it differs from the active request.",
	"generator-action":
		"Start or replace live output, or send one finite burst. The preview is not a voltage guarantee.",
	"generator-reset":
		"Restore the draft to a 1 kHz sine at 1 Vpp and zero offset. Active output is unchanged.",
	"wave-plot":
		"Shows the ideal draft, centered at zero volts. Actual output can exceed the requested peaks.",
	"wave-scale":
		"Shows the number of waveform repeats drawn and the voltage range around zero. Arbitrary shows one table and its wrap.",
	"wave-summary":
		"Shows the requested low and high levels and, for a burst, the nominal duration. These are not measurements.",
	"preset-list":
		"Choose a saved generator draft from this browser’s local storage.",
	"preset-name": "Name this draft before saving it in this browser.",
	"preset-load":
		"Replace the draft with the selected preset without starting or changing output.",
	"preset-remove":
		"Delete the selected local preset without changing the current draft or active output.",
	"preset-save":
		"Store the current draft with a new name. This does not save a capture or change output.",
	"preset-status":
		"Shows whether the preset was saved, loaded or removed, or why that operation failed.",
	request:
		"Shows the waveform settings that were requested for this loopback capture, regardless of the current draft.",
	ideal:
		"Overlay the requested waveform on the loopback capture after aligning them. The alignment does not measure absolute phase or trigger delay.",
	difference:
		"Show the measured loopback voltage minus the aligned ideal voltage at each sample.",
	errors:
		"RMS error measures the remaining mismatch after alignment. Phase drift is not absolute phase, and sine THD here uses only harmonics 2–5.",
	"sweep-start-hz":
		"Set the first frequency in whole hertz. Set it above the end value to sweep downward.",
	"sweep-end-hz":
		"Set the last frequency in whole hertz, included in the sweep.",
	"sweep-count":
		"Set the number of generated frequencies, including both endpoints. In list mode, the list sets the count.",
	"sweep-spacing":
		"Linear steps use equal frequency gaps and logarithmic steps use equal ratios before rounding. List mode keeps your frequencies and uses the selected chart axis.",
	"sweep-dwell":
		"Wait this many milliseconds after output starts at each step, before capture if enabled. Transfers and capture add time.",
	"sweep-measurement":
		"Output only and gain/phase use a sine. Square switching uses two DC-coupled inputs to check edge timing and logic levels.",
	"sweep-steps":
		"Enter distinct whole-hertz frequencies in increasing or decreasing order. Separate entries with spaces or commas, without thousands separators.",
	"sweep-reference":
		"Choose the input that measures the drive signal. The sweep captures it alongside a different response input.",
	"sweep-response":
		"Choose the input that measures the circuit’s return or output. The reference input must be a different channel.",
	"sweep-cycles":
		"Set the minimum number of cycles each measured capture spans after settling. This is not the number of cycles sent.",
	"sweep-preview":
		"The dwell estimate adds all settling waits. It excludes transfers and any time spent capturing.",
	"sweep-limits":
		"Shows which frequency range or input setup applies to the selected measurement mode.",
	"sweep-validation":
		"Explains which sweep setting prevents the current plan from running.",
	"sweep-availability":
		"A sweep needs a valid continuous draft of the right shape, no acquisition in progress, and output off.",
	"sweep-warning":
		"A sweep drives the physical output at every point. Check the connected circuit’s limits because actual peaks can exceed the draft.",
	"sweep-start":
		"Turn on output at each planned frequency using the draft’s waveform levels. Use Stop output to cancel.",
	"sweep-open":
		"Review a saved sweep without changing the draft or turning on output.",
	"sweep-status":
		"Reports sweep progress or the outcome, including how many points had issues.",
	"sweep-progress":
		"Counts finished points, including points with measurement issues.",
	"sweep-current":
		"Shows the last completed frequency and how many planned points have finished.",
	"sweep-chart-note":
		"Gaps mark missing results or phase wraps. A connecting line does not imply a measurement between points.",
	"sweep-gain":
		"Shows response amplitude divided by reference amplitude, in decibels. Drag to move the nearest cursor, or hold Shift to move A. Scroll or pinch to zoom the frequency axis of both charts; the gain scale follows the points in view. Once zoomed, drag a cursor line to move it, drag elsewhere to pan and click to move the nearest cursor. With the chart focused, + and − zoom, Left and Right pan and 0 shows the full sweep.",
	"sweep-phase":
		"Shows response phase minus reference phase, wrapped to ±180°. Drag to move the nearest cursor, or hold Shift to move A. Scroll or pinch to zoom the frequency axis of both charts. Once zoomed, drag a cursor line to move it, drag elsewhere to pan and click to move the nearest cursor. With the chart focused, + and − zoom, Left and Right pan and 0 shows the full sweep.",
	"baseline-open":
		"Load a saved two-input sine sweep from a direct connection. Correction needs matching channels, levels, frequencies, input settings and timebase.",
	"baseline-clear":
		"Discard the baseline and return to the raw gain and phase results.",
	"response-view":
		"Corrected subtracts the matching baseline gain and phase. It does not change the raw captures or the saved sweep JSON.",
	"baseline-status":
		"Reports how many points matched the baseline. Unmatched points have no corrected result.",
	"cursor-a":
		"Choose a valid passband point as the gain reference for the −3 dB estimate.",
	"cursor-b":
		"Pick another measured frequency to compare its gain and phase with cursor A.",
	"reading-a":
		"Shows gain and phase at A in the selected raw or corrected view, or the issue that makes them unavailable.",
	"reading-b":
		"Shows gain and phase at B in the selected raw or corrected view, or the issue that makes them unavailable.",
	"response-delta":
		"Shows B minus A in hertz, decibels and wrapped phase degrees. Gain and phase differences need valid results at both points.",
	"response-cutoff":
		"Estimates where gain drops 3 dB below A by interpolating between adjacent valid points. It does not estimate across gaps or beyond the sweep.",
	"sweep-save":
		"Save raw sweep results and available capture evidence as JSON. Baseline correction is not written into the file.",
	"sweep-export":
		"Export a table for spreadsheet analysis. In the corrected view, the CSV includes both corrected and raw gain and phase.",
	"sweep-inspect-hint":
		"Select a measured frequency to review its stored time trace and measurement settings without turning on output.",
	"sweep-evidence-title":
		"Shows which frequency the stored capture or repeat belongs to.",
	"sweep-repeat":
		"Turn on output at this frequency after confirmation. The repeat uses the current draft levels and input settings and keeps the original result.",
	"sweep-trial":
		"Inspect the original capture or any repeat at this frequency. Excluded trials retain their traces but do not enter the statistics.",
	"sweep-trials-export":
		"Export individual raw trials, exclusions and per-frequency statistics across the sweep, without baseline correction.",
	"sweep-trial-stats":
		"Population standard deviation describes the included captures, not absolute accuracy. Phase uses circular statistics so +179° and −179° are close together.",
	"sweep-evidence-summary":
		"Shows the requested stimulus and available measurements for the selected capture. Requested Vpp and offset are not measured levels.",
	"sweep-evidence-issue":
		"Explains why this capture was flagged or could not produce a reliable result.",
	"sweep-fit-window":
		"Show only the samples used in the fit. Turn this off to see the full usable record, including any shaded samples outside the fit.",
	"sweep-evidence-window":
		"Shows nominal sample spacing, usable or fitted sample counts, and whether acquisition triggered or timed out in Auto.",
	"sweep-evidence-reference":
		"Shows the reference channel’s saved range, coupling and probe factor for this capture.",
	"sweep-evidence-response":
		"Shows the response channel’s saved range, coupling and probe factor for this capture.",
	"sweep-traces":
		"Shows both inputs on the same nominal time axis as raw ADC codes, not volts. Scroll or pinch to zoom the time axis and drag to pan. With the plot focused, + and − zoom, Left and Right pan and 0 shows every sample.",
};

const arbHelp: Record<string, string> = {
	"uart-bytes":
		"Use space-separated hexadecimal bytes. Each takes ten bit times plus two idle bits shared by the table.",
	"uart-bits":
		"Multiply by table frequency to get baud. For 115200 baud use 48 bit times at 2400 Hz.",
	"uart-stop":
		"Drive the last stop bit low to test framing error detection. Earlier bytes keep valid stops.",
	slots: "Each slot normally contains one high half followed by one low half.",
	"pulse-index":
		"Count from 1 at the start of the repeating table, before any phase adjustment.",
	fault:
		"Modify one slot per table. Choose Clean for a control capture without a fault.",
	source:
		"Build a repeating table from a recipe, a CSV file or a stopped capture. Inspecting a source does not replace the draft table.",
	expression:
		"Here x runs from zero to just below one over the whole table. For example, sin(2*pi*x) makes one sine cycle per repeat.",
	seed: "Use the same whole-number seed to recreate the same repeating noise pattern.",
	tones:
		"Use one tone per line: whole cycles per table, relative amplitude, then phase in degrees. Normalization sets the combined table’s voltage span.",
	mode: "AM changes the carrier’s amplitude. FM changes its instantaneous frequency.",
	depth:
		"Set the amount of amplitude modulation in percent. Zero leaves the carrier amplitude unchanged.",
	deviation:
		"Set the peak FM shift in cycles per table, not hertz. Multiply by the table repeat rate to convert it to hertz.",
	carrier:
		"Set how many carrier cycles fit in one table. For example, 12 cycles at 1 kHz table repeat gives a 12 kHz carrier.",
	"mod-cycles": "Set how many modulation cycles fit in one table repeat.",
	sweep:
		"Linear changes the chirp frequency at a constant rate. Logarithmic changes it by a constant ratio over equal times and needs positive endpoints.",
	"chirp-start":
		"Set the instantaneous frequency at the start of the chirp in cycles per table. Multiply by the table repeat rate to get hertz.",
	"chirp-end":
		"Set the instantaneous frequency at the end of the chirp in cycles per table. Use a lower value than the start for a descending chirp.",
	file: "Load a scope CSV export or a file with one numeric sample per line and no header. The file is read locally.",
	"csv-channel":
		"Choose one channel from the scope CSV as the waveform source.",
	"read-capture":
		"Read samples from the stopped scope view. Read again if the capture or selected range changes.",
	"capture-channel":
		"Choose the captured input to use as the source for this table.",
	count:
		"Shows the number of source samples before conversion to the hardware table.",
	levels:
		"Shows the source extrema before resampling or normalization. They do not set the generator’s output voltage.",
	resampling:
		"The table has 4,096 samples. Linear resampling can change the extrema if the source has a different sample count.",
	wrap: "Shows the source’s last and first samples. A large difference can create a sharp transition when the table repeats.",
	"source-period":
		"Set the generator to this repeat rate to match the recorded source duration. The editor does not set it automatically.",
	"original-hz":
		"Estimates the original signal frequency and the number of cycles in the source region, when resolved.",
	"replay-hz":
		"The generator frequency counts whole table repeats per second, not individual cycles inside the table.",
	"signal-hz":
		"Estimates the replayed signal frequency from the original cycles per table and the draft repeat rate.",
	status:
		"Shows whether the source is ready to normalize or needs changes. A valid source is not applied until you choose Normalize & use.",
	use: "Resample and normalize the source to replace the draft table. This does not start or change physical output.",
};

const thresholdHelp: Record<string, string> = {
	"drive-mode":
		"Use fixed voltages or calculate thresholds from the measured drive swing at each point.",
	"output-mode":
		"Use fixed voltages or calculate thresholds from the measured response swing at each point.",
	"drive-low":
		"Set the lower bound for drive edge detection. It must be below the drive midpoint.",
	"drive-mid":
		"Set the drive crossing used to time edges and measure delay to the response.",
	"drive-high":
		"Set the upper bound for drive edge detection. It must be above the drive midpoint.",
	"output-low":
		"Set the lower threshold used to measure rise and fall times. This is separate from the logic-low limit.",
	"output-mid":
		"Set the response crossing used to time edges and measure the percentage of time high.",
	"output-high":
		"Set the upper threshold used to measure rise and fall times. This is separate from the logic-high limit.",
	"drive-edge":
		"Choose which drive transition starts the selected delay measurement. The opposite measurement uses the other transition.",
	"output-edge":
		"Choose which response transition ends the selected delay measurement. The opposite measurement uses the other transition.",
	vil: "During an expected low state, the response must reach this voltage or below.",
	vih: "During an expected high state, the response must reach this voltage or above.",
	polarity:
		"Choose whether the response should be high when the drive is high or when it is low. Set the delay edges separately.",
	maxDelayUs:
		"Limit the median delay between the chosen drive and response edges in microseconds. Leave blank to skip this check.",
	maxOppositeDelayUs:
		"Limit the median delay between the opposite edge pair in microseconds. Leave blank to skip this check.",
	maxRiseUs:
		"Limit the median low-to-high response transition time in microseconds. Leave blank to skip this check.",
	maxFallUs:
		"Limit the median high-to-low response transition time in microseconds. Leave blank to skip this check.",
	minDutyPct:
		"Set the minimum accepted percentage of a cycle that the response stays high. Leave blank to skip this check.",
	maxDutyPct:
		"Set the maximum accepted percentage of a cycle that the response stays high. Leave blank to skip this check.",
};

export function generatorHelp(e: HTMLElement): string | undefined {
	if (e.id && Object.hasOwn(helpById, e.id)) return helpById[e.id];
	const field = e.dataset.field;
	if (field && Object.hasOwn(arbHelp, field) && e.closest("#arb-editor"))
		return arbHelp[field];
	const threshold = e.dataset.switchingField;
	if (
		threshold &&
		Object.hasOwn(thresholdHelp, threshold) &&
		e.closest("#sweep-switching")
	)
		return thresholdHelp[threshold];
	if (e.matches('nav button[data-mode="generator"]'))
		return "Open the docked generator, waveform editor and frequency sweep. Changing tabs does not stop output.";
	if (e.matches("#presets > summary"))
		return "Save or load generator drafts in this browser without changing the live output.";
	if (e.matches("#sweep-panel .sweep-panel > summary"))
		return "Plan a run through discrete frequencies, with optional gain and phase or square-wave switching measurements.";
	if (
		e.matches(
			'#sweep-panel .sweep-table button[aria-label^="Inspect point at "]',
		)
	)
		return "Inspect the saved measurements and available raw samples at this frequency without turning on output.";
	if (e.matches("#sweep-panel [data-switching-summary]"))
		return "Summarizes consecutive passing frequencies from the low end, plus failed, incomplete and untested points. Passing above a gap does not close it.";
	if (e.matches("#sweep-panel .switch-plots canvas"))
		return "Shows how switching measurements vary with frequency. Select a point to inspect its captured inputs. Scroll or pinch to zoom the frequency axis of all four charts and drag to pan. With a chart focused, + and − zoom on the inspected point, Left and Right pan and 0 shows the full sweep.";
	return undefined;
}
