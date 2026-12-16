import "./library.css";
import {
	archiveLimitFrames,
	archiveLimitMetadataMiB,
	archiveLimitMiB,
	deleteRecording,
	exportRecording,
	importRecording,
	listRecordings,
	type RecordingInfo,
} from "./disk.ts";
import { node } from "./dom.ts";
import { MiB, type Retention, standard, validRetention } from "./history.ts";
import { recordingStopLabel } from "./recording-duration.ts";
import { captureLayout, type Settings } from "./settings.ts";

const key = "open-hantek.retention";
const filePicker = window as Window & {
	showSaveFilePicker?: (options: {
		suggestedName: string;
		excludeAcceptAllOption: boolean;
		types: { description: string; accept: Record<string, string[]> }[];
	}) => Promise<FileSystemFileHandle>;
};
function preferences(): Retention {
	try {
		const item = JSON.parse(localStorage.getItem(key) ?? "null");
		if (validRetention(item)) return item;
	} catch {
		/* Storage blocked or a damaged preference: keep acquisition available. */
	}
	return standard;
}
export function library(
	record: (
		limitBytes: number,
		requestedSeconds?: number,
		destination?: FileSystemFileHandle,
	) => void,
	open: (info: RecordingInfo) => void,
) {
	let retention = preferences();
	const dialog = node<HTMLDialogElement>("#library-dialog");
	const error = node("#library-error"),
		list = node("#recordings");
	const seconds = node<HTMLInputElement>("#seconds"),
		memory = node<HTMLInputElement>("#memory"),
		quota = node<HTMLInputElement>("#quota"),
		duration = node<HTMLInputElement>("#record-duration");
	const start = node<HTMLButtonElement>("#record-disk");
	const form = node<HTMLFormElement>("#retention");
	const destinationTools = document.createElement("div");
	destinationTools.className = "recording-destination";
	const destinationLabel = document.createElement("label");
	destinationLabel.textContent = "Recording destination";
	const mode = document.createElement("select");
	mode.id = "record-destination";
	const nativePicker =
		window.isSecureContext &&
		typeof filePicker.showSaveFilePicker === "function";
	const fileMode = new Option("Local .ohrec file", "file");
	fileMode.disabled = !nativePicker;
	mode.append(new Option("This browser", "browser"), fileMode);
	destinationLabel.append(mode);
	const chooseDestination = document.createElement("button");
	chooseDestination.id = "record-choose-file";
	chooseDestination.type = "button";
	chooseDestination.textContent = "Choose file…";
	const destinationStatus = document.createElement("span");
	destinationStatus.className = "recording-destination-status";
	destinationStatus.setAttribute("role", "status");
	const estimate = document.createElement("small");
	estimate.id = "record-estimate";
	const originEstimate = document.createElement("small");
	originEstimate.id = "record-origin-estimate";
	mode.setAttribute("aria-describedby", `${estimate.id} ${originEstimate.id}`);
	quota.setAttribute("aria-describedby", estimate.id);
	destinationTools.append(
		destinationLabel,
		chooseDestination,
		destinationStatus,
		estimate,
		originEstimate,
	);
	list.before(destinationTools);
	let destination: FileSystemFileHandle | undefined;
	let choosingDestination = false;
	const read = () => ({
		seconds: seconds.valueAsNumber,
		memory: memory.valueAsNumber,
	});
	function populate(values: Retention) {
		seconds.valueAsNumber = values.seconds;
		memory.valueAsNumber = values.memory;
		preview();
	}
	let bytes = 0;
	function preview() {
		const v = read();
		node("#capacity").textContent = validRetention(v)
			? `${bytes / 1024} KiB each · up to ${Math.floor((v.memory * MiB) / bytes).toLocaleString("en-US")} frames or ${v.seconds} s`
			: "Enter 1–86,400 seconds and 1–1,024 MiB.";
	}
	function apply() {
		if (!form.reportValidity() || !validRetention(read())) return false;
		retention = read();
		try {
			localStorage.setItem(key, JSON.stringify(retention));
		} catch {
			/* In-memory limits still apply. */
		}
		dialog.close();
		return true;
	}
	form.oninput = preview;
	form.onsubmit = (e) => {
		e.preventDefault();
		apply();
	};
	node("#reset-history").onclick = () => populate(standard);
	function rawLimit() {
		const requested = quota.valueAsNumber * MiB;
		return mode.value === "file"
			? Math.min(requested, archiveLimitMiB * MiB, archiveLimitFrames * bytes)
			: requested;
	}
	function recordingControls() {
		const direct = mode.value === "file";
		const limit = rawLimit();
		mode.disabled = choosingDestination;
		chooseDestination.hidden = !direct;
		chooseDestination.disabled =
			choosingDestination || !localAvailable || !canRecord;
		destinationStatus.textContent = !nativePicker
			? "Local file recording is unavailable here. You can still export from History."
			: direct
				? (destination?.name ?? "Choose a file before starting.")
				: "";
		start.disabled =
			!localAvailable ||
			!canRecord ||
			choosingDestination ||
			(direct && !destination);
		estimate.textContent = quota.validity.valid
			? `Up to ${Math.floor(limit / bytes).toLocaleString("en-US")} frames · ${(limit / MiB).toLocaleString("en-US", { maximumFractionDigits: 2 })} MiB raw at these settings.`
			: "Enter a raw data limit.";
		if (direct)
			estimate.textContent += ` File mode caps raw data at ${archiveLimitMiB} MiB or ${archiveLimitFrames.toLocaleString("en-US")} frames and adds ${archiveLimitMetadataMiB} MiB of metadata space. The file is saved on stop; the browser keeps a recovery copy.`;
	}
	mode.onchange = recordingControls;
	quota.oninput = recordingControls;
	chooseDestination.onclick = async () => {
		if (!filePicker.showSaveFilePicker || choosingDestination) return;
		choosingDestination = true;
		error.textContent = "";
		recordingControls();
		try {
			const selected = await filePicker.showSaveFilePicker({
				suggestedName: `open-hantek-${Date.now()}.ohrec`,
				excludeAcceptAllOption: true,
				types: [
					{
						description: "Open Hantek recording",
						accept: { "application/octet-stream": [".ohrec"] },
					},
				],
			});
			if (dialog.open) destination = selected;
		} catch (e) {
			if (!(e instanceof DOMException && e.name === "AbortError"))
				error.textContent = `Could not choose a recording file: ${e instanceof Error ? e.message : String(e)}`;
		} finally {
			choosingDestination = false;
			recordingControls();
		}
	};
	start.onclick = () => {
		if (!quota.reportValidity() || !duration.reportValidity()) return;
		const direct = mode.value === "file";
		if (direct && !destination) return;
		const limit = rawLimit();
		if (limit < bytes) {
			error.textContent = "Raise the raw data limit to fit one frame.";
			return;
		}
		if (apply())
			record(
				limit,
				duration.value ? duration.valueAsNumber : undefined,
				direct ? destination : undefined,
			);
	};
	const archiveTools = document.createElement("div");
	archiveTools.className = "recording-archive-tools";
	const choose = document.createElement("button");
	choose.type = "button";
	choose.textContent = "Import archive";
	const file = document.createElement("input");
	file.type = "file";
	file.accept = ".ohrec";
	file.hidden = true;
	const help = document.createElement("small");
	help.textContent = `Archive files keep raw frames and applied settings. Import adds a copy. Up to ${archiveLimitMiB} MiB of raw data per file.`;
	const status = document.createElement("p");
	status.className = "recording-archive-status";
	status.setAttribute("role", "status");
	archiveTools.append(choose, file, help);
	list.before(archiveTools);
	archiveTools.after(status);

	let request = 0;
	let activeId: string | undefined;
	let importedId: string | undefined;
	let canRecord = false;
	let localAvailable = false;
	let archiveBusy = false;
	function archiveControls() {
		choose.disabled = archiveBusy || !localAvailable;
		for (const button of list.querySelectorAll<HTMLButtonElement>(
			".recording-export",
		))
			button.disabled = archiveBusy;
	}
	async function archiveAction(
		progress: string,
		action: () => Promise<string>,
	) {
		if (archiveBusy) return;
		archiveBusy = true;
		error.textContent = "";
		status.textContent = progress;
		archiveControls();
		try {
			status.textContent = await action();
		} catch (e) {
			status.textContent = "";
			error.textContent = e instanceof Error ? e.message : String(e);
		} finally {
			archiveBusy = false;
			archiveControls();
		}
	}
	choose.onclick = () => file.click();
	file.onchange = () => {
		const selected = file.files?.[0];
		file.value = "";
		if (!selected) return;
		void archiveAction("Importing recording…", async () => {
			const info = await importRecording(selected);
			if (dialog.open) {
				importedId = info.id;
				await refresh();
				list.scrollTop = 0;
			}
			return `Imported ${info.count} ${info.count === 1 ? "frame" : "frames"}${info.complete ? "." : " · unfinished."}`;
		});
	};
	function recordingRow(info: RecordingInfo) {
		const row = document.createElement("section");
		const details = document.createElement("small");
		details.textContent = `${new Date(info.started).toLocaleString()} · ${info.count} ${info.count === 1 ? "frame" : "frames"} · ${(info.bytes / MiB).toFixed(2)} MiB${info.complete ? "" : " · unfinished"}`;
		if (info.hasInspection) details.textContent += " · Automated test";
		if (info.investigation)
			details.textContent += ` · ${info.investigation.markers.length}/${info.investigation.count} events · ${info.investigation.description}`;
		if (info.timing) {
			const { requestedSeconds, elapsedSeconds, stopReason } = info.timing;
			details.textContent += ` · ${elapsedSeconds.toFixed(2)} s elapsed · ${requestedSeconds === undefined ? "No time limit" : `${requestedSeconds} s limit`} · ${recordingStopLabel[stopReason]}`;
		}
		const actions = document.createElement("div");
		actions.className = "recording-row-actions";
		const load = document.createElement("button");
		load.textContent = info.id === importedId ? "Replay imported" : "Replay";
		load.disabled = !info.count;
		load.onclick = () => {
			dialog.close();
			open(info);
		};
		const save = document.createElement("button");
		save.className = "recording-export";
		save.textContent = "Export archive";
		save.onclick = () => {
			void archiveAction("Preparing recording archive…", async () => {
				const link = document.createElement("a");
				const url = URL.createObjectURL(await exportRecording(info.id));
				link.href = url;
				link.download = `open-hantek-${info.started}.ohrec`;
				try {
					link.click();
				} finally {
					setTimeout(() => URL.revokeObjectURL(url), 1000);
				}
				return "Archive download requested.";
			});
		};
		const remove = document.createElement("button");
		remove.textContent = "Delete";
		remove.disabled = info.id === activeId;
		if (remove.disabled)
			remove.title = "Close this recording by opening another capture first.";
		remove.onclick = async () => {
			if (remove.textContent === "Delete") {
				remove.textContent = "Confirm delete";
				return;
			}
			remove.disabled = load.disabled = save.disabled = true;
			try {
				await deleteRecording(info.id);
				if (dialog.open) await refresh();
			} catch (e) {
				error.textContent = String(e);
				remove.disabled = false;
				load.disabled = !info.count;
				save.disabled = archiveBusy;
			}
		};
		for (const button of [load, save, remove]) button.type = "button";
		actions.append(load, save, remove);
		row.append(details, actions);
		return row;
	}
	async function refresh() {
		const token = ++request;
		try {
			const entries = await listRecordings();
			if (token !== request || !dialog.open) return;
			// Archive imports preserve the source timestamp, so a new copy can
			// otherwise be buried among indistinguishable older recordings.
			const imported = importedId
				? entries.findIndex((entry) => entry.id === importedId)
				: -1;
			if (imported > 0) entries.unshift(...entries.splice(imported, 1));
			list.replaceChildren(...entries.map(recordingRow));
			if (!entries.length) list.textContent = "No local recordings.";
			localAvailable = true;
			recordingControls();
			archiveControls();
		} catch (e) {
			if (token !== request || !dialog.open) return;
			list.replaceChildren();
			localAvailable = false;
			recordingControls();
			archiveControls();
			error.textContent = `Local recording unavailable: ${String(e)}`;
		}
	}
	function show(
		settings: Settings,
		id: string | undefined,
		available: boolean,
	) {
		activeId = id;
		importedId = undefined;
		canRecord = available;
		bytes = captureLayout(settings).bytes;
		populate(retention);
		error.textContent = "";
		if (!archiveBusy) status.textContent = "";
		list.textContent = "Loading recordings…";
		mode.value = "browser";
		destination = undefined;
		localAvailable = false;
		recordingControls();
		archiveControls();
		dialog.showModal();
		originEstimate.textContent = "Browser storage estimate unavailable.";
		void navigator.storage?.estimate?.().then(
			({ quota, usage }) => {
				if (quota === undefined || usage === undefined) return;
				const free = Math.floor(Math.max(0, quota - usage) / MiB);
				originEstimate.textContent = `Browser storage: about ${free.toLocaleString("en-US")} MiB before quota. This estimate is not free space at the chosen file location.`;
			},
			() => {},
		);
		return refresh();
	}
	return {
		show,
		get retention() {
			return retention;
		},
	};
}
