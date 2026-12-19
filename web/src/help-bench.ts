import { scopeWrites } from "./scope-writes.ts";

const modes: Record<string, string> = {
	bench:
		"View signals against time. Drag across the trace to measure a region, or move a channel label to separate overlapping signals.",
	timeline:
		"Keep an overview of the whole record while inspecting a shorter time range. Select a location in the overview to navigate.",
	compare:
		"Show phase and shape in XY, or compare the current signal with a saved waveform. In Compare, choose Open as reference or From history.",
	analysis:
		"Choose FFT for frequency content or a protocol to decode serial data. Select an event to locate its samples on the waveform.",
	generator:
		"Prepare a waveform or frequency sweep. Opening this view does not turn on the physical output.",
};
const panes: Record<string, string> = {
	readings:
		"Show live values for each trace beside the plot. They cover the A–B selection when present, otherwise the visible range.",
	events:
		"Find edges, pulses, faults or sequences in captured samples. These searches are separate from the hardware trigger.",
	lab: "Measure timing, check limits and look for outliers across frames. Use an A–B selection to isolate part of a trace.",
	processing:
		"Change how captured samples are displayed without changing the analog input settings.",
	expressions:
		"Combine channels into calculated traces. Use this for differences, ratios or derived quantities.",
	notes:
		"Attach observations to a time cursor or selected region for later review.",
};
const readings: Record<string, string> = {
	cursor:
		"Value at the current time cursor. Moving a trace vertically does not change this reading.",
	a: "Sample at the start of the selected region. This sample is included in the statistics.",
	b: "Sample at the end boundary, excluded from the statistics. There is no B sample if the region ends past the last point.",
	delta:
		"Value at B minus the value at A. This is the change between endpoints, not the peak-to-peak range.",
	slope:
		"Change from A to B divided by elapsed time in milliseconds. This is an average rate, not the steepest edge.",
	frequency:
		"Cycles per second from complete rising-edge intervals. If no value appears, include more cycles or improve the signal range.",
	duty: "Percentage of each complete cycle spent above the signal midpoint. A symmetric square wave is about 50%.",
	peak: "Maximum minus minimum over the measured region. A single spike can strongly affect this value.",
	rms: "Root mean square includes the DC offset. For the size of fluctuations around the mean, use Std dev.",
	mean: "Arithmetic average of all samples in the measured region. A steady DC offset shifts this value.",
	min: "Lowest sample in the measured region, including any downward spikes.",
	max: "Highest sample in the measured region, including any upward spikes.",
	deviation:
		"Standard deviation measures variation around the mean. It includes both signal changes and noise.",
};
const check =
	"Read the board identity and calibration markers, then release the scope. This does not start capture or generator output.";
const switchLab =
	"Review switch bounce and simulate keyboard debounce settings on saved taps. No physical switch is required for replay.";
const tips: Record<string, string> = {
	"reference-recording":
		"Choose a recording from this browser. You can compare one of its frames without replacing the current waveform.",
	"reference-index":
		"Frame numbers start at one. This chooses a complete capture, not an individual voltage sample.",
	"reference-failure":
		"Jump to a frame marked by a saved event or failed check instead of entering its number.",
	"note-text":
		"Attach a label to the cursor or the selected time span. Save a session to keep your notes with the recording.",
	"plot-style":
		"Choose a dark plot for screens or a light background for printing. The layout colors stay unchanged.",
	open: "Load a saved JSON session or CSV waveform in this tab. To keep the current trace alongside it, use Open as reference.",
	save: "Export the displayed frame or plot. For a sequence of frames, use History and export a recording.",
	generator:
		"Show or hide the generator controls. The indicator describes the physical output, independent of acquisition.",
	"file-menu":
		"Open or save captures, manage history and recordings, and load setups or layouts.",
	device:
		"Check the board, release USB, open Calibration or inspect offline status. Zero means temporary shifts are active. Due is a local reminder.",
	"calibration-open":
		"Open scope zero, probe zero and self-calibration. Reading the stored tables changes nothing.",
	single:
		"Capture one frame and stop. In Normal mode the scope waits for a matching trigger. Shortcut: S.",
	setup:
		"Every acquisition setting in one form, including pulse and video triggers, pre-trigger and software calibration. The strip covers the common ones.",
	"strip-note":
		"Settings in use that the strip has no direct control for. Open Setup to change them.",
	"time-less":
		"Shorter time per division, to see faster detail. Shortcut: [. A running acquisition rearms.",
	"time-more":
		"Longer time per division, to see more of the signal. Shortcut: ]. A running acquisition rearms.",
	undo: "Restore the previous acquisition settings. This does not undo waveform edits or recover deleted captures.",
	experiment:
		"Save or load inputs, trigger, generator draft and sweep plan without running them. Stop capture and output first.",
	library:
		"Start a recording, import or replay an .ohrec archive, or change limits under Rolling history settings.",
	workspace:
		"Choose a reusable arrangement of tools, channel names, colors and favorite readings. This does not change the hardware setup.",
	commands:
		"Find tools, measurements and lessons by name. Open with Ctrl+K or ⌘K.",
	stats:
		"P50 and P95 summarize read times. Longest write includes browser and file storage. USB intervals include trigger waits and storage delays, not just sampled time.",
	check,
	verify: check,
	forget:
		"Release USB and clear any temporary zero shifts. This does not erase check history.",
	"endpoint-backup":
		"Select the backup of the stored tables from this unit. Preview checks both tables before moving any DAC.",
	"center-preview": `Shift both DAC words equally. Retest the exact shift across every shared range on two more passes. ${scopeWrites ? "Select only the groups you want to review. Only repeatable improvements reach review. " : ""}No EEPROM write.`,
	"zero-recovery":
		"Check large 2 mV/div offsets using a separate 5 mV/div sweep. Tests temporary positions and restores stored settings. Never changes the stored tables.",
	"endpoint-run":
		"Measure both endpoints around the stored values and compare zero error across all ranges sharing each pair. Preview never writes EEPROM.",
	"endpoint-cancel":
		"Stop at the next safe boundary. Do not disconnect power. Stopping a permanent write may require recovery.",
	"endpoint-save":
		"Verify a proposed offset update against two fresh full EEPROM reads. Review does not write anything.",
	"endpoint-restore":
		"Check the previous backup and this browser’s most recent save receipt. Only the exact prior offsets can be restored.",
	"endpoint-confirm":
		"Type the operation and digest prefix shown above. A new review is required if the scope data changes.",
	"endpoint-commit":
		"Permanently change the reviewed offset pairs. Keep USB power connected through both complete readbacks.",
	"zero-read":
		"Check both stored calibration markers, simulate the endpoint search offline and load this scope’s local history. No settings are written.",
	"zero-backup":
		"Save the original offset and gain tables together. Verify the SHA-256 before continuing. This is not a full EEPROM image.",
	"zero-start":
		"Measure each bare input at twelve ranges and three converter speeds. A shift is eligible only after a repeat check with stored offsets.",
	"zero-stop":
		"Cancel the trial and wait for any active temporary shift to be removed before changing connections.",
	"zero-remind":
		"When you read this unit’s tables, show a reminder if no completed check is recorded in the past 30 days.",
	"zero-bare":
		"Remove probes, terminators and signal leads from all four inputs. Let the powered scope reach a stable temperature.",
	"zero-use":
		"Use only accepted shifts from the current check for future acquisitions. Recheck external gain fits first.",
	"zero-reset":
		"The next acquisition uses original stored offsets. No table is written to the scope.",
	"zero-date":
		"Review a previous measurement. Selecting a date does not apply its shifts.",
	"install-app":
		"Create a standalone window for this local-first app. USB access still depends on browser permission.",
	"experiment-save":
		"Download the setup with any selected analysis or frozen test. A test can include reference samples.",
	"experiment-analysis":
		"Include the current math, processing, decoders, measurements and view without copying the displayed trace.",
	"experiment-test":
		"Include the frozen acceptance checks and any reference waveform they use. Leave unchecked to omit these samples.",
	"experiment-apply":
		"Replace the current analysis on a compatible frame. The channel list, sample count and sample interval must match.",
	"experiment-open":
		"Restore the saved acquisition and generator plan. You still control when capture or output starts.",
	learn:
		"Practice measuring a real recorded compensation pulse without connecting the scope.",
	demo: "Explore the controls using generated samples. This is not a measurement of your circuit.",
	"learn-missing":
		"Find an unusually long interval between edges in synthetic data using time cursors.",
	"learn-spi":
		"Read the bits in two example transfers using clock, data and chip select.",
	"switch-welcome": switchLab,
	"switch-lab": switchLab,
	"lesson-edge": "Move to a low-to-high crossing in the recorded waveform.",
	"lesson-period":
		"Set A and B one cycle apart. The reciprocal of the time difference gives frequency.",
	"lesson-probe":
		"Simulate the effect of a different probe multiplier on voltage readings. The captured samples do not change.",
	"lesson-clip":
		"Show how a signal beyond the input range loses its peaks. This affects the lesson only.",
	time: "Time represented by one horizontal grid division. Shorter times reveal faster edges but can restrict how many inputs are available.",
	depth:
		"Samples stored per input in one capture. More samples give a longer record at the same sample rate but take longer to transfer.",
	budget:
		"Check the sample rate and time covered by a single frame before choosing the trigger position.",
	"trigger-kind":
		"Edge waits for a level crossing. Pulse width checks how long a pulse lasts. Video looks for a sync pattern.",
	pretrigger:
		"Fraction of the record kept before the trigger. Choose a larger percentage to see what led up to a fault.",
	sweep:
		"Normal waits for a match. Auto can show a frame without one, useful for finding an unknown signal. Roll shows slow signals without triggering.",
	source:
		"Input the hardware watches for a trigger. The other enabled channels are captured alongside it.",
	edge: "Rising means crossing from below the level to above it. Falling means crossing downward.",
	level:
		"Voltage at the probe tip that the signal must cross. Choose a level between the low and high plateaus, for example 500 mV.",
	"pulse-relation":
		"Choose whether to catch pulses shorter or longer than the target, or another supported width condition.",
	"pulse-length":
		"Target duration in microseconds, not the spacing between successive pulses. Hardware rounds to supported timing steps.",
	"video-standard":
		"Match the source’s video timing. This hardware mode has not been verified on the bench.",
	"video-sync":
		"Select which synchronization event to look for in the video signal.",
	"video-line": "Choose the video scan line to trigger on, counting from one.",
	"alternate-source":
		"Alternate between two trigger sources on successive acquisitions. This is not an OR condition on the same frame.",
	"alternate-edge":
		"Choose the crossing direction for frames triggered by the alternate input.",
	"alternate-level":
		"Probe-tip voltage used only when the alternate input is the trigger source.",
	defaults:
		"Restore the standard input and trigger choices in this form. Apply to use them.",
	math: "Add a calculated waveform from captured channels. Math in the side panel lets you edit expressions or add more traces.",
	reset:
		"Return traces to their default vertical positions. This does not change the scope’s analog zero.",
	reference:
		"Keep a copy of the current trace for visual comparison. Use Open as reference for a separate file.",
	"load-base":
		"Load a saved JSON session or CSV as a reference. This keeps the current signal and does not change acquisition settings.",
	"recorded-base":
		"Use a frame from Saved recordings in History as a reference without replacing the current signal.",
	voltage:
		"Choose a trace for two horizontal cursors. Drag either line to measure the voltage difference, or enter Y1 and Y2.",
	less: "Show a longer time span without changing the recorded samples.",
	more: "Expand the time axis to inspect individual samples.",
	fit: "Show the entire captured time range again. This does not change the acquisition timebase.",
	"trace-options":
		"More waveform tools: exact times, tracking, snapping, voltage cursors, quick math, references and trigger timing.",
	"drawer-open":
		"Show or hide the side panel with readings and tools. Hiding it gives the waveform the full width.",
	"dock-close": "Close the side panel to make more room for the waveform.",
	trace:
		"Tap to place the cursor, or drag to select a range. Wheel or pinch to zoom, Shift-drag to pan, or use Left and Right to step the cursor.",
	overview:
		"Choose a location in the full record to pan there. When zoomed, Left and Right pan; Home and End go to the ends.",
	phase:
		"In XY, scroll or pinch to zoom both axes and drag to pan. With the plot focused, + and − zoom on the time cursor's sample, the arrow keys pan and 0 shows the full range.",
	region:
		"A and B bound the selection. Δt is its duration; 1/Δt is the reciprocal, not a measured frequency. Use Set time for exact values.",
	select:
		"Tap to place the time cursor or drag between two times to measure a region. A is included and B is excluded.",
	pan: "Drag horizontally to move through a zoomed record. You can also hold Shift while dragging.",
	"position-y":
		"Drag a trace up or down for visual separation. Its measured voltage and trigger level stay unchanged.",
	"move-channel":
		"Choose which trace moves vertically. This changes only its position on screen.",
	"edit-time":
		"Enter an exact cursor time or A–B interval from the beginning of the record.",
	crosshair:
		"Follow the selected trace at the time cursor to read both time and amplitude.",
	"zoom-region":
		"Expand the selected A–B interval to fill the plot. Select a region first.",
	snap: "Align the cursor with a nearby edge, zero crossing or peak. Free cursor lets you pick any sample.",
	"snap-channel":
		"Choose which signal supplies the features used for snapping.",
	lock: "Move both time cursors together while keeping the same time difference. Drag the pair to compare equal intervals.",
	clear:
		"Remove the time selection and return to measurements over the visible range.",
	y1: "First horizontal cursor in the selected trace’s units. You can also drag its line.",
	y2: "Second horizontal cursor. Its separation from Y1 gives the vertical span.",
	"lock-v":
		"Move both horizontal lines together without changing their separation.",
	extrema:
		"Place the horizontal cursors at the measured minimum and maximum of this trace.",
	"time-a":
		"Time from record start. Enter a value such as 250 µs. Leave B empty to position one cursor.",
	"time-b":
		"End of the measurement interval. The sample at B is not included in the statistics.",
	"edge-toggle":
		"Compare the nominal trigger position with the nearest measured crossing. On a repeating waveform it may be a different cycle.",
	"edge-jump":
		"Move the cursor to the crossing nearest the expected trigger time.",
	"xy-x": "Choose the trace that supplies horizontal values instead of time.",
	"xy-y":
		"Choose the vertical signal. A loop can reveal phase shift or hysteresis between two signals.",
	extent:
		"Readings use the A–B selection when present, otherwise the visible time range.",
	"base-live": "Select the signal to test against the recorded reference.",
	"base-ref":
		"Choose the recorded channel that represents the expected waveform.",
	"base-view":
		"Overlay shows the reference as a dashed line. Side by side separates the traces. Signal − ref shows voltage error. XY keeps the reference loaded but turns off the tolerance check.",
	"base-align":
		"Match record starts, nominal triggers or corresponding edges before comparing values.",
	"base-shift":
		"Fine-tune alignment in microseconds. Positive values move the reference later.",
	"base-envelope":
		"Generate a band from the reference. Insert points to loosen or tighten one part of the trace. Applying changes disarms automatic stopping.",
	"envelope-flat":
		"Discard the custom envelope and return to the symmetric tolerance in Compare.",
	"envelope-apply":
		"Use these margins instead of flat tolerance, including when you freeze a test.",
	"envelope-cancel": "Close without changing the current comparison.",
	"base-limit":
		"Allowed difference above or below the reference in volts. A sample outside this band can fail the frame.",
	"base-stop":
		"Stop acquisition after the chosen number of failing frames. Generator output is separate and stays on if already running.",
	"base-count":
		"Count failing frames, not individual samples. Many violations in one frame count once.",
	"base-post":
		"Keep this many additional frames after the failure count is reached so you can inspect what followed.",
	"base-clear":
		"Detach the reference from this view. The source recording is not deleted.",
	"base-find":
		"Select the first sample outside the tolerance band, including outside the visible range.",
	"playback-frame":
		"Enter a frame number from 1 to the displayed count, then press Enter or Go. This is a captured frame, not a time or sample number.",
	"playback-analyze":
		"Pause replay and open Analyze for the displayed frame. Choose a spectrum or decoder there.",
	play: "Replay stored captures in sequence. Gaps between captures are unknown, so playback is not a continuous waveform.",
	prev: "Show the preceding captured frame, not the preceding sample.",
	next: "Show the next captured frame, not the next sample.",
	history:
		"Move through retained frames. Each position represents a separate acquisition.",
	position:
		"Current frame number and count of available frames, not elapsed time.",
	pin: "Keep this frame in the tab even after another run. Save a session to keep it after reload.",
	bookmarks: "Jump to a frame pinned earlier in this tab.",
	"recording-retention":
		"Set time and memory limits for the next run. This does not change recordings saved in History.",
	"record-import":
		"Add an .ohrec archive to Saved recordings in this browser without starting acquisition.",
	faults: "Jump to a captured frame that violated the recorded mask.",
	stamp: "USB completion time, not the moment the electrical trigger fired.",
	seconds:
		"How far back rolling history should reach. Older frames are discarded when either time or raw memory runs out.",
	memory:
		"Raw sample budget for rolling history in this tab. It does not include every byte used by the browser.",
	quota:
		"Maximum raw sample data for this recording, in MiB. Available storage may run out sooner.",
	"record-duration":
		"Stop after this many seconds, including setup and trigger waits. Leave blank for no timer. The size limit still applies.",
	"record-destination":
		"Keep the capture in this browser, or write a portable file as well. Either choice keeps the capture in History.",
	"record-choose-file":
		"Open the save picker to choose an .ohrec file before starting the capture.",
	"record-disk":
		"Start recording complete frames into local History. If a portable file is selected, it is ready after the recording closes.",
	"reset-history":
		"Restore the default rolling history limits. Existing recordings are not deleted.",
	"include-recording":
		"Embed the comparison reference so the session can reopen without the original reference file.",
	session:
		"Save the complete displayed frame and its view for reopening here. Use History for a multi-frame archive.",
	csv: "Export numerical sample values for a spreadsheet or script. A selection limits the exported interval.",
	npy: "Save the numerical waveform as a NumPy array for analysis in Python.",
	svg: "Export a scalable voltage plot rather than a table of samples.",
	png: "Save a bitmap image of the plot for a report or message.",
	"copy-plot":
		"Copy the plotted image to the clipboard rather than exporting sample values.",
};
const channels: Record<string, string> = {
	range:
		"Volts per vertical division at the scope connector. Increase this if peaks clip. Reduce it to resolve small changes.",
	coupling:
		"DC keeps the baseline. AC blocks a steady offset to reveal ripple, but can distort slow signals.",
	probe:
		"Match the physical probe switch. A ×10 probe divides voltage by ten, so the app multiplies the reading back up.",
	"zero position":
		"Move the analog baseline before sampling. The center is 128. Unlike Move Y, this can clip the signal.",
	"limit to 20 MHz":
		"Reduce high-frequency noise before sampling. Fast edges may look slower.",
};
const stripInput: Record<string, string> = {
	"input-coupling": channels.coupling,
	"input-probe": channels.probe,
	"input-bandwidth": channels["limit to 20 MHz"],
	"input-position": channels["zero position"],
};
const layout: Record<string, string> = {
	source:
		"Start a draft from the current view, a preset or a saved layout. Apply to switch layouts.",
	mode: "Choose the main view to display when you apply this layout.",
	pane: "Choose the tool to open in the side panel. Closed shows the readings, or nothing if they are hidden.",
	analysis: "Select the spectrum or decoder view to open with Analyze.",
	width:
		"Width of the side panel in pixels. Leave it empty for automatic sizing.",
	show: "Show readings beside the waveform while no tool is open. Hiding them does not discard captured samples.",
	power:
		"Open the shunt calculator with the Math pane to inspect current, power and energy.",
	title:
		"Name this layout to reuse it in this browser. Use a new name to preserve the original.",
};
export function benchHelp(e: HTMLElement) {
	if (e.id === "compare-reference-file") return tips["load-base"];
	if (e.id === "compare-reference-history") return tips["recorded-base"];
	if (e.matches(".recording-replay"))
		return "Open this recording to inspect frames without sending USB commands.";
	if (e.matches(".recording-export"))
		return "Download this entire recording as a portable .ohrec archive.";
	if (e.id === "pin" && e.textContent === "Unpin")
		return "Remove this frame from your pins. Its original recording stays intact.";
	if (e.matches("#layouts [data-store]"))
		return "Save these display settings in this browser. Captured traces and instrument settings are not included.";
	if (e.matches("#layouts [data-delete]"))
		return "Remove the selected saved layout from this browser. Built-in presets cannot be deleted.";
	if (
		e.closest("#layouts") &&
		(e instanceof HTMLSelectElement || e instanceof HTMLInputElement)
	) {
		if (e.name.startsWith("color"))
			return "Choose a trace color to help identify this input across views.";
		if (e.name.startsWith("ch"))
			return "Give this input a short signal name, such as Clock or Data. The physical channel number stays the same.";
		if (e.name !== "favorite") return layout[e.name];
	}
	if (e.matches("#note-list [name=start]"))
		return "First included sample of the annotation, counting from zero.";
	if (e.matches("#note-list [name=end]"))
		return "First sample after the annotation. It is not part of the labeled range.";
	if (e.id === "run")
		return e.textContent === "Stop"
			? "Stop acquiring frames. Generator output is controlled separately."
			: "Continuously acquire frames using the selected inputs and trigger. This does not enable generator output. Shortcut: Space.";
	if (
		e.id === "edge" &&
		document.getElementById("edge-label")?.textContent === "Polarity"
	)
		return "Choose which polarity of pulse or sync signal the scope should detect.";
	if (e.id === "experiment" && e.matches(":disabled")) return e.title;
	if (e.dataset.mode && e.tagName === "BUTTON") return modes[e.dataset.mode];
	if (e.dataset.pane && e.tagName === "BUTTON") return panes[e.dataset.pane];
	if (e.dataset.readingKey) return readings[e.dataset.readingKey];
	if (e instanceof HTMLInputElement && e.name === "favorite")
		return readings[e.value];
	if (e.matches("#inputs input, #channels button[aria-pressed]"))
		return "Include this input in the next capture. At fast timebases, enabling another channel can reduce the available sample rate.";
	if (e.matches("#channels select"))
		return "Volts per vertical division at the probe tip. Increase this if peaks clip. Reduce it to resolve small changes. The wheel steps it.";
	if (e.matches("#channels button"))
		return "Coupling, probe factor, 20 MHz limit and analog zero for this input.";
	if (e.matches("#inputs select,#analog-grid input"))
		return channels[e.getAttribute("aria-label")?.slice(4) ?? ""];
	if (e.id.startsWith("strip-")) return tips[e.id.slice(6)] ?? tips[e.id];
	if (e.matches("#capture-quality summary"))
		return "Check for clipped peaks and see the voltage represented by one ADC step. Step size is not measurement accuracy.";
	if (e.matches("#analog-options summary"))
		return "Adjust input filtering and baseline before digitization. These change the acquired signal, unlike display controls.";
	return stripInput[e.id] ?? tips[e.id];
}
