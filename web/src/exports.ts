import { node } from "./dom.ts";
import { voltageArray, voltagePlot } from "./export-data.ts";
import { csvText, type Frame, serialize } from "./record.ts";
import { snapshot } from "./workspace.ts";

export function exportFrame(frame: Frame, failure: (message: string) => void) {
	const dialog = node<HTMLDialogElement>("#exports");
	const { region: r } = snapshot();
	node("#save-info").textContent =
		`Session saves the full frame and view. PNG shows the screen plot. SVG, CSV and NumPy use ${r ? "the selection" : "all samples"} before display processing. Data columns: time (ns), ${frame.channels.map((ch) => `CH${ch} (V)`).join(", ")}.`;
	function download(content: Blob, extension: string) {
		const link = document.createElement("a");
		link.href = URL.createObjectURL(content);
		link.download = `hantek-${Date.now()}.${extension}`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
		dialog.close();
	}
	node("#session").onclick = () =>
		download(
			new Blob([serialize(frame, snapshot(true))], {
				type: "application/json",
			}),
			"json",
		);
	node("#csv").onclick = () =>
		download(
			new Blob([csvText(frame, r?.start, r?.end)], { type: "text/csv" }),
			"csv",
		);
	node("#npy").onclick = () =>
		download(
			new Blob([voltageArray(frame, r?.start, r?.end)], {
				type: "application/octet-stream",
			}),
			"npy",
		);
	node("#svg").onclick = () =>
		download(
			new Blob([voltagePlot(frame, r?.start, r?.end)], {
				type: "image/svg+xml",
			}),
			"svg",
		);
	node("#png").onclick = () => {
		const trace = node<HTMLCanvasElement>("#trace"),
			canvas = document.createElement("canvas");
		canvas.width = trace.width;
		canvas.height = trace.height + 48;
		const ctx = canvas.getContext("2d");
		if (!ctx) return failure("PNG canvas unavailable.");
		ctx.fillStyle = "#100f0e";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(trace, 0, 48);
		ctx.fillStyle = "#eeeae2";
		ctx.font = "14px monospace";
		ctx.fillText(
			`${frame.name} · ${frame.setup ?? node("#metadata").textContent}`,
			12,
			28,
			canvas.width - 24,
		);
		canvas.toBlob((blob) => {
			if (blob) download(blob, "png");
			else failure("PNG export failed.");
		});
	};
	dialog.showModal();
}
