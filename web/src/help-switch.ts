const policies: Record<string, string> = {
	lockout:
		"Report the first change immediately. Ignore both directions until the window for that change expires. A short intentional tap can disappear.",
	deferred:
		"Wait until the new state lasts for its full window. A return to the previous state restarts the wait.",
	asymmetric:
		"Report a press immediately, but wait for a stable release. A brief opening during a press need not produce a second tap.",
	consecutive:
		"Require this many scans in a row in the new state. One reading in the old state resets the count.",
	integrator:
		"Each scan in the new state adds one to the count. A scan in the old state subtracts one, down to zero. Report the change at the target count.",
};
const axes: Record<string, string> = {
	single:
		"Check one configuration on all reviewed taps. A and B are scored separately.",
	both: "Try the same setting for press and release, plus the current pair. Look for low latency without missed or extra transitions.",
	press:
		"Vary only the press setting. The release setting and scan rate stay fixed.",
	release:
		"Vary only the release setting. The press setting and scan rate stay fixed.",
	hz: "Simulate different keyboard scanning rates on the same recorded voltage. Faster scanning can catch chatter that slower scans skip.",
	thresholds:
		"Choose the voltage pair on A that minimizes the slower direction’s 95th-percentile delay. Only that pair is tested on B.",
	windows:
		"Find each policy’s shortest combined press and release settings on A. B tests those exact settings, not a second optimization.",
};
const tips: Record<string, string> = {
	"sl-slot":
		"Keep two datasets in this tab. For tuning, use A to choose settings and a separate B to check them on unseen taps.",
	"sl-channel":
		"Pick the scope input wired to the switch. Each imported session should contain one complete press and release.",
	"sl-import":
		"Load one reviewed .switchlab file or select several JSON or CSV recordings, one per tap. Loading does not contact the scope.",
	"sl-history":
		"Use every retained frame of the stopped capture as a separate trial. The frames are not joined across USB gaps.",
	"sl-remove":
		"Unload just the selected run and its unsaved review decisions. The original files stay on disk.",
	"sl-export":
		"Download the accepted voltage traces and specimen details. Save reference labels and simulation results separately.",
	"sl-polarity":
		"Active low means pressing pulls the line toward ground. Choose active high if the voltage rises when pressed.",
	"sl-low":
		"At or below this voltage, the contact reads low. Between Low and High it keeps the previous state, so small fluctuations do not flip it.",
	"sl-high":
		"At or above this voltage, the contact reads high. Use a value below the upper plateau but above the noise between states.",
	"sl-stable":
		"How long the contact must stay in its new state to confirm the end of bounce. This labels the recording, not the simulated keyboard delay.",
	"sl-band":
		"How close the voltage must stay to its final plateau for analog settling. For example, ±0.1 V around 3.3 V accepts 3.2–3.4 V.",
	"sl-suggest":
		"Set Low and High at 30% and 70% between the estimated quiet levels of this run. Both runs use the new thresholds.",
	"sl-rails":
		"Estimated low and high plateaus from quiet parts of the traces. The count excludes clipped, excluded or ambiguous recordings.",
	"sl-tap":
		"Pick one recorded attempt. Pending taps appear in the preview but do not enter simulation scores.",
	"sl-prev":
		"Inspect the preceding tap in this run without changing its review label.",
	"sl-next":
		"Inspect the next tap in this run without changing its review label.",
	"sl-review":
		"Label the intended physical action, not the detector result. One tap means one complete press and release, even if the contact bounced.",
	"sl-worst":
		"Jump to the longest resolved bounce in the selected run, including pending taps but not excluded records.",
	"sl-all":
		"Mark all pending records as intended single taps. Use only if you know what happened in every recording.",
	"sl-template":
		"Download the reviewed tap IDs and press and release sample numbers. Edit a copy to supply independent reference times.",
	"sl-load-labels":
		"Use a JSON file with one reference pair per reviewed tap. Sample numbers start at zero and must match the trace IDs.",
	"sl-reset-labels":
		"Discard imported reference times for this run and use the detected starts of press and release again.",
	"sl-hz":
		"How often the keyboard checks the switch. At 1,000 Hz it checks once per millisecond. This is not the scope sample rate or USB polling rate.",
	"sl-phases":
		"Repeat each tap with different scan start times. At 1 kHz, four phases try offsets of 0, 0.25, 0.5 and 0.75 ms.",
	"sl-phase":
		"Choose one scan offset to inspect on the plot. Changing this preview does not change how many phases are tested.",
	"sl-preview":
		"Simulated delay from the reference edge to the keyboard decision for this tap and phase. Extra changes can produce duplicate keystrokes.",
	"sl-budget":
		"Maximum failed tap-and-phase cases allowed per run, not a percentage. Use zero to reject any observed error. Unresolved cases always disqualify a setting.",
	"sl-score":
		"Replay the reviewed taps locally at each selected phase. This simulates a keyboard; it does not change the switch, scope or firmware.",
	"sl-cancel":
		"Stop the local simulation and discard partial scores. The loaded traces and labels stay in place.",
	"sl-save-results":
		"Download the settings, trace IDs and scores as JSON. This report does not include waveforms.",
	"sl-show-tests":
		"Switch between the chosen settings and the full search, including pairs that missed taps or produced extra transitions.",
	"sl-counts":
		"Ready taps have both a review label and detected edges. Unresolved means there is not enough evidence to score a complete tap.",
	"sl-evidence":
		"Bounce lasts from the first qualifying edge to the last reversal before stability. Rail time also requires the voltage to settle near its final level.",
};
const stats = [
	"Press and release are measured separately. Each row describes one direction in one run.",
	"Number of complete taps contributing to these estimates. Pending records can appear in the preview.",
	"Transitions with no observed reversal. Very short changes between samples may be missed.",
	"Half the measured bounce durations are at or below this value.",
	"95th percentile of bounce duration. Roughly one transition in twenty takes longer.",
	"Longest bounce observed, not a guaranteed upper bound.",
	"Largest number of times the contact reversed state before it settled.",
	"Longest temporary return to the old state during bounce.",
	"95th percentile of analog settling time. The count in parentheses shows how many estimates were available.",
];
const results = [
	"Open the first failed or unresolved tap and scan phase, or a representative tap when all passed. φ is the phase index.",
	"Keyboard scans per second. It is not the rate at which the scope recorded the signal.",
	"Settings for press first, release second. Timers use milliseconds; count policies use scans, including the first observation.",
	"Cases with a missed or extra transition or wrong final state, divided by resolved cases. A tap at one phase counts once.",
	"Cases where the recording or reference was incomplete. These are neither passes nor confirmed failures.",
	"Expected presses and releases that were not reported in time.",
	"Unexpected press and release reports, including duplicates caused by contact chatter.",
	"Cases where the simulated key was still pressed at the end of the record.",
	"95th-percentile delay in microseconds, press then release. Only matched transitions contribute. Check misses before comparing latency.",
];
const metadata: Record<string, string> = {
	maker: "Manufacturer of the switch, not the keyboard.",
	model:
		"Switch model or variant. Record different spring or stem versions separately.",
	switchType: "Describe the mechanism, for example linear, tactile or clicky.",
	specimen:
		"Identify the individual physical switch. Reuse this ID when testing that same switch again.",
	run: "Identify this batch of taps. Two batches can come from the same physical specimen.",
	method:
		"How you pressed the switch, for example by hand or with a fixture. Speed and force can affect bounce.",
	supplyV:
		"Measured voltage feeding the switch circuit. Leave blank if unknown.",
	pullupOhms:
		"Resistance between the signal and supply in ohms. Enter 4700 for 4.7 kΩ. This records the setup; it does not model a different resistor.",
};
export function switchHelp(e: HTMLElement) {
	if (e.id === "sl-kind" && e instanceof HTMLSelectElement)
		return policies[e.value];
	if (e.id === "sl-axis" && e instanceof HTMLSelectElement)
		return axes[e.value];
	if (e.id === "sl-press" || e.id === "sl-release") {
		const kind = document.querySelector<HTMLSelectElement>("#sl-kind")?.value;
		if (kind === "asymmetric" && e.id === "sl-press")
			return "This policy always reports a press immediately. Only release has a delay.";
		if (kind === "consecutive" || kind === "integrator")
			return "Number of qualifying scans needed to report this change. One accepts the first observation.";
		return kind === "lockout"
			? "Time after reporting this change when further changes are ignored. It does not delay the first report."
			: "How long this state must persist before it is reported. A partial interval rounds up to the next scan.";
	}
	if (e.id.startsWith("sl-")) return tips[e.id];
	if (e instanceof HTMLTableCellElement) {
		if (e.closest("#switch-dialog .sl-scroll") && !e.closest("#sl-results"))
			return stats[e.cellIndex];
		if (e.closest("#sl-results")) return results[e.cellIndex];
	}
	if (e.matches("#sl-scores button")) return `${results[0]} ${e.title}`;
	if (e instanceof HTMLInputElement && e.closest("#sl-meta"))
		return metadata[e.name];
	if (e.matches(".switch-plot-views button"))
		return "Focus the time window on the press or release, or return to the complete tap. The tested data stay unchanged.";
	if (e.matches(".switch-plot-zoom button"))
		return "Change the time scale around the selected sample. Drag the waveform to see adjacent samples.";
}
