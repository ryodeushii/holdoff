import { setupNote } from "./controls.ts";
import { node } from "./dom.ts";
import { parseVolts } from "./level.ts";
import { placeMenu } from "./menu.ts";
import {
	maxSamples,
	probeFactors,
	ranges,
	type Settings,
	sampleDepths,
	timebases,
	timeLabel,
} from "./settings.ts";
import { nominal } from "./units.ts";

type Input = Settings["channels"][number];

/** The always-visible controls for the next acquisition: inputs, time and trigger. */
export function scopeStrip(apply: (next: Settings) => void) {
	const time = node<HTMLSelectElement>("#strip-time"),
		depth = node<HTMLSelectElement>("#strip-depth"),
		source = node<HTMLSelectElement>("#strip-source"),
		sweep = node<HTMLSelectElement>("#strip-sweep"),
		level = node<HTMLInputElement>("#strip-level"),
		edge = node<HTMLButtonElement>("#strip-edge"),
		less = node<HTMLButtonElement>("#time-less"),
		more = node<HTMLButtonElement>("#time-more"),
		options = node("#input-options"),
		coupling = node<HTMLSelectElement>("#input-coupling"),
		probe = node<HTMLSelectElement>("#input-probe"),
		bandwidth = node<HTMLInputElement>("#input-bandwidth"),
		position = node<HTMLInputElement>("#input-position");
	let current: Settings;
	let locked = true;
	let editing = 0;
	let lastWheel = 0;

	function change(edit: (next: Settings) => void) {
		const next = structuredClone(current);
		edit(next);
		apply(next);
		// A rejected change leaves the controls on the settings still in use.
		paint();
	}
	function input(index: number, edit: (input: Input) => void) {
		change((next) => edit(next.channels[index]));
	}
	/** Notches arrive in bursts; each change rearms a running acquisition. */
	function onWheel(target: HTMLElement, step: (direction: -1 | 1) => void) {
		target.addEventListener(
			"wheel",
			(event) => {
				if (locked || !event.deltaY) return;
				event.preventDefault();
				if (event.timeStamp - lastWheel < 120) return;
				lastWheel = event.timeStamp;
				step(event.deltaY < 0 ? -1 : 1);
			},
			{ passive: false },
		);
	}

	const chips = Array.from({ length: 4 }, (_, i) => {
		const name = `CH${i + 1}`;
		const chip = document.createElement("div"),
			toggle = document.createElement("button"),
			range = document.createElement("select"),
			detail = document.createElement("button");
		chip.className = "chip";
		chip.dataset.ch = String(i + 1);
		toggle.textContent = name;
		toggle.onclick = () =>
			change((next) => {
				const target = next.channels[i];
				target.enabled = !target.enabled;
				if (!target.enabled && next.source === i) {
					const other = next.channels.findIndex((c) => c.enabled);
					if (other >= 0) next.source = other;
				}
			});
		range.setAttribute("aria-label", `${name} volts per division at the probe`);
		range.title =
			"Volts per division at the probe. Changing it during Run rearms acquisition.";
		for (const volts of ranges) range.add(new Option("", String(volts)));
		range.onchange = () =>
			input(i, (c) => {
				c.volts = Number(range.value);
			});
		onWheel(chip, (direction) => {
			const next =
				ranges[ranges.indexOf(current.channels[i].volts) + direction];
			if (current.channels[i].enabled && next !== undefined)
				input(i, (c) => {
					c.volts = next;
				});
		});
		detail.className = "input-detail";
		detail.popoverTargetElement = options;
		detail.onclick = (event) => {
			// Moving between inputs keeps the menu open instead of toggling it shut.
			if (options.matches(":popover-open") && editing !== i)
				event.preventDefault();
			editing = i;
			placeMenu(detail, options);
			paint();
		};
		chip.append(toggle, range, detail);
		node("#channels").append(chip);
		return { toggle, range, detail, name };
	});
	for (const factor of probeFactors)
		probe.add(new Option(`×${factor}`, String(factor)));
	coupling.onchange = () =>
		input(editing, (c) => {
			c.ac = coupling.value === "AC";
		});
	probe.onchange = () =>
		input(editing, (c) => {
			c.probe = Number(probe.value);
		});
	bandwidth.onchange = () =>
		input(editing, (c) => {
			c.bandwidth = bandwidth.checked;
		});
	position.onchange = () => {
		if (position.reportValidity())
			input(editing, (c) => {
				c.position = position.valueAsNumber;
			});
	};

	for (const { us } of timebases)
		time.add(
			new Option(
				`${timeLabel(us)}/div${us < 1 ? " · experimental" : ""}`,
				String(us),
			),
		);
	for (const samples of sampleDepths)
		depth.add(
			new Option(`${samples.toLocaleString("en-US")} pts`, String(samples)),
		);
	for (const chip of chips) source.add(new Option(chip.name));
	const enabledInputs = () => current.channels.filter((c) => c.enabled).length;
	function stepTime(direction: -1 | 1) {
		if (locked || current.roll) return;
		const allowed = timebases
			.filter((t) => enabledInputs() <= t.converter.inputs)
			.map((t) => t.us)
			.sort((a, b) => a - b);
		const next = allowed[allowed.indexOf(current.timeUs) + direction];
		if (next !== undefined)
			change((s) => {
				s.timeUs = next;
			});
	}
	less.onclick = () => stepTime(-1);
	more.onclick = () => stepTime(1);
	onWheel(node("#timebase"), stepTime);
	time.onchange = () =>
		change((s) => {
			s.timeUs = Number(time.value);
		});
	depth.onchange = () =>
		change((s) => {
			s.samples = Number(depth.value);
		});
	source.onchange = () =>
		change((s) => {
			s.source = source.selectedIndex;
		});
	edge.onclick = () =>
		change((s) => {
			s.falling = !s.falling;
		});
	function submitLevel() {
		const volts = parseVolts(level.value);
		level.setCustomValidity(
			Number.isFinite(volts) ? "" : "Enter a level such as 500 mV or 1.2 V.",
		);
		if (level.reportValidity() && level.value !== nominal(current.level, "V"))
			change((s) => {
				s.level = volts;
			});
	}
	level.onchange = submitLevel;
	level.onkeydown = (event) => {
		if (event.key === "Enter" && !event.isComposing) {
			event.preventDefault();
			submitLevel();
		}
	};
	sweep.onchange = () =>
		change((s) => {
			s.roll = sweep.value === "Roll";
			s.auto = sweep.value === "Auto";
			if (!s.roll) return;
			// Roll streams one fixed block size without a trigger.
			s.timeUs = 10000;
			s.samples = 4096;
			s.level = 0;
			delete s.mode;
			delete s.alternate;
			delete s.pretrigger;
		});

	function paint() {
		const inputs = enabledInputs();
		for (const [i, { toggle, range, detail, name }] of chips.entries()) {
			const c = current.channels[i];
			toggle.setAttribute("aria-pressed", String(c.enabled));
			toggle.title = `${c.enabled ? "Disable" : "Enable"} ${name}`;
			range.hidden = detail.hidden = !c.enabled;
			for (const [n, volts] of ranges.entries())
				range.options[n].text = nominal(volts * c.probe, "V");
			range.value = String(c.volts);
			const extras = `${c.bandwidth ? " · 20 MHz" : ""}${(c.position ?? 128) !== 128 ? ` · zero ${c.position}` : ""}`;
			detail.textContent = `${c.ac ? "AC" : "DC"} ×${c.probe}${extras ? " +" : ""}`;
			detail.setAttribute(
				"aria-label",
				`${name} options · ${c.ac ? "AC" : "DC"} coupling · ×${c.probe} probe${extras}`,
			);
			toggle.disabled = range.disabled = detail.disabled = locked;
			source.options[i].disabled = !c.enabled;
		}
		const shown = current.channels[editing];
		node("#input-options-title").textContent = `${chips[editing].name} input`;
		coupling.value = shown.ac ? "AC" : "DC";
		probe.value = String(shown.probe);
		bandwidth.checked = !!shown.bandwidth;
		position.valueAsNumber = shown.position ?? 128;
		for (const [n, t] of timebases.entries())
			time.options[n].disabled = inputs > t.converter.inputs;
		for (const [n, samples] of sampleDepths.entries())
			depth.options[n].disabled = samples > maxSamples(inputs);
		time.value = String(current.timeUs);
		depth.value = String(current.samples);
		source.selectedIndex = current.source;
		sweep.value = current.roll ? "Roll" : current.auto ? "Auto" : "Normal";
		level.value = nominal(current.level, "V");
		level.setCustomValidity("");
		const kind = current.mode ? "polarity" : "edge";
		const direction = current.mode
			? current.falling
				? "negative"
				: "positive"
			: current.falling
				? "falling"
				: "rising";
		edge.textContent = current.falling ? "↓" : "↑";
		edge.title = `Trigger ${kind}: ${direction}. Activate to switch.`;
		edge.setAttribute("aria-label", edge.title);
		node("#strip-note").textContent = setupNote(current);
		const untriggered = locked || !!current.roll;
		for (const control of [time, depth, less, more, source, edge, level])
			control.disabled = untriggered;
		sweep.disabled = locked;
		for (const control of [coupling, probe, bandwidth, position])
			control.disabled = locked;
	}
	return {
		render(settings: Settings, disabled: boolean, differs: boolean) {
			current = settings;
			locked = disabled;
			node("#next-run").hidden = !differs;
			paint();
		},
		stepTime,
	};
}
