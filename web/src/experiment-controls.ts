import { node } from "./dom.ts";
import {
	type Experiment,
	loadExperiment,
	maxExperimentBytes,
	saveExperiment,
} from "./experiment-file.ts";

export function experimentControls(
	idle: () => boolean,
	read: () => Experiment,
	restore: (value: Experiment) => void,
) {
	document.body.insertAdjacentHTML(
		"beforeend",
		`<dialog id="experiment-dialog" aria-labelledby="experiment-title">
		<h2 id="experiment-title">Experiment setup</h2>
		<p>Save or load inputs and trigger, the generator draft, and the sweep plan with switching thresholds. Setup files do not contain captures or start the scope or output.</p>
		<input id="experiment-file" type="file" accept=".json,application/json" hidden>
		<p id="experiment-status" role="status"></p>
		<form method="dialog" class="actions">
			<button type="button" id="experiment-save">Save setup</button>
			<button type="button" id="experiment-open">Load setup</button>
			<button autofocus>Close</button>
		</form>
	</dialog>`,
	);
	const dialog = node<HTMLDialogElement>("#experiment-dialog");
	const trigger = node<HTMLButtonElement>("#experiment");
	const save = node<HTMLButtonElement>("#experiment-save");
	const open = node<HTMLButtonElement>("#experiment-open");
	const file = node<HTMLInputElement>("#experiment-file");
	const status = node("#experiment-status");
	const busyMessage =
		"Stop acquisition and turn output off to use experiment setups.";
	let reading = false;
	let cancelled = false;

	function update() {
		trigger.disabled = !idle();
		save.disabled = open.disabled = reading || trigger.disabled;
		trigger.title = trigger.disabled
			? busyMessage
			: "Save or load an experiment setup";
	}
	function requireIdle() {
		if (!idle()) throw new Error(busyMessage);
	}
	function showError(error: unknown) {
		status.textContent = error instanceof Error ? error.message : String(error);
	}
	trigger.onclick = () => {
		if (!idle()) return;
		status.textContent = "";
		dialog.showModal();
	};
	dialog.onclose = () => {
		cancelled = true;
	};
	save.onclick = () => {
		try {
			requireIdle();
			const text = saveExperiment(read());
			const url = URL.createObjectURL(
				new Blob([text], { type: "application/json" }),
			);
			const link = document.createElement("a");
			link.href = url;
			link.download = `hantek-experiment-${Date.now()}.json`;
			link.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			status.textContent = "Experiment setup ready to save.";
		} catch (error) {
			showError(error);
		}
	};
	open.onclick = () => file.click();
	file.onchange = async () => {
		const input = file.files?.[0];
		file.value = "";
		if (!input || reading || !dialog.open) return;
		reading = true;
		cancelled = false;
		status.textContent = "Reading experiment setup…";
		update();
		try {
			requireIdle();
			if (input.size > maxExperimentBytes)
				throw new Error("Choose an experiment setup up to 256 KiB.");
			const text = await input.text();
			if (cancelled || !dialog.open) return;
			requireIdle();
			restore(loadExperiment(text));
			status.textContent =
				"Setup loaded. No output commands sent. Wiring confirmation cleared.";
		} catch (error) {
			if (!cancelled && dialog.open) showError(error);
		} finally {
			reading = false;
			update();
		}
	};
	return update;
}
