import {
	durationMs,
	type Generator,
	preset,
	shapes,
	voltage,
} from "./burst.ts";
import type { OutputState } from "./output.ts";
import { node } from "./workspace.ts";

const draftKey = "hantek.generator";
const outputLabels = {
	Off: "Output off",
	Starting: "Output starting",
	Active: "Output active",
	Stopping: "Output stopping",
	Unknown: "Output state unknown",
};

function sameWaveform(a: Generator, b: Generator) {
	return (
		a.shape === b.shape &&
		a.hz === b.hz &&
		a.vpp === b.vpp &&
		a.offset === b.offset &&
		(a.shape !== "Square" || (a.duty ?? 50) === (b.duty ?? 50))
	);
}

function previewPath(g: Generator) {
	const y = (phase: number) => (60 - 100 * voltage(g, phase)).toFixed(2);
	if (g.shape === "Square") {
		const high = y(0),
			low = y(1),
			edge = (256 * (g.duty ?? 50)) / 100;
		return `M0 ${high}H${edge}V${low}H256V${high}H${256 + edge}V${low}H512V${high}`;
	}
	let path = `M0 ${y(0)}`;
	for (let cycle = 0; cycle < 2; cycle++) {
		const start = cycle * 256;
		if (cycle) path += `L${start} ${y(0)}`;
		for (let i = 2; i < 256; i += 2) path += `L${start + i} ${y(i / 256)}`;
		path += `L${start + 256} ${y(1)}`;
	}
	return path;
}

export function generator(
	available: boolean,
	launch: (settings: Generator, continuous: boolean) => void,
	stopOutput: () => void,
) {
	const panel = node("#generator-panel");
	const form = node<HTMLFormElement>("#generator-form");
	const mode = node<HTMLSelectElement>("#generator-mode");
	const shape = node<HTMLSelectElement>("#shape");
	const input = (id: string) => node<HTMLInputElement>(`#${id}`);
	const button = (id: string) => node<HTMLButtonElement>(`#${id}`);
	const hz = input("frequency"),
		vpp = input("amplitude"),
		offset = input("offset"),
		duty = input("generator-duty"),
		cycles = input("cycles"),
		loopback = node<HTMLSelectElement>("#loopback"),
		wired = input("wired");
	const fields = [mode, shape, hz, vpp, offset, duty, cycles, loopback];
	const live = node("#active-output"),
		liveLabel = node("#output-summary"),
		liveStop = button("output-stop");
	liveStop.onclick = stopOutput;
	const preview = node("#wave-preview"),
		summary = node("#wave-summary"),
		hint = node("#generator-hint"),
		state = node("#generator-state"),
		indicator = node("#generator-indicator"),
		toggle = button("generator"),
		action = button("generator-action"),
		stop = button("generator-stop");
	const dutyField = node("#generator-duty-field"),
		cyclesField = node("#generator-cycles-field"),
		loopbackField = node("#generator-loopback-field"),
		wiring = node("#loopback-wiring"),
		wireLabel = node("#wire-label"),
		external = node("#external-info");
	node("#generator-offline").hidden = available;
	for (const name of shapes) shape.add(new Option(name));
	let output: OutputState = "Off";
	let active: Generator | undefined;
	let busy = false;
	let running = false;
	let valid = false;
	let draft: Generator;
	let continuous = true;

	function syncActions() {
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

	function refreshDraft() {
		continuous = mode.value === "continuous";
		const square = shape.value === "Square";
		draft = {
			shape: shapes[shape.selectedIndex],
			hz: hz.valueAsNumber,
			vpp: vpp.valueAsNumber,
			offset: offset.valueAsNumber,
			cycles: cycles.valueAsNumber,
			loopback: !continuous && loopback.value ? Number(loopback.value) : null,
			...(square ? { duty: duty.valueAsNumber } : {}),
		};
		duty.disabled = dutyField.hidden = !square;
		cycles.disabled = cyclesField.hidden = continuous;
		loopback.disabled = loopbackField.hidden = continuous;
		external.hidden = draft.loopback !== null;
		wired.disabled = wiring.hidden = !external.hidden;
		if (draft.loopback !== null)
			wireLabel.textContent = `I connected generator OUT directly to CH${draft.loopback} by BNC with no other circuit on that input.`;

		valid = false;
		try {
			const duration = durationMs(draft, continuous);
			preview.setAttribute("d", previewPath(draft));
			const low = (draft.offset - draft.vpp / 2).toFixed(3);
			const high = (draft.offset + draft.vpp / 2).toFixed(3);
			const timing = continuous
				? `${Number((1000 / draft.hz).toFixed(3))} ms period`
				: `${Number(duration.toFixed(2))} ms burst`;
			const pulse = square ? ` · ${draft.duty}% high` : "";
			summary.textContent = `${low} to ${high} V · ${timing}${pulse}`;
			summary.removeAttribute("data-error");
			valid = true;
		} catch (error) {
			preview.removeAttribute("d");
			summary.dataset.error = "true";
			summary.textContent =
				error instanceof Error ? error.message : String(error);
		}
		syncActions();
	}

	function restorePreset() {
		shape.value = preset.shape;
		hz.valueAsNumber = preset.hz;
		vpp.valueAsNumber = preset.vpp;
		offset.valueAsNumber = preset.offset;
		duty.valueAsNumber = preset.duty ?? 50;
		cycles.valueAsNumber = preset.cycles;
	}
	function saveDraft() {
		try {
			localStorage.setItem(
				draftKey,
				JSON.stringify(
					Object.fromEntries(fields.map((field) => [field.id, field.value])),
				),
			);
		} catch {
			// The draft still works when storage is disabled.
		}
	}
	restorePreset();
	try {
		const saved = JSON.parse(localStorage.getItem(draftKey) ?? "null");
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
	} catch {
		// Use the preset if the saved draft cannot be read.
	}
	wired.checked = false;
	refreshDraft();
	button("generator-reset").onclick = () => {
		restorePreset();
		wired.checked = false;
		refreshDraft();
		saveDraft();
	};
	form.oninput = (event) => {
		if (event.target === wired) {
			syncActions();
			return;
		}
		wired.checked = false;
		refreshDraft();
		saveDraft();
	};
	for (const field of [hz, vpp, offset, duty, cycles]) {
		field.onwheel = (event) => {
			if (document.activeElement !== field || event.ctrlKey || !event.deltaY)
				return;
			event.preventDefault();
			const step = field === vpp || field === offset ? 0.001 : 1;
			const delta = Math.sign(event.deltaY) * (event.shiftKey ? 10 : 1) * step;
			field.valueAsNumber = Number(
				Math.max(
					Number(field.min),
					Math.min(Number(field.max), field.valueAsNumber - delta),
				).toFixed(3),
			);
			field.dispatchEvent(new Event("input", { bubbles: true }));
		};
	}
	form.onsubmit = (event) => event.preventDefault();
	action.onclick = () => {
		if (action.disabled) return;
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
				indicator.textContent = next === "Active" ? "On" : next;
				toggle.setAttribute("aria-label", `Generator remote · ${label}`);
			}
			live.hidden = next === "Off";
			liveLabel.textContent =
				next === "Unknown"
					? "Output unknown · Disconnect USB power"
					: next === "Active" && waveform
						? `Output on · ${waveform.shape} · ${waveform.hz} Hz · ${waveform.vpp} Vpp · ${waveform.offset} V DC${waveform.shape === "Square" ? ` · ${waveform.duty ?? 50}% duty` : ""}`
						: outputLabels[next];
			active = waveform;
			busy = scopeBusy;
			running = scopeRunning;
			syncActions();
		},
	};
}
