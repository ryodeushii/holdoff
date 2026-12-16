export function localCalibrationProfiles<T extends { name: string }>(
	prefix: string,
	validate: (value: unknown) => void,
) {
	function names() {
		return Object.keys(localStorage)
			.filter((key) => key.startsWith(prefix))
			.map((key) => key.slice(prefix.length))
			.sort();
	}
	return {
		load(name: string): T {
			const raw = localStorage.getItem(prefix + name);
			if (raw === null) throw new Error("Saved calibration profile not found.");
			const value: T = JSON.parse(raw);
			validate(value);
			return value;
		},
		save(profile: T) {
			validate(profile);
			const key = prefix + profile.name;
			if (localStorage.getItem(key) !== null) {
				if (!confirm(`Replace the local copy of “${profile.name}”?`))
					return false;
			} else if (names().length >= 16) {
				throw new Error(
					"Remove a saved profile first. This browser holds up to 16.",
				);
			}
			localStorage.setItem(key, JSON.stringify(profile));
			return true;
		},
		remove(name: string) {
			if (!confirm(`Remove the local copy of “${name}”?`)) return false;
			localStorage.removeItem(prefix + name);
			return true;
		},
		refresh(select: HTMLSelectElement, selected = "") {
			const saved = names();
			select.replaceChildren(
				new Option(saved.length ? "Select a profile" : "No local profiles", ""),
			);
			for (const name of saved) select.add(new Option(name, name));
			if (saved.includes(selected)) select.value = selected;
		},
	};
}
