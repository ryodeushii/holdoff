import "./calibration-view.css";
import template from "./calibration-view.html?raw";
import { node } from "./dom.ts";
import { scopeWrites } from "./scope-writes.ts";

export function mountCalibrationView() {
	const dialog = node<HTMLDialogElement>("#calibration");
	const hardware = node<HTMLDialogElement>("#hardware");
	dialog.innerHTML = template;
	if (!scopeWrites) {
		// Save and restore review only exist to write EEPROM; the hosted page omits them.
		const note = document.createElement("p");
		note.textContent =
			"Saving to the scope is not available on the hosted page. A local build offers it.";
		node(".endpoint-review").replaceWith(note);
		for (const text of document.querySelectorAll("[data-scope-write]"))
			text.remove();
		node("#endpoint-center > summary").textContent =
			"Advanced · self-calibration previews";
	}
	node("#calibration-open").onclick = () => {
		hardware.close();
		dialog.showModal();
	};
	node("#calibration-close").onclick = () => dialog.close();
}
