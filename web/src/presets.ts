import { durationMs, type Generator } from "./burst.ts";
import { node } from "./workspace.ts";

const prefix = "hantek.generator.preset.";
type Preset = { wave: Generator; continuous: boolean };

export function presets(read: () => Preset, restore: (value: Preset) => void) {
	const names = node<HTMLSelectElement>("#preset-list");
	const name = node<HTMLInputElement>("#preset-name");
	const status = node("#preset-status");
	const save = node<HTMLButtonElement>("#preset-save");
	const remove = node<HTMLButtonElement>("#preset-remove");
	const load = node<HTMLButtonElement>("#preset-load");
	function selection() {
		remove.disabled = load.disabled = !names.value;
		name.value = names.value;
		status.textContent = "";
	}
	function populate(selected = "") {
		const keys = Object.keys(localStorage)
			.filter((key) => key.startsWith(prefix))
			.sort();
		names.replaceChildren(new Option("Saved waveforms", ""));
		for (const key of keys) names.add(new Option(key.slice(prefix.length)));
		names.value = selected;
		selection();
	}
	names.onchange = selection;
	try {
		populate();
	} catch {
		status.textContent = "Local storage unavailable.";
		save.disabled = load.disabled = remove.disabled = true;
	}
	save.onclick = () => {
		const title = name.value.trim();
		if (!title) {
			status.textContent = "Enter a preset name.";
			return;
		}
		try {
			const { wave, continuous } = read();
			if (localStorage.getItem(prefix + title) !== null) {
				status.textContent =
					"Choose a new name. The existing preset is unchanged.";
				return;
			}
			if (names.options.length > 16) {
				status.textContent =
					"Remove a preset first. This browser holds up to 16.";
				return;
			}
			localStorage.setItem(
				prefix + title,
				JSON.stringify({
					wave: {
						...wave,
						loopback: null,
						cycles: continuous ? 64 : wave.cycles,
					},
					continuous,
				}),
			);
			populate(title);
			status.textContent = "Saved locally.";
		} catch (error) {
			status.textContent =
				error instanceof Error ? error.message : "Cannot save preset.";
		}
	};
	load.onclick = () => {
		try {
			const saved: Preset = JSON.parse(
				localStorage.getItem(prefix + names.value) ?? "null",
			);
			if (typeof saved.continuous !== "boolean" || saved.wave.loopback !== null)
				throw new Error("Invalid preset.");
			durationMs(saved.wave, saved.continuous);
			restore(saved);
			status.textContent = "Draft loaded. Output unchanged.";
		} catch {
			status.textContent = "Preset missing or invalid.";
		}
	};
	remove.onclick = () => {
		if (!confirm(`Remove the local preset “${names.value}”?`)) return;
		try {
			localStorage.removeItem(prefix + names.value);
			populate();
			status.textContent = "Preset removed.";
		} catch {
			status.textContent = "Cannot remove preset.";
		}
	};
}
