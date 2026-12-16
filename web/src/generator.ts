import { points, validTable, type WaveTable } from "./arb.ts";
import { arbEditor } from "./arb-editor.ts";
import {
	cycleLimits,
	durationMs,
	type Generator,
	maxCycles,
	maxHz,
	maxPeak,
	minHz,
	minVpp,
	preset,
	shapes,
	voltage,
} from "./burst.ts";
import { node } from "./dom.ts";
import type { Experiment } from "./experiment-file.ts";
import type { OutputState } from "./output.ts";
import { presets } from "./presets.ts";
import type { SweepPlan, SweepPoint } from "./sweep.ts";
import { sweepPanel } from "./sweep-panel.ts";

const draftKey = "hantek.generator";
const frequencyUnits = ["Hz", "kHz", "MHz"] as const;

function shiftDecimal(value: string, places: number) {
	if (!value) return NaN;
	const [digits, exponent = "0"] = value.toLowerCase().split("e");
	return Number(`${digits}e${Number(exponent) + places}`);
}

function frequencyText(hz: number) {
	const index = hz >= 1e6 ? 2 : hz >= 1e3 ? 1 : 0;
	return `${hz / 10 ** (index * 3)} ${frequencyUnits[index]}`;
}

function durationText(ms: number) {
	if (ms >= 1000) return `${Number((ms / 1000).toPrecision(6))} s`;
	if (ms >= 1) return `${Number(ms.toPrecision(6))} ms`;
	if (ms >= 0.001) return `${Number((ms * 1000).toPrecision(6))} µs`;
	return `${Number((ms * 1e6).toPrecision(6))} ns`;
}

const wholeHz = (hz: number) =>
	Number.isInteger(hz) && hz >= minHz && hz <= maxHz;
const outputLabels = {
	Off: "Generator idle in this tab",
	Starting: "Output starting",
	Active: "Output active",
	Stopping: "Output stopping",
	Unknown: "Output state unknown",
};

function sameWaveform(a: Generator, b: Generator) {
	return (
		a.shape === b.shape &&
		(a.shape !== "Arbitrary" || a.table === b.table) &&
		a.hz === b.hz &&
		a.vpp === b.vpp &&
		a.offset === b.offset &&
		(a.phase ?? 0) === (b.phase ?? 0) &&
		(a.shape !== "Square" || (a.duty ?? 50) === (b.duty ?? 50)) &&
		(a.shape !== "Triangle" || (a.symmetry ?? 50) === (b.symmetry ?? 50)) &&
		(a.shape !== "Staircase" || (a.steps ?? 8) === (b.steps ?? 8))
	);
}

function previewPath(g: Generator, scale: number) {
	const x = (t: number) => (256 * t).toFixed(3);
	const y = (t: number) => (60 - (50 * voltage(g, t)) / scale).toFixed(2);
	if (g.shape === "Arbitrary") {
		let path = `M0 ${y(0)}`;
		for (let i = 1; i <= points; i++) path += `L${i / 8} ${y(i / points)}`;
		return path;
	}
	if (g.shape === "Sine") {
		let path = `M0 ${y(0)}`;
		for (let i = 1; i <= 256; i++) path += `L${2 * i} ${y(i / 128)}`;
		return path;
	}

	const shift = (g.phase ?? 0) / 360;
	const corners = [0];
	if (g.shape === "Square") corners.push((g.duty ?? 50) / 100);
	if (g.shape === "Triangle") corners.push((g.symmetry ?? 50) / 100);
	if (g.shape === "Staircase") {
		const steps = g.steps ?? 8;
		for (let i = 1; i < steps; i++) corners.push(i / steps);
	}
	const stops = [0, 2];
	for (const corner of corners) {
		const edge = corner < shift ? 1 + corner - shift : corner - shift;
		if (edge > 0) stops.push(edge, 1 + edge);
		else stops.push(1);
	}
	stops.sort((a, b) => a - b);

	const flat = g.shape === "Square" || g.shape === "Staircase";
	// Sample just inside each sloped segment to draw both sides of a wrap.
	const inset = 1e-10;
	const level = (from: number, to: number) =>
		flat ? y((from + to) / 2) : y(from + inset);
	const first = level(0, stops[1]);
	let path = `M0 ${first}`;
	for (let i = 1; i < stops.length; i++) {
		const to = stops[i];
		if (i > 1) path += `V${level(stops[i - 1], to)}`;
		path += flat ? `H${x(to)}` : `L${x(to)} ${y(to - inset)}`;
	}
	if (g.shape !== "Triangle" && corners.includes(shift)) path += `V${first}`;
	return path;
}

function waveformDetails(g: Generator) {
	let details = ` · ${g.phase ?? 0}° phase`;
	if (g.shape === "Arbitrary" && g.table)
		details += ` · ${g.table.name} · 4,096 samples`;
	if (g.shape === "Square") {
		const duty = g.duty ?? 50;
		details += ` · ${duty}% duty · ${durationText((10 * duty) / g.hz)} high`;
	} else if (g.shape === "Triangle") {
		details += ` · ${g.symmetry ?? 50}% rise`;
	} else if (g.shape === "Staircase") {
		details += ` · ${g.steps ?? 8} steps`;
	}
	return details;
}

export function generator(
	available: boolean,
	launch: (settings: Generator, continuous: boolean) => void,
	stopOutput: () => void,
	capture: Parameters<typeof arbEditor>[1],
	runSweep: (
		plan: SweepPlan,
		wave: Generator,
		progress: (point: SweepPoint) => void,
	) => Promise<void>,
) {
	const panel = node("#generator-panel");
	const form = node<HTMLFormElement>("#generator-form");
	const mode = node<HTMLSelectElement>("#generator-mode");
	const shape = node<HTMLSelectElement>("#shape");
	const input = (id: string) => node<HTMLInputElement>(`#${id}`);
	const button = (id: string) => node<HTMLButtonElement>(`#${id}`);
	const frequency = input("frequency"),
		unit = node<HTMLSelectElement>("#frequency-unit"),
		vpp = input("amplitude"),
		offset = input("offset"),
		duty = input("generator-duty"),
		pulse = input("generator-pulse-width"),
		symmetry = input("generator-symmetry"),
		phase = input("generator-phase"),
		steps = input("generator-steps"),
		cycles = input("cycles"),
		loopback = node<HTMLSelectElement>("#loopback"),
		wired = input("wired");
	const numbers = [
		frequency,
		vpp,
		offset,
		duty,
		symmetry,
		phase,
		steps,
		cycles,
	];
	const fields = [mode, shape, ...numbers, unit, loopback];
	const live = node("#active-output"),
		liveLabel = node("#output-summary"),
		liveStop = button("output-stop");
	liveStop.onclick = stopOutput;
	const preview = node("#wave-preview"),
		plot = node("#wave-plot"),
		scaleLabel = node("#wave-scale"),
		summary = node("#wave-summary"),
		mapped = node("#frequency-mapped"),
		cycleHint = node("#generator-cycle-limit"),
		hint = node("#generator-hint"),
		state = node("#generator-state"),
		indicator = node("#generator-indicator"),
		toggle = button("generator"),
		action = button("generator-action"),
		stop = button("generator-stop");
	const cyclesField = node("#generator-cycles-field"),
		loopbackField = node("#generator-loopback-field"),
		wiring = node("#loopback-wiring"),
		wireLabel = node("#wire-label"),
		external = node("#external-info");
	node("#generator-offline").hidden = available;
	for (const name of shapes) shape.add(new Option(name));
	for (const name of frequencyUnits) unit.add(new Option(name));
	node("#frequency-limits").textContent =
		`${frequencyText(minHz)}–${frequencyText(maxHz)} in whole Hz`;
	node("#voltage-limits").textContent =
		`${minVpp}–${2 * maxPeak} Vpp · Keep both peaks within ±${maxPeak} V`;
	vpp.min = String(minVpp);
	vpp.max = String(2 * maxPeak);
	offset.min = String(-maxPeak);
	offset.max = String(maxPeak);
	let output: OutputState = "Off";
	let active: Generator | undefined;
	let requestedBurst: Generator | undefined;
	let busy = false;
	let running = false;
	let valid = false;
	let draft: Generator;
	let continuous = true;
	let frequencyPlaces = 0;
	let cyclesEdited = false;
	let editingPulse = false;
	let table: WaveTable | undefined;
	const arbRoot = node("#arb-editor");
	const updateSource = arbEditor(arbRoot, capture, (wave) => {
		table = wave;
		wired.checked = false;
		refreshDraft();
		saveDraft();
	});

	const sweeps = sweepPanel(node("#sweep-panel"), async (plan, repeat) => {
		if (!sweepReady()) return;
		const wave = draft;
		if (
			repeat &&
			!window.confirm(
				`Turn on ${wave.shape.toLowerCase()} output at ${plan.start.toLocaleString("en-US")} Hz for one point?\n\n` +
					`${wave.vpp} Vpp · ${wave.offset} V DC requested. Uses the current input ranges, CH${plan.reference} as reference and CH${plan.response} as response, with ${plan.dwellMs} ms dwell and at least ${plan.minimumCycles} measured cycles.\n\n` +
					"Actual peaks can exceed the requested levels. Check the connected device’s limits. Use Stop output to cancel.",
			)
		)
			return;
		sweeps.begin(wave, plan, repeat);
		try {
			await runSweep(plan, wave, sweeps.append);
			sweeps.finish();
		} catch (error) {
			sweeps.finish(error instanceof Error ? error.message : String(error));
		}
	});
	function sweepReady() {
		return (
			available &&
			continuous &&
			valid &&
			(draft.shape === "Sine" || draft.shape === "Square") &&
			output === "Off" &&
			!busy
		);
	}
	function updateFrequencyUnit() {
		const places = unit.selectedIndex * 3;
		if (places !== frequencyPlaces && frequency.value)
			frequency.value = String(
				shiftDecimal(frequency.value, frequencyPlaces - places),
			);
		frequencyPlaces = places;
		const scale = 10 ** places;
		frequency.min = String(minHz / scale);
		frequency.max = String(maxHz / scale);
		frequency.step = String(1 / scale);
	}

	function updateCycles(hz: number, capture: boolean, suggest: boolean) {
		if (!wholeHz(hz)) {
			cycleHint.textContent =
				"Enter a valid frequency to see the cycle limits.";
			cycles.removeAttribute("min");
			cycles.max = String(maxCycles);
			return;
		}
		const { min, max } = cycleLimits(hz, capture);
		cycles.min = String(min);
		cycles.max = String(max);
		if (min > max) {
			cycleHint.textContent = capture
				? "Loopback is unavailable at this frequency. Use Output only or change the frequency."
				: "One cycle exceeds 250 ms. Use Continuous or increase the frequency.";
			return;
		}
		if (suggest && !cyclesEdited) {
			const suggested = Math.round((hz * preset.cycles) / preset.hz);
			cycles.valueAsNumber = Math.max(min, Math.min(max, suggested));
		}
		const shortest = durationText((1000 * min) / hz);
		cycleHint.textContent =
			min === max
				? `${min} ${min === 1 ? "cycle" : "cycles"} · ${shortest}`
				: `${min.toLocaleString("en-US")}–${max.toLocaleString("en-US")} cycles · ${shortest}–${durationText((1000 * max) / hz)}`;
	}

	function updatePulse(hz: number) {
		if (!wholeHz(hz)) {
			pulse.value = "";
			return true;
		}
		const step = 10_000 / hz;
		pulse.min = pulse.step = String(step);
		pulse.max = String(99 * step);
		if (editingPulse) {
			const width = pulse.valueAsNumber;
			if (!(width >= step && width <= 99 * step)) return false;
			duty.valueAsNumber = Math.round(width / step);
		} else {
			const percent = duty.valueAsNumber;
			pulse.value =
				Number.isInteger(percent) && percent >= 1 && percent <= 99
					? String(step * percent)
					: "";
		}
		return true;
	}

	function showField(
		field: HTMLInputElement | HTMLSelectElement,
		shown: boolean,
	) {
		field.disabled = !shown;
		if (field.parentElement) field.parentElement.hidden = !shown;
	}

	function syncActions() {
		sweeps.update(sweepReady(), draft);
		const applied = output === "Active" ? active : undefined;
		const changed = applied !== undefined && !sameWaveform(draft, applied);
		if (continuous) action.textContent = applied ? "Apply" : "Start output";
		else
			action.textContent =
				draft.loopback === null ? "Send one burst" : "Send and capture";
		let reason = "";
		if (output === "Unknown")
			reason =
				"Shutdown not confirmed. Unplug USB power before changing cables.";
		else if (busy && (!running || !continuous))
			reason = running
				? "Stop scope acquisition before sending a burst."
				: "Wait for the scope to finish its current operation.";
		else if (!continuous && applied)
			reason = "Stop continuous output before sending a burst.";
		else if (continuous && applied && valid)
			reason = changed
				? "Apply sends the new settings to the active output."
				: "Output matches these settings. Edit the waveform to apply a change.";
		hint.hidden = !reason;
		hint.textContent = reason;
		action.disabled =
			!available ||
			!valid ||
			(draft.loopback !== null && !wired.checked) ||
			(busy && (!running || !continuous)) ||
			(output !== "Off" && !(continuous && changed));
		stop.disabled = liveStop.disabled =
			!available ||
			output === "Off" ||
			output === "Stopping" ||
			output === "Unknown";
	}

	function refreshDraft(suggestCycles = false) {
		continuous = mode.value === "continuous";
		const selectedShape = shapes[shape.selectedIndex];
		const square = selectedShape === "Square";
		const triangle = selectedShape === "Triangle";
		const staircase = selectedShape === "Staircase";
		const arbitrary = selectedShape === "Arbitrary";
		arbRoot.hidden = !arbitrary;
		const hz = shiftDecimal(frequency.value, frequencyPlaces);
		const channel =
			!continuous && loopback.value ? Number(loopback.value) : null;
		if (arbitrary) {
			arbRoot.dataset.replayHz = String(hz);
			updateSource();
		}
		if (!continuous) updateCycles(hz, channel !== null, suggestCycles);
		const validPulse = !square || updatePulse(hz);
		draft = {
			shape: selectedShape,
			hz,
			vpp: vpp.valueAsNumber,
			offset: offset.valueAsNumber,
			cycles: cycles.valueAsNumber,
			loopback: channel,
			phase: phase.valueAsNumber,
			...(square ? { duty: duty.valueAsNumber } : {}),
			...(triangle ? { symmetry: symmetry.valueAsNumber } : {}),
			...(staircase ? { steps: steps.valueAsNumber } : {}),
			...(arbitrary ? { table } : {}),
		};
		showField(duty, square);
		showField(pulse, square);
		pulse.disabled = !square || !wholeHz(hz);
		showField(symmetry, triangle);
		showField(steps, staircase);
		cycles.disabled = cyclesField.hidden = cycleHint.hidden = continuous;
		loopback.disabled = loopbackField.hidden = continuous;
		mapped.textContent = wholeHz(hz)
			? `${hz.toLocaleString("en-US")} Hz · ${durationText(1000 / hz)} period`
			: "";
		external.hidden = draft.loopback !== null;
		wired.disabled = wiring.hidden = !external.hidden;
		if (draft.loopback !== null)
			wireLabel.textContent = `I connected generator OUT directly to CH${draft.loopback} by BNC with no other circuit on that input.`;

		valid = false;
		try {
			if (!validPulse)
				throw new Error("Enter a pulse width from 1% to 99% of the period.");
			const duration = durationMs(draft, continuous);
			const low = draft.offset - draft.vpp / 2;
			const high = draft.offset + draft.vpp / 2;
			const scale = Math.ceil(Math.max(-low, high) * 10) / 10;
			preview.setAttribute("d", previewPath(draft, scale));
			scaleLabel.textContent = `${arbitrary ? "1 cycle + wrap" : "2 cycles"} · ±${scale} V`;
			plot.setAttribute(
				"aria-label",
				`${arbitrary ? "One requested period including wrap" : "Two requested cycles"}, centered at 0 V, full scale ±${scale} V`,
			);
			const timing = continuous ? "" : ` · ${durationText(duration)} burst`;
			summary.textContent = `${low.toFixed(3)} to ${high.toFixed(3)} V${timing}${waveformDetails(draft)}`;
			summary.removeAttribute("data-error");
			valid = true;
		} catch (error) {
			preview.removeAttribute("d");
			scaleLabel.textContent = "No preview";
			plot.setAttribute("aria-label", "Waveform preview unavailable");
			summary.dataset.error = "true";
			summary.textContent =
				error instanceof Error ? error.message : String(error);
		}
		syncActions();
	}

	function restorePreset(wave: Generator = preset) {
		shape.value = wave.shape;
		frequency.valueAsNumber = wave.hz / 10 ** frequencyPlaces;
		vpp.valueAsNumber = wave.vpp;
		offset.valueAsNumber = wave.offset;
		duty.valueAsNumber = wave.duty ?? 50;
		symmetry.valueAsNumber = wave.symmetry ?? 50;
		phase.valueAsNumber = wave.phase ?? 0;
		steps.valueAsNumber = wave.steps ?? 8;
		cycles.valueAsNumber = wave.cycles;
		table = wave.table;
		cyclesEdited = editingPulse = false;
	}
	function restoreDraft({ wave, continuous: repeat }: Experiment["generator"]) {
		mode.value = repeat ? "continuous" : "burst";
		restorePreset(wave);
		cyclesEdited = !repeat;
		loopback.value = wave.loopback === null ? "" : String(wave.loopback);
		wired.checked = false;
		refreshDraft();
		saveDraft();
	}
	function saveDraft() {
		try {
			localStorage.setItem(
				draftKey,
				JSON.stringify({
					...Object.fromEntries(fields.map((field) => [field.id, field.value])),
					table: draft.table,
					cyclesEdited,
				}),
			);
		} catch {
			// The draft still works when storage is disabled.
		}
	}
	restorePreset();
	try {
		const saved = JSON.parse(localStorage.getItem(draftKey) ?? "null");
		if (validTable(saved?.table)) table = saved.table;
		for (const field of fields) {
			const value = saved?.[field.id];
			if (typeof value !== "string") continue;
			if (
				field instanceof HTMLSelectElement &&
				!Array.from(field.options).some((option) => option.value === value)
			)
				continue;
			field.value = value;
		}
		frequencyPlaces = unit.selectedIndex * 3;
		cyclesEdited =
			typeof saved?.cyclesEdited === "boolean"
				? saved.cyclesEdited
				: typeof saved?.cycles === "string" &&
					saved.cycles !== String(preset.cycles);
	} catch {
		// Use the preset if the saved draft cannot be read.
	}
	updateFrequencyUnit();
	wired.checked = false;
	refreshDraft(true);
	button("generator-reset").onclick = () => {
		restorePreset();
		wired.checked = false;
		refreshDraft(true);
		saveDraft();
	};
	form.oninput = (event) => {
		if (
			event.target instanceof Element &&
			event.target.closest("#arb-editor,#presets")
		)
			return;
		if (event.target === wired) {
			syncActions();
			return;
		}
		const field = event.target;
		if (field === unit) updateFrequencyUnit();
		if (field === cycles) cyclesEdited = true;
		if (field === pulse) editingPulse = true;
		else if (field === duty || field === frequency || field === shape)
			editingPulse = false;
		wired.checked = false;
		refreshDraft(field === mode || field === frequency || field === loopback);
		saveDraft();
	};
	pulse.onchange = () => {
		const hz = shiftDecimal(frequency.value, frequencyPlaces);
		if (!updatePulse(hz)) return;
		editingPulse = false;
		updatePulse(hz);
	};
	for (const field of [...numbers, pulse]) {
		field.onwheel = (event) => {
			if (
				document.activeElement !== field ||
				event.ctrlKey ||
				!event.deltaY ||
				Number(field.min) > Number(field.max)
			)
				return;
			event.preventDefault();
			const before = field.value;
			const steps = event.shiftKey ? 10 : 1;
			if (event.deltaY < 0) field.stepUp(steps);
			else field.stepDown(steps);
			if (field.value !== before)
				field.dispatchEvent(new Event("input", { bubbles: true }));
		};
	}
	presets(() => {
		if (!valid) throw new Error("Correct the waveform settings before saving.");
		return { wave: draft, continuous };
	}, restoreDraft);
	form.onsubmit = (event) => event.preventDefault();
	action.onclick = () => {
		if (action.disabled) return;
		requestedBurst = continuous ? undefined : draft;
		wired.checked = false;
		syncActions();
		launch(draft, continuous);
	};
	stop.onclick = () => {
		if (!stop.disabled) stopOutput();
	};

	const nav = node("nav");
	const heading = node(".generator-heading");
	const title = node("#generator-title");
	const transport = node(".transport");
	const place = button("generator-place"),
		collapse = button("generator-collapse"),
		close = button("generator-close");
	const mobile = matchMedia("(max-width: 680px)");
	const margin = 12;
	let remoteOpen = false;
	let collapsed = false;
	let scopeMode = document.body.dataset.mode ?? "bench";
	let position: { x: number; y: number } | undefined;
	let drag: { id: number; x: number; y: number } | undefined;
	let topBound = margin;

	function positionRemote() {
		if (!position || mobile.matches) return;
		const rightBound =
			document.documentElement.clientWidth - panel.offsetWidth - margin;
		const bottomBound = window.innerHeight - panel.offsetHeight - margin;
		const left = Math.max(margin, Math.min(position.x, rightBound));
		const top = Math.max(topBound, Math.min(position.y, bottomBound));
		panel.style.setProperty("--generator-left", `${left}px`);
		panel.style.setProperty("--generator-top", `${top}px`);
	}
	function fitRemote() {
		if (panel.hidden || panel.dataset.surface !== "remote") return;
		topBound = Math.max(
			margin,
			Math.ceil(transport.getBoundingClientRect().bottom + margin),
		);
		panel.style.setProperty("--generator-top-bound", `${topBound}px`);
		positionRemote();
	}
	function showPanel() {
		const docked = document.body.dataset.mode === "generator";
		panel.dataset.surface = docked ? "tab" : "remote";
		panel.hidden = !docked && !remoteOpen;
		form.hidden = !docked && collapsed;
		close.hidden = collapse.hidden = docked;
		place.textContent = docked ? "Float remote" : "Dock in tab";
		collapse.textContent = collapsed ? "Expand" : "Collapse";
		collapse.setAttribute("aria-expanded", String(!form.hidden));
		toggle.setAttribute("aria-expanded", String(!panel.hidden));
		fitRemote();
	}
	function closeRemote() {
		remoteOpen = false;
		wired.checked = false;
		syncActions();
		showPanel();
		toggle.focus();
	}
	nav.addEventListener("click", (event) => {
		if (
			!(event.target instanceof Element) ||
			!event.target.closest("button[data-mode]")
		)
			return;
		const current = document.body.dataset.mode;
		if (current && current !== "generator") scopeMode = current;
		showPanel();
	});
	toggle.onclick = () => {
		if (document.body.dataset.mode === "generator") {
			title.focus({ preventScroll: true });
		} else if (remoteOpen) closeRemote();
		else {
			remoteOpen = true;
			showPanel();
			title.focus({ preventScroll: true });
		}
	};
	place.onclick = () => {
		const docked = panel.dataset.surface === "tab";
		remoteOpen = docked;
		const destination = docked ? scopeMode : "generator";
		nav
			.querySelector<HTMLButtonElement>(`[data-mode="${destination}"]`)
			?.click();
		place.focus({ preventScroll: true });
	};
	close.onclick = closeRemote;
	collapse.onclick = () => {
		collapsed = !collapsed;
		showPanel();
	};
	panel.onkeydown = (event) => {
		if (event.key === "Escape" && panel.dataset.surface === "remote") {
			event.preventDefault();
			closeRemote();
		}
	};
	heading.onpointerdown = (event) => {
		if (
			!event.isPrimary ||
			event.button !== 0 ||
			mobile.matches ||
			panel.dataset.surface !== "remote" ||
			(event.target instanceof Element && event.target.closest("button"))
		)
			return;
		const rect = panel.getBoundingClientRect();
		drag = {
			id: event.pointerId,
			x: event.clientX - rect.left,
			y: event.clientY - rect.top,
		};
		heading.setPointerCapture(event.pointerId);
	};
	heading.onpointermove = (event) => {
		if (
			!drag ||
			event.pointerId !== drag.id ||
			mobile.matches ||
			panel.dataset.surface !== "remote" ||
			panel.hidden
		)
			return;
		position = { x: event.clientX - drag.x, y: event.clientY - drag.y };
		positionRemote();
		panel.dataset.positioned = "";
	};
	heading.onlostpointercapture = (event) => {
		if (event.pointerId === drag?.id) drag = undefined;
	};
	window.addEventListener("resize", fitRemote);
	window.addEventListener("scroll", fitRemote, { passive: true });
	const observer = new ResizeObserver(fitRemote);
	observer.observe(transport);
	observer.observe(panel);
	showPanel();

	return {
		readSetup(): Pick<Experiment, "generator" | "sweep"> {
			if (!valid)
				throw new Error(
					`Correct the generator draft before saving: ${summary.textContent}`,
				);
			return {
				generator: { wave: { ...draft, table }, continuous },
				sweep: sweeps.readSetup(),
			};
		},
		restoreSetup({
			generator,
			sweep,
		}: Pick<Experiment, "generator" | "sweep">) {
			restoreDraft(generator);
			sweeps.restoreSetup(sweep);
		},
		update(
			next: OutputState,
			waveform: Generator | undefined,
			scopeBusy: boolean,
			scopeRunning: boolean,
		) {
			if (
				output === next &&
				active === waveform &&
				busy === scopeBusy &&
				running === scopeRunning
			)
				return;
			if (output !== next) {
				output = next;
				const label = outputLabels[next];
				state.textContent = label;
				state.dataset.output = toggle.dataset.output = next;
				indicator.textContent =
					next === "Active" ? "On" : next === "Off" ? "Idle" : next;
				toggle.setAttribute("aria-label", `Generator remote · ${label}`);
			}
			live.hidden = next === "Off";
			if (next === "Off") requestedBurst = undefined;
			const applied = waveform ?? requestedBurst;
			liveLabel.textContent =
				next === "Unknown"
					? "Output unknown · Disconnect USB power"
					: next === "Active" && applied
						? `${waveform ? "Output on" : `Burst on · ${applied.cycles} cycles`} · ${applied.shape} · ${frequencyText(applied.hz)} · ${applied.vpp} Vpp · ${applied.offset} V DC${waveformDetails(applied)}`
						: outputLabels[next];
			active = waveform;
			busy = scopeBusy;
			running = scopeRunning;
			syncActions();
		},
	};
}
