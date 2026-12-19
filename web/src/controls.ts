import { localCalibrationProfiles } from "./calibration-profiles.ts";
import { node } from "./dom.ts";
import { parseVolts } from "./level.ts";
import { measure } from "./measure.ts";
import type { Frame } from "./record.ts";
import {
	defaults,
	intervalUs,
	maxSamples,
	positions,
	probeFactors,
	ranges,
	type Settings,
	sampleDepths,
	timebases,
	timeLabel,
	times,
	timing,
	validate,
} from "./settings.ts";
import {
	describeMode,
	pulseRelations,
	pulseResolution,
	videoSync,
} from "./trigger.ts";
import { mountTriggerPreview } from "./trigger-preview.ts";
import {
	addCalibrationFit,
	calibrationFit,
	correction,
	type ExternalCalibration,
	externalCalibration,
	externalCorrection,
	matchingProbeZero,
	type ProbeZero,
	validateCalibration,
	withProbeZero,
} from "./voltage-calibration.ts";

function triggerSummary(s: Settings) {
	if (s.roll) return "Roll · No trigger";
	const edge = ({
		source,
		falling,
		level,
	}: Pick<Settings, "source" | "falling" | "level">) =>
		`CH${source + 1} ${falling ? "falling" : "rising"} at ${level} V`;
	const sweep = s.auto ? "Auto" : "Normal";
	if (s.mode)
		return `${sweep} · CH${s.source + 1} ${describeMode(s.mode, s.falling)} at ${s.level} V`;
	return s.alternate
		? `${sweep} · Alternating acquisitions · ${edge(s)} ↔ ${edge(s.alternate)}`
		: `${sweep} · ${edge(s)}`;
}

export function describe(s: Settings) {
	const suffix = ` · Two-point ${externalCalibrationStatus(s)}${s.calibration?.probeZero ? ` · Probe zero ${matchingInputs(s, matchingProbeZero)}` : ""}`;
	if (s.roll) return `Roll · 25 kS/s · No trigger${suffix}`;
	return `${timeLabel(s.timeUs)}/div${s.timeUs < 1 ? " (experimental)" : ""} · ${s.samples.toLocaleString("en-US")} pts · Trigger: ${triggerSummary(s)}${(s.pretrigger ?? 50) !== 50 ? ` · ${s.pretrigger}% pre` : ""}${suffix}`;
}

/** Settings in use that the scope strip has no direct control for. */
export function setupNote(s: Settings) {
	const notes: string[] = [];
	if (s.mode) notes.push(describeMode(s.mode, s.falling));
	if (s.alternate) notes.push(`Alternating with CH${s.alternate.source + 1}`);
	if (!s.roll && (s.pretrigger ?? 50) !== 50)
		notes.push(`${s.pretrigger}% pre-trigger`);
	if (!s.roll && s.timeUs < 1) notes.push("Experimental rate");
	if (s.calibration?.entries)
		notes.push(`Two-point ${externalCalibrationStatus(s)}`);
	if (s.calibration?.probeZero)
		notes.push(`Probe zero ${matchingInputs(s, matchingProbeZero)}`);
	return notes.join(" · ");
}

function externalCalibrationStatus(s: Settings) {
	if (!s.calibration?.entries) return "off";
	return matchingInputs(s, externalCorrection);
}

function matchingInputs(
	s: Settings,
	match: (s: Settings, index: number) => unknown,
) {
	let matches = 0,
		enabled = 0;
	for (const [i, input] of s.channels.entries()) {
		if (!input.enabled) continue;
		enabled++;
		if (match(s, i)) matches++;
	}
	return matches ? `${matches}/${enabled} inputs` : "unmatched";
}
export function describeInputs(s: Settings) {
	return s.channels.flatMap((c, i) =>
		c.enabled
			? [
					`CH${i + 1} ${Number((c.volts * c.probe).toPrecision(5))} V/div ${c.ac ? "AC" : "DC"} ×${c.probe}${c.bandwidth ? " 20 MHz" : ""}${(c.position ?? 128) !== 128 ? ` Z${c.position}` : ""}${s.calibration?.entries ? (externalCorrection(s, i) ? " · two-point corrected" : " · no fit") : ""}${matchingProbeZero(s, i) ? " · probe zero" : ""}`,
				]
			: [],
	);
}

export function suggest(frame: Frame, s: Settings) {
	const result = structuredClone(s);
	delete result.alternate;
	delete result.mode;
	const captured = frame.acquisition?.settings ?? s;
	let strongest = 0;
	let period = 0;
	let nominalLevel = 0;
	for (const [index, values] of frame.values.entries()) {
		const ch = frame.channels[index] - 1;
		const input = result.channels[ch];
		let end = values.length;
		while (end && !Number.isFinite(values[end - 1])) end--;
		const stats = measure(values, frame.triggered ? 0 : 16, end, frame.us);
		if (!("peak" in stats) || !stats.peak) continue;
		const fit = correction(captured, ch);
		const swing = fit ? stats.peak / fit.gain : stats.peak;
		const fraction = swing / (input.volts * input.probe);
		if (fraction < 0.25) continue;
		const min = fit ? (stats.min - fit.offset) / fit.gain : stats.min;
		const max = fit ? (stats.max - fit.offset) / fit.gain : stats.max;
		const peak = Math.max(Math.abs(min), Math.abs(max)) / input.probe;
		input.volts =
			ranges.find((r) => r >= peak / 3) ?? ranges[ranges.length - 1];
		if (fraction > strongest) {
			strongest = fraction;
			result.source = ch;
			nominalLevel = (min + max) / 2;
			period =
				"frequency" in stats && stats.frequency ? 1e6 / stats.frequency : 0;
		}
	}
	if (!strongest)
		throw new Error(
			"No clear signal above ¼ division. Check the probe or reduce the range.",
		);
	result.auto = true;
	if (period)
		result.timeUs = times.reduce((prev, t) =>
			Math.abs(t - period / 4) < Math.abs(prev - period / 4) ? t : prev,
		);
	const fit = correction(result, result.source);
	const level = fit ? nominalLevel * fit.gain + fit.offset : nominalLevel;
	result.level = Number(level.toPrecision(4));
	validate(result);
	return result;
}

const calibrationProfiles = localCalibrationProfiles<ExternalCalibration>(
	"hantek.voltage-calibration.v1.",
	validateCalibration,
);

function inputLabel(
	input: Omit<Settings["channels"][number], "enabled">,
	slot: number,
) {
	return `${input.volts} V/div at BNC · ×${input.probe} · ${input.ac ? "AC" : "DC"} · zero ${input.position ?? 128} · ${input.bandwidth ? "20 MHz" : "full BW"} · ADC slot ${slot}`;
}

function calibrationEditor(read: () => Settings, update: () => void) {
	const saved = node<HTMLSelectElement>("#calibration-saved"),
		name = node<HTMLInputElement>("#calibration-name"),
		reference = node<HTMLInputElement>("#calibration-reference"),
		channel = node<HTMLSelectElement>("#calibration-channel");
	const load = node<HTMLButtonElement>("#calibration-load"),
		remove = node<HTMLButtonElement>("#calibration-remove"),
		save = node<HTMLButtonElement>("#calibration-save"),
		use = node<HTMLButtonElement>("#calibration-apply"),
		disable = node<HTMLButtonElement>("#calibration-disable"),
		addFit = node<HTMLButtonElement>("#calibration-fit");
	const badge = node("#calibration-badge"),
		active = node("#calibration-active"),
		target = node("#calibration-target"),
		fits = node("#calibration-fits"),
		dateLabel = node("#calibration-date"),
		message = node("#calibration-message");
	const measured1 = node<HTMLInputElement>("#calibration-measured-1"),
		measured2 = node<HTMLInputElement>("#calibration-measured-2"),
		reference1 = node<HTMLInputElement>("#calibration-reference-1"),
		reference2 = node<HTMLInputElement>("#calibration-reference-2");
	const readings = [measured1, measured2, reference1, reference2];
	let applied: ExternalCalibration | undefined;
	let entries: ExternalCalibration["entries"] = [];
	let date = "";

	for (const i of defaults.channels.keys())
		channel.add(new Option(`CH${i + 1}`, String(i)));

	function report(text: string, error = false) {
		message.textContent = text;
		message.dataset.error = String(error);
	}
	function perform(action: () => void) {
		try {
			action();
		} catch (error) {
			report(error instanceof Error ? error.message : String(error), true);
		}
	}
	function clearReadings() {
		for (const field of readings) field.value = "";
	}
	function refreshFits() {
		fits.replaceChildren();
		dateLabel.textContent = entries.length
			? `Fits updated ${date.slice(0, 10)}`
			: "";
		use.disabled = !entries.length;
		for (const [i, entry] of entries.entries()) {
			const row = document.createElement("li"),
				text = document.createElement("span"),
				button = document.createElement("button");
			const { gain, offset } = calibrationFit(entry);
			text.textContent = `CH${entry.channel + 1} · ${inputLabel(entry, entry.slot)} · gain ${Number(gain.toPrecision(5))} · offset ${Number(offset.toPrecision(5))} V`;
			button.type = "button";
			button.textContent = "Remove fit";
			button.setAttribute("aria-label", `Remove fit for ${text.textContent}`);
			button.onclick = () => {
				entries = entries.toSpliced(i, 1);
				date = new Date().toISOString();
				refreshFits();
				addFit.focus();
				report("Fit removed from the draft. The profile in use is unchanged.");
			};
			row.append(text, button);
			fits.append(row);
		}
	}
	function restoreDraft(profile?: ExternalCalibration) {
		name.value = profile?.name ?? "";
		reference.value = profile?.reference ?? "";
		entries = profile?.entries ?? [];
		date = profile?.date ?? "";
		clearReadings();
		refreshFits();
	}
	function selection() {
		load.disabled = remove.disabled = !saved.value;
	}
	function refreshSaved(selected = "") {
		calibrationProfiles.refresh(saved, selected);
		selection();
	}
	function readDraft(): ExternalCalibration {
		const profile = {
			name: name.value.trim(),
			date,
			reference: reference.value.trim(),
			entries,
		};
		validateCalibration(profile);
		return profile;
	}
	saved.onchange = selection;
	load.onclick = () =>
		perform(() => {
			const profile = externalCalibration(
				calibrationProfiles.load(saved.value),
			);
			if (!profile)
				throw new Error("No external two-point fit in this profile.");
			restoreDraft(profile);
			report("Draft loaded. The profile in use is unchanged.");
		});
	remove.onclick = () =>
		perform(() => {
			if (!calibrationProfiles.remove(saved.value)) return;
			refreshSaved();
			report("Local copy removed. Draft and applied settings are unchanged.");
		});
	save.onclick = () =>
		perform(() => {
			const profile = readDraft();
			if (!calibrationProfiles.save(profile)) return;
			refreshSaved(profile.name);
			report("Profile saved locally. Correction settings are unchanged.");
		});
	addFit.onclick = () =>
		perform(() => {
			entries = addCalibrationFit(
				entries,
				read(),
				channel.selectedIndex,
				[parseVolts(measured1.value), parseVolts(measured2.value)],
				[parseVolts(reference1.value), parseVolts(reference2.value)],
			);
			date = new Date().toISOString();
			clearReadings();
			refreshFits();
			report("Fit added to the draft.");
		});
	use.onclick = () =>
		perform(() => {
			const proposed = read();
			proposed.calibration = readDraft();
			if (!proposed.channels.some((_, i) => externalCorrection(proposed, i)))
				throw new Error(
					"No fit matches the enabled inputs. Change the input settings or add a matching fit.",
				);
			applied = proposed.calibration;
			update();
			report("Profile staged. Apply to use it for new captures.");
		});
	disable.onclick = () => {
		applied = undefined;
		update();
		report("Two-point correction disabled in this setup. Apply to commit.");
	};
	for (const field of [name, reference, ...readings])
		field.onkeydown = (event) => {
			if (event.key !== "Enter" || event.isComposing) return;
			event.preventDefault();
			if (readings.includes(field)) addFit.click();
		};

	return {
		get profile() {
			return applied;
		},
		restore(profile: ExternalCalibration | undefined) {
			applied = profile;
			restoreDraft(profile);
			report("");
			perform(() => refreshSaved(profile?.name));
		},
		refresh(s: Settings) {
			for (const [i, input] of s.channels.entries())
				channel.options[i].disabled = !input.enabled;
			if (!s.channels[channel.selectedIndex]?.enabled)
				channel.selectedIndex = s.channels.findIndex((input) => input.enabled);
			const input = s.channels[channel.selectedIndex];
			const label = input
				? inputLabel(input, timing(s.timeUs).slot)
				: "Enable an input to fit a correction.";
			const inputKey = `${channel.selectedIndex}: ${label}`;
			if (target.dataset.input !== inputKey) {
				clearReadings();
				target.dataset.input = inputKey;
				target.textContent = label;
			}
			addFit.disabled = !input;
			disable.disabled = !applied;
			const status = externalCalibrationStatus(s);
			badge.textContent = `Two-point ${status}`;
			const external = applied
				? `Two-point: “${applied.name}” · ${applied.reference} · ${applied.date.slice(0, 10)}. ${status === "unmatched" ? "No enabled input matches." : `${status} match.`}`
				: "External two-point correction off.";
			const summary = s.calibration?.probeZero
				? `${external} Probe zero is separate (${matchingInputs(s, matchingProbeZero)}). Clear it in Device → Calibration before taking uncorrected readings.`
				: external;
			if (active.textContent !== summary) active.textContent = summary;
		},
	};
}

export function editor(apply: (s: Settings) => void) {
	const dialog = node<HTMLDialogElement>("#config");
	const condition = node("#condition"),
		proposal = node("#proposal"),
		changes = node("#changes");
	let original: Settings | undefined;
	function previewChanges(s: Settings, prior: Settings) {
		const items: string[] = [];
		for (const [i, c] of s.channels.entries()) {
			const old = prior.channels[i];
			if (old.volts !== c.volts)
				items.push(`CH${i + 1} range: ${old.volts} → ${c.volts} V/div`);
		}
		if (s.timeUs !== prior.timeUs)
			items.push(
				`Timebase: ${timeLabel(prior.timeUs)} → ${timeLabel(s.timeUs)} per division`,
			);
		const from = triggerSummary(prior),
			to = triggerSummary(s);
		if (from !== to) items.push(`Trigger: ${from} → ${to}`);
		changes.textContent =
			items.join("\n") || "No range, timebase or trigger changes.";
	}
	const form = node<HTMLFormElement>("#settings");
	const error = node("#config-error"),
		budget = node("#budget");
	const source = node<HTMLSelectElement>("#source"),
		time = node<HTMLSelectElement>("#time"),
		depth = node<HTMLSelectElement>("#depth"),
		level = node<HTMLInputElement>("#level"),
		edge = node<HTMLSelectElement>("#edge"),
		sweep = node<HTMLSelectElement>("#sweep");
	condition.insertAdjacentHTML(
		"beforebegin",
		`<div class="timing" id="alternate-options">
			<label>Alternate source<select id="alternate-source" aria-describedby="condition"><option value="">Off</option></select></label>
			<label>Alternate edge<select id="alternate-edge"><option value="rise">Rising ↑</option><option value="fall">Falling ↓</option></select></label>
			<label>Alternate level (V)<input id="alternate-level" type="text" placeholder="500 mV"></label>
		</div>`,
	);
	const alternateSource = node<HTMLSelectElement>("#alternate-source"),
		alternateEdge = node<HTMLSelectElement>("#alternate-edge"),
		alternateLevel = node<HTMLInputElement>("#alternate-level");
	for (const {
		us,
		converter: { inputs },
	} of timebases) {
		const limit =
			inputs === 4 ? "" : inputs === 1 ? " · 1 input only" : " · 1–2 inputs";
		time.add(new Option(timeLabel(us) + limit, String(us)));
	}
	for (const samples of sampleDepths)
		depth.add(new Option(samples.toLocaleString("en-US"), String(samples)));
	const kind = node<HTMLSelectElement>("#trigger-kind"),
		pre = node<HTMLSelectElement>("#pretrigger"),
		relation = node<HTMLSelectElement>("#pulse-relation"),
		width = node<HTMLInputElement>("#pulse-length"),
		standard = node<HTMLSelectElement>("#video-standard"),
		sync = node<HTMLSelectElement>("#video-sync"),
		line = node<HTMLInputElement>("#video-line");
	for (const pct of positions) pre.add(new Option(`${pct}%`, String(pct)));
	for (const name of pulseRelations) relation.add(new Option(name));
	for (const name of videoSync) sync.add(new Option(name));
	const analog = node("#analog-grid");
	const grid = node("#inputs");
	const rows = defaults.channels.map((_, i) => {
		const label = document.createElement("label");
		const enabled = document.createElement("input");
		enabled.type = "checkbox";
		enabled.id = `enabled${i + 1}`;
		label.append(enabled, `CH${i + 1}`);
		grid.append(label);
		function select(name: string, options: string[]) {
			const el = document.createElement("select");
			el.setAttribute("aria-label", `CH${i + 1} ${name}`);
			for (const option of options) el.add(new Option(option));
			grid.append(el);
			return el;
		}
		const scale = select(
				"range",
				ranges.map((r) => `${r} V/div`),
			),
			coupling = select("coupling", ["DC", "AC"]),
			probe = select(
				"probe",
				probeFactors.map((factor) => `×${factor}`),
			);
		source.add(new Option(`CH${i + 1}`, String(i)));
		alternateSource.add(new Option(`CH${i + 1}`, String(i)));
		const position = document.createElement("input"),
			bandwidth = document.createElement("input");
		position.type = "number";
		position.min = "0";
		position.max = "255";
		position.required = true;
		position.setAttribute("aria-label", `CH${i + 1} zero position`);
		bandwidth.type = "checkbox";
		const labelLimit = document.createElement("label");
		labelLimit.append(bandwidth, "20 MHz");
		bandwidth.setAttribute("aria-label", `CH${i + 1} limit to 20 MHz`);
		analog.append(`CH${i + 1}`, position, labelLimit);
		return { enabled, scale, coupling, probe, position, bandwidth };
	});
	const calibration = calibrationEditor(read, update);
	let probeZero: ProbeZero | undefined;
	const updateTriggerPreview = mountTriggerPreview(node("#trigger-preview"));
	function read(): Settings {
		const roll = sweep.value === "Roll";
		const settings: Settings = {
			channels: rows.map((r) => ({
				enabled: r.enabled.checked,
				volts: ranges[r.scale.selectedIndex],
				ac: r.coupling.value === "AC",
				probe: probeFactors[r.probe.selectedIndex],
				position: r.position.valueAsNumber,
				bandwidth: r.bandwidth.checked,
			})),
			roll,
			timeUs: roll ? 10000 : Number(time.value),
			samples: roll ? 4096 : Number(depth.value),
			source: Number(source.value),
			level: roll ? 0 : parseVolts(level.value),
			falling: edge.value === "fall",
			auto: sweep.value === "Auto",
		};
		const profile = withProbeZero(calibration.profile, probeZero);
		if (profile) settings.calibration = profile;
		if (!roll) settings.pretrigger = Number(pre.value);
		if (!roll && kind.value === "pulse")
			settings.mode = {
				kind: "pulse",
				relation: pulseRelations[relation.selectedIndex],
				widthNs: Math.round(width.valueAsNumber * 1000),
			};
		if (!roll && kind.value === "video")
			settings.mode = {
				kind: "video",
				standard: standard.value === "pal" ? "pal" : "ntsc",
				sync: videoSync[sync.selectedIndex],
				line: sync.value === "Line" ? line.valueAsNumber : 1,
			};
		if (!roll && !settings.mode && alternateSource.value !== "")
			settings.alternate = {
				source: Number(alternateSource.value),
				falling: alternateEdge.value === "fall",
				level: parseVolts(alternateLevel.value),
			};
		return settings;
	}
	function update() {
		for (const [i, row] of rows.entries())
			source.options[i].disabled = !row.enabled.checked;
		if (!rows[source.selectedIndex]?.enabled.checked)
			source.selectedIndex = rows.findIndex((r) => r.enabled.checked);
		for (const [i, row] of rows.entries())
			alternateSource.options[i + 1].disabled =
				!row.enabled.checked || i === source.selectedIndex;
		if (alternateSource.selectedOptions[0]?.disabled)
			alternateSource.value = "";
		const settings = read();
		calibration.refresh(settings);
		const pulse = settings.mode?.kind === "pulse",
			video = settings.mode?.kind === "video";
		kind.disabled = pre.disabled = !!settings.roll;
		node("#pulse-options").hidden = width.disabled = !pulse;
		node("#video-options").hidden = !video;
		line.disabled = !video || sync.value !== "Line";
		node("#alternate-options").hidden = !!settings.mode || !!settings.roll;
		node("#edge-label").textContent = settings.mode ? "Polarity" : "Edge";
		edge.options[0].text = settings.mode ? "Positive" : "Rising ↑";
		edge.options[1].text = settings.mode ? "Negative" : "Falling ↓";
		for (const input of [source, level, edge, time, depth, alternateSource])
			input.disabled = !!settings.roll;
		alternateEdge.disabled = alternateLevel.disabled = !settings.alternate;
		if (settings.roll) {
			time.value = String(settings.timeUs);
			depth.value = String(settings.samples);
		}
		const enabled = settings.channels.filter((c) => c.enabled).length;
		for (const [i, t] of timebases.entries())
			time.options[i].disabled = enabled > t.converter.inputs;
		for (const [i, n] of sampleDepths.entries())
			depth.options[i].disabled = n > maxSamples(enabled);
		const us = intervalUs(settings);
		const rate =
			us === 0.001 ? "1 GS/s" : us > 1 ? `${1000 / us} kS/s` : `${1 / us} MS/s`;
		const duration = timeLabel(us * settings.samples);
		const warning =
			settings.timeUs < 1
				? " · Experimental: interleaving can add small voltage errors."
				: " · BNC range × probe = displayed scale";
		budget.textContent = `${rate} per input · ${us * 1000} ns/sample · ${duration} per ${settings.roll ? "block" : "record"}${warning}`;
		error.textContent = condition.textContent = changes.textContent = "";
		try {
			validate(settings);
			updateTriggerPreview(settings, true);
			if (original) previewChanges(settings, original);
			if (settings.roll) {
				condition.textContent =
					"Roll streams at 25 kS/s without a trigger. Stop keeps only complete blocks.";
				return;
			}
			const crossing = ({
				source,
				falling,
				level,
			}: Pick<Settings, "source" | "falling" | "level">) =>
				`CH${source + 1} ${falling ? "falls below" : "rises above"} ${level} V`;
			if (settings.mode) {
				condition.textContent = `Request ${triggerSummary(settings)}. ${settings.mode.kind === "pulse" ? pulseResolution(settings.mode) : "Video sync is not bench-verified."} ${settings.auto ? "Auto can return an untriggered frame." : "Normal waits until a match or Stop."}`;
				return;
			}
			const alternate = settings.alternate;
			const rule = alternate
				? `Alternating acquisitions during Run: first ${crossing(settings)}, then ${crossing(alternate)}. Only one edge is armed per record.`
				: `Trigger when ${crossing(settings)}.`;
			condition.textContent = settings.auto
				? `${rule} Auto can show an untriggered trace. Timeout: one record duration plus 2 s.`
				: `${rule} Normal waits for the armed edge until you stop.`;
		} catch (e) {
			updateTriggerPreview(settings, false);
			error.textContent = e instanceof Error ? e.message : String(e);
		}
	}
	function populate(s: Settings) {
		probeZero = s.calibration?.probeZero;
		calibration.restore(externalCalibration(s.calibration));
		for (const [i, row] of rows.entries()) {
			const c = s.channels[i];
			row.enabled.checked = c.enabled;
			row.scale.selectedIndex = ranges.indexOf(c.volts);
			row.coupling.selectedIndex = Number(c.ac);
			row.probe.selectedIndex = probeFactors.indexOf(c.probe);
			row.position.valueAsNumber = c.position ?? 128;
			row.bandwidth.checked = !!c.bandwidth;
		}
		kind.value = s.mode?.kind ?? "edge";
		pre.value = String(s.pretrigger ?? 50);
		relation.value = s.mode?.kind === "pulse" ? s.mode.relation : "longer than";
		width.valueAsNumber =
			s.mode?.kind === "pulse" ? s.mode.widthNs / 1000 : 100;
		standard.value = s.mode?.kind === "video" ? s.mode.standard : "pal";
		sync.value = s.mode?.kind === "video" ? s.mode.sync : "All lines";
		line.valueAsNumber = s.mode?.kind === "video" ? s.mode.line : 1;
		source.selectedIndex = s.source;
		time.value = String(s.timeUs);
		depth.value = String(s.samples);
		edge.selectedIndex = Number(s.falling);
		sweep.value = s.roll ? "Roll" : s.auto ? "Auto" : "Normal";
		level.value = String(s.level);
		alternateSource.value = s.alternate ? String(s.alternate.source) : "";
		alternateEdge.selectedIndex = Number(s.alternate?.falling ?? false);
		alternateLevel.value = String(s.alternate?.level ?? 0);
		update();
	}
	form.oninput = update;
	node("#defaults").onclick = () => {
		populate({ ...defaults, calibration: withProbeZero(undefined, probeZero) });
	};
	form.onsubmit = (e) => {
		e.preventDefault();
		update();
		if (error.textContent) return;
		dialog.close();
		apply(read());
	};
	return (s: Settings, prior?: Settings) => {
		original = prior;
		proposal.hidden = !prior;
		node("#settings .primary").textContent = prior ? "Apply settings" : "Apply";
		populate(s);
		node("#settings h2").textContent = prior ? "Autoset preview" : "Setup";
		dialog.showModal();
		node("#settings .settings-body").scrollTop = 0;
	};
}
