import { node } from "./dom.ts";
import { voltageArray, voltagePlot } from "./export-data.ts";
import { plotPng } from "./plot-export.ts";
import { type PlotReadout, plotMetadata } from "./plot-export-data.ts";
import "./plot-export.css";
import { csvText, type Frame, serialize, type View } from "./record.ts";
import { baseline, snapshot } from "./workspace.ts";

let opening = 0;

function plotControls() {
	if (!document.querySelector("#plot-export")) {
		const group = document.createElement("section");
		group.id = "plot-export";
		group.setAttribute("aria-label", "Plot image");
		group.innerHTML = `
			<label for="plot-style">Plot style</label>
			<select id="plot-style">
				<option value="dark">Dark</option>
				<option value="light">Light (print)</option>
			</select>
			<button id="copy-plot" type="button">Copy plot</button>
			<p id="plot-export-status" role="status"></p>`;
		const png = node<HTMLButtonElement>("#png");
		node("#exports .actions").before(group);
		node("#plot-export-status").before(png);
	}
	return {
		style: node<HTMLSelectElement>("#plot-style"),
		copy: node<HTMLButtonElement>("#copy-plot"),
		png: node<HTMLButtonElement>("#png"),
		status: node("#plot-export-status"),
	};
}

function plotReadout(frame: Frame, view: View): PlotReadout {
	const rows = node<HTMLTableSectionElement>("#metrics table tbody").rows;
	const headings = node<HTMLTableRowElement>("#metrics table thead tr").cells;
	const channels: PlotReadout["channels"] = [];
	// Reuse the display's readings, including processed values and missing samples.
	for (const cell of headings) {
		if (!cell.cellIndex || cell.hidden) continue;
		const i = cell.cellIndex;
		const [label, ...units] = cell.textContent.split(" ");
		channels.push({
			label,
			unit: units.join(" "),
			cursor: rows[0].cells[i].textContent,
			a: rows[1].cells[i].textContent,
			b: rows[2].cells[i].textContent,
			delta: rows[3].cells[i].textContent,
		});
	}
	const info = node("#info").textContent;
	const setupSuffix = ` · ${frame.setup ?? "Time from record start"}`;
	let processing = info.endsWith(setupSuffix)
		? info.slice(0, -setupSuffix.length)
		: info;
	if (document.body.dataset.mode === "compare")
		processing = processing.replace(" · Stacked", " · Overlay");
	const generator = view.overlay;
	const overlays: string[] = [];
	if (generator && !node("#comparison").hidden) {
		if (generator.ideal) overlays.push("Ideal");
		if (generator.difference) overlays.push("Measured − ideal");
	}
	return {
		channels,
		interval: node("#interval").textContent,
		processing,
		math:
			[
				view.math === "custom"
					? view.expression
					: view.math
						? node<HTMLSelectElement>("#math").selectedOptions[0]?.textContent
						: undefined,
				...(view.extraMath ?? []),
			]
				.flatMap((text, i) =>
					text ? [`${i ? `M${i + 1}` : "M"} = ${text}`] : [],
				)
				.join(" · ") || undefined,
		overlays: overlays.length
			? `${overlays.join(" + ")} · ${node("#request").textContent}`
			: undefined,
	};
}

async function copyPlot(image: Promise<Blob>) {
	// Start the write in the click gesture; PNG encoding completes asynchronously.
	await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
}

export function exportFrame(frame: Frame, failure: (message: string) => void) {
	const dialog = node<HTMLDialogElement>("#exports");
	const { region: r } = snapshot();
	const comparison = baseline.snapshot();
	const include = node<HTMLInputElement>("#include-recording");
	node("#include-baseline").hidden = !comparison;
	include.checked = false;
	const { style, copy, png, status } = plotControls();
	const active = ++opening;
	status.textContent = "";
	copy.disabled = png.disabled = false;
	node("#save-info").textContent =
		`Session saves the full frame and view. SVG, CSV and NumPy use ${r ? "the selection" : "all samples"} before display processing. Data columns: time (ns), ${frame.channels.map((ch) => `CH${ch} (V)`).join(", ")}.`;
	function download(content: Blob, extension: string) {
		const link = document.createElement("a");
		const url = URL.createObjectURL(content);
		try {
			link.href = url;
			link.download = `hantek-${Date.now()}.${extension}`;
			link.click();
		} finally {
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		}
		dialog.close();
	}
	function dataExport(extension: string, encode: () => Blob) {
		try {
			download(encode(), extension);
		} catch {
			const message = "Could not save this format. Retry or choose another.";
			status.textContent = message;
			failure(message);
		}
	}
	node("#session").onclick = () =>
		dataExport(
			"json",
			() =>
				new Blob(
					[
						serialize(frame, {
							...snapshot(true),
							comparison: include.checked ? comparison : undefined,
						}),
					],
					{
						type: "application/json",
					},
				),
		);
	node("#csv").onclick = () =>
		dataExport(
			"csv",
			() => new Blob([csvText(frame, r?.start, r?.end)], { type: "text/csv" }),
		);
	node("#npy").onclick = () =>
		dataExport(
			"npy",
			() =>
				new Blob([voltageArray(frame, r?.start, r?.end)], {
					type: "application/octet-stream",
				}),
		);
	node("#svg").onclick = () =>
		dataExport(
			"svg",
			() =>
				new Blob([voltagePlot(frame, r?.start, r?.end)], {
					type: "image/svg+xml",
				}),
		);
	async function exportPlot(clipboard: boolean) {
		const current = () => active === opening && dialog.open;
		const trace = node<HTMLCanvasElement>("#trace");
		if (!trace.clientWidth || !trace.clientHeight) {
			status.textContent = "Open the waveform before exporting a plot.";
			return;
		}
		if (
			clipboard &&
			(!navigator.clipboard?.write || typeof ClipboardItem === "undefined")
		) {
			status.textContent =
				"Image clipboard is unavailable. Use Plot PNG instead.";
			return;
		}
		copy.disabled = png.disabled = true;
		status.textContent = "Preparing plot…";
		try {
			const view = snapshot();
			const image = plotPng(
				trace,
				plotMetadata(frame, view, plotReadout(frame, view)),
				style.value === "light" ? "light" : "dark",
			);
			if (clipboard) {
				await Promise.all([image, copyPlot(image)]);
				if (current()) status.textContent = "Plot copied.";
			} else {
				const blob = await image;
				if (current()) download(blob, "png");
			}
		} catch {
			if (current())
				status.textContent = clipboard
					? "Could not copy the plot. Check clipboard permission or use Plot PNG."
					: "Could not save the plot PNG. Try again or save the session.";
		} finally {
			if (active === opening) copy.disabled = png.disabled = false;
		}
	}
	copy.onclick = () => void exportPlot(true);
	png.onclick = () => void exportPlot(false);
	dialog.showModal();
}
