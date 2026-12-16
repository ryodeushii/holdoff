import { type AnalysisRecipe, describeRecipe } from "./analysis-recipe.ts";
import { node } from "./dom.ts";
import {
	type Experiment,
	loadExperiment,
	maxExperimentBytes,
	saveExperiment,
} from "./experiment-file.ts";

export function experimentControls(
	idle: () => boolean,
	testReady: () => boolean,
	read: (analysis: boolean, test: boolean) => Experiment,
	restore: (value: Experiment) => void,
	apply: (recipe: AnalysisRecipe) => void,
) {
	document.body.insertAdjacentHTML(
		"beforeend",
		`<dialog id="experiment-dialog" aria-labelledby="experiment-title">
		<h2 id="experiment-title">Experiment setup</h2>
		<p>Save inputs, trigger, generator and sweep drafts. Loading never starts acquisition or output.</p>
		<fieldset><legend>Also include when saving</legend>
			<label><input id="experiment-analysis" type="checkbox"> Analysis from the displayed frame</label>
			<label><input id="experiment-test" type="checkbox"> Frozen test, including any saved reference samples</label>
		</fieldset>
		<section id="experiment-recipe" hidden>
			<h3>Loaded analysis</h3><p></p>
			<button id="experiment-apply" type="button">Apply analysis to displayed frame</button>
		</section>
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
	const includeAnalysis = node<HTMLInputElement>("#experiment-analysis"),
		includeTest = node<HTMLInputElement>("#experiment-test");
	const recipe = node("#experiment-recipe"),
		applyButton = node<HTMLButtonElement>("#experiment-apply");
	let loaded: AnalysisRecipe | undefined;
	const busyMessage =
		"Stop acquisition and turn output off to use experiment setups.";
	let reading = false;
	let cancelled = false;

	function update() {
		trigger.disabled = !idle();
		save.disabled =
			open.disabled =
			applyButton.disabled =
				reading || trigger.disabled;
		trigger.title = trigger.disabled
			? busyMessage
			: "Save or load an experiment setup";
	}
	function requireIdle() {
		if (!idle()) throw new Error(busyMessage);
		if (!testReady()) throw Error("Finish the current test operation first.");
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
		includeAnalysis.checked = includeTest.checked = false;
	};
	applyButton.onclick = () => {
		if (!loaded || reading) return;
		try {
			requireIdle();
			apply(loaded);
			dialog.close();
		} catch (error) {
			showError(error);
		}
	};
	save.onclick = () => {
		try {
			requireIdle();
			const text = saveExperiment(
				read(includeAnalysis.checked, includeTest.checked),
			);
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
				throw new Error("Choose an experiment setup up to 2.25 MiB.");
			const text = await input.text();
			if (cancelled || !dialog.open) return;
			requireIdle();
			const setup = loadExperiment(text);
			restore(setup);
			loaded = setup.analysis;
			recipe.hidden = !loaded;
			node("#experiment-recipe p").textContent = loaded
				? describeRecipe(loaded)
				: "";
			status.textContent = `Setup loaded. No output commands sent. Wiring confirmation cleared. ${setup.inspection ? "Frozen test loaded in Measurements." : "Existing test unchanged."}`;
		} catch (error) {
			if (!cancelled && dialog.open) showError(error);
		} finally {
			reading = false;
			update();
		}
	};
	return update;
}
