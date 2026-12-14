import { measure } from "./measure.ts";
import type { Frame } from "./record.ts";
import {
	defaults,
	intervalUs,
	ranges,
	type Settings,
	sampleDepths,
	times,
	validate,
} from "./settings.ts";
import { node } from "./workspace.ts";

function triggerSummary(s: Settings) {
	return s.roll
		? "Roll · No trigger"
		: `${s.auto ? "Auto" : "Normal"} · CH${s.source + 1} ${s.falling ? "falling" : "rising"} at ${s.level} V`;
}

export function describe(s: Settings) {
	if (s.roll) return "Roll · 25 kS/s · No trigger";
	return `${s.timeUs} µs/div · ${s.samples.toLocaleString("en-US")} pts · Trigger: ${triggerSummary(s)}`;
}
export function describeInputs(s: Settings) {
	return s.channels.flatMap((c, i) =>
		c.enabled
			? [
					`CH${i + 1} ${Number((c.volts * c.probe).toPrecision(5))} V/div ${c.ac ? "AC" : "DC"} ×${c.probe}`,
				]
			: [],
	);
}

export function suggest(frame: Frame, s: Settings) {
	const result = structuredClone(s);
	let strongest = 0;
	let period = 0;
	for (const [index, values] of frame.values.entries()) {
		const ch = frame.channels[index] - 1;
		const input = result.channels[ch];
		const stats = measure(
			values,
			frame.triggered ? 0 : 16,
			values.length,
			frame.us,
		);
		if (!("peak" in stats) || !stats.peak) continue;
		const fraction = stats.peak / (input.volts * input.probe);
		if (fraction < 0.25) continue;
		const peak =
			Math.max(Math.abs(stats.min), Math.abs(stats.max)) / input.probe;
		input.volts =
			ranges.find((r) => r >= peak / 3) ?? ranges[ranges.length - 1];
		if (fraction > strongest) {
			strongest = fraction;
			result.source = ch;
			result.level = Number(((stats.min + stats.max) / 2).toPrecision(4));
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
	validate(result);
	return result;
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
			items.push(`Timebase: ${prior.timeUs} → ${s.timeUs} µs/div`);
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
	for (const t of times)
		time.add(new Option(t < 1000 ? `${t} µs` : `${t / 1000} ms`, String(t)));
	for (const samples of sampleDepths)
		depth.add(new Option(samples.toLocaleString("en-US"), String(samples)));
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
			probe = select("probe", ["×1", "×10", "×100", "×1000"]);
		source.add(new Option(`CH${i + 1}`, String(i)));
		return { enabled, scale, coupling, probe };
	});
	function read(): Settings {
		const roll = sweep.value === "Roll";
		return {
			channels: rows.map((r) => ({
				enabled: r.enabled.checked,
				volts: ranges[r.scale.selectedIndex],
				ac: r.coupling.value === "AC",
				probe: 10 ** r.probe.selectedIndex,
			})),
			roll,
			timeUs: roll ? 10000 : Number(time.value),
			samples: roll ? 4096 : Number(depth.value),
			source: Number(source.value),
			level: roll ? 0 : level.valueAsNumber,
			falling: edge.value === "fall",
			auto: sweep.value === "Auto",
		};
	}
	function update() {
		for (const [i, row] of rows.entries())
			source.options[i].disabled = !row.enabled.checked;
		if (!rows[source.selectedIndex]?.enabled.checked)
			source.selectedIndex = rows.findIndex((r) => r.enabled.checked);
		const settings = read();
		for (const input of [source, level, edge, time, depth])
			input.disabled = !!settings.roll;
		if (settings.roll) {
			time.value = String(settings.timeUs);
			depth.value = String(settings.samples);
		}
		const us = intervalUs(settings);
		const duration = Number(((us * settings.samples) / 1000).toPrecision(5));
		budget.textContent = `${us * 1000} ns/sample · ${duration} ms per ${settings.roll ? "block" : "record"} · BNC range × probe = displayed scale`;
		error.textContent = condition.textContent = changes.textContent = "";
		try {
			validate(settings);
			if (original) previewChanges(settings, original);
			if (settings.roll) {
				condition.textContent =
					"Roll streams at 25 kS/s without a trigger. Stop keeps only complete blocks.";
				return;
			}
			const crossing = `CH${settings.source + 1} ${settings.falling ? "falls below" : "rises above"} ${settings.level} V`;
			condition.textContent = settings.auto
				? `Trigger when ${crossing}. If no edge arrives, Auto still shows a trace. It does not adjust your settings.`
				: `Wait until ${crossing}. Without that edge, Normal keeps waiting until you stop.`;
		} catch (e) {
			error.textContent = e instanceof Error ? e.message : String(e);
		}
	}
	function populate(s: Settings) {
		for (const [i, row] of rows.entries()) {
			const c = s.channels[i];
			row.enabled.checked = c.enabled;
			row.scale.selectedIndex = ranges.indexOf(c.volts);
			row.coupling.selectedIndex = Number(c.ac);
			row.probe.selectedIndex = Math.log10(c.probe);
		}
		source.selectedIndex = s.source;
		time.value = String(s.timeUs);
		depth.value = String(s.samples);
		edge.selectedIndex = Number(s.falling);
		sweep.value = s.roll ? "Roll" : s.auto ? "Auto" : "Normal";
		level.value = String(s.level);
		update();
	}
	form.oninput = update;
	node("#defaults").onclick = () => populate(defaults);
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
		node("#settings h2").textContent = prior
			? "Autoset preview"
			: "Inputs & trigger";
		dialog.showModal();
		node("#settings .settings-body").scrollTop = 0;
	};
}
