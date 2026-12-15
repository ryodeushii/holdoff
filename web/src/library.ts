import "./library.css";
import {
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
	record: (limitBytes: number, requestedSeconds?: number) => void,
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
	start.onclick = () => {
		if (!quota.reportValidity() || !duration.reportValidity()) return;
		if (apply())
			record(
				quota.valueAsNumber * MiB,
				duration.value ? duration.valueAsNumber : undefined,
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
	list.after(status);

	let request = 0;
	let activeId: string | undefined;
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
			if (dialog.open) await refresh();
			return `Imported ${info.count} ${info.count === 1 ? "frame" : "frames"}${info.complete ? "." : " · unfinished."}`;
		});
	};
	function recordingRow(info: RecordingInfo) {
		const row = document.createElement("section");
		const details = document.createElement("small");
		details.textContent = `${new Date(info.started).toLocaleString()} · ${info.count} ${info.count === 1 ? "frame" : "frames"} · ${(info.bytes / MiB).toFixed(2)} MiB${info.complete ? "" : " · unfinished"}`;
		if (info.investigation)
			details.textContent += ` · ${info.investigation.markers.length}/${info.investigation.count} events · ${info.investigation.description}`;
		if (info.timing) {
			const { requestedSeconds, elapsedSeconds, stopReason } = info.timing;
			details.textContent += ` · ${elapsedSeconds.toFixed(2)} s elapsed · ${requestedSeconds === undefined ? "No time limit" : `${requestedSeconds} s limit`} · ${recordingStopLabel[stopReason]}`;
		}
		const actions = document.createElement("div");
		actions.className = "recording-row-actions";
		const load = document.createElement("button");
		load.textContent = "Replay";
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
			list.replaceChildren(...entries.map(recordingRow));
			if (!entries.length) list.textContent = "No local recordings.";
			localAvailable = true;
			start.disabled = !canRecord;
			archiveControls();
		} catch (e) {
			if (token !== request || !dialog.open) return;
			list.replaceChildren();
			localAvailable = false;
			start.disabled = true;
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
		canRecord = available;
		bytes = captureLayout(settings).bytes;
		populate(retention);
		error.textContent = "";
		if (!archiveBusy) status.textContent = "";
		list.textContent = "Loading recordings…";
		start.disabled = true;
		localAvailable = false;
		archiveControls();
		dialog.showModal();
		return refresh();
	}
	return {
		show,
		get retention() {
			return retention;
		},
	};
}
