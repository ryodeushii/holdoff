import { deleteRecording, listRecordings, type RecordingInfo } from "./disk.ts";
import { MiB, type Retention, standard, validRetention } from "./history.ts";
import { captureLayout, type Settings } from "./settings.ts";
import { node } from "./workspace.ts";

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
	record: (limit: number) => void,
	open: (info: RecordingInfo) => void,
) {
	let retention = preferences();
	const dialog = node<HTMLDialogElement>("#library-dialog");
	const error = node("#library-error"),
		list = node("#recordings");
	const seconds = node<HTMLInputElement>("#seconds"),
		memory = node<HTMLInputElement>("#memory"),
		quota = node<HTMLInputElement>("#quota");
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
		if (quota.reportValidity() && apply()) record(quota.valueAsNumber * MiB);
	};
	let request = 0;
	async function show(
		settings: Settings,
		activeId: string | undefined,
		available: boolean,
	) {
		const token = ++request;
		bytes = captureLayout(settings).bytes;
		populate(retention);
		error.textContent = "";
		list.textContent = "Loading recordings…";
		start.disabled = true;
		dialog.showModal();
		try {
			const entries = await listRecordings();
			if (token !== request || !dialog.open) return;
			list.replaceChildren();
			start.disabled = !available;
			for (const info of entries) {
				const row = document.createElement("section"),
					details = document.createElement("small");
				details.textContent = `${new Date(info.started).toLocaleString()} · ${info.count} frames · ${(info.bytes / MiB).toFixed(2)} MiB${info.complete ? "" : " · unfinished"}`;
				const load = document.createElement("button");
				load.textContent = "Replay";
				load.disabled = !info.count;
				load.onclick = () => {
					dialog.close();
					open(info);
				};
				const remove = document.createElement("button");
				remove.textContent = "Delete";
				remove.disabled = info.id === activeId;
				if (remove.disabled)
					remove.title =
						"Close this recording by opening another capture first.";
				remove.onclick = async () => {
					if (remove.textContent === "Delete") {
						remove.textContent = "Confirm delete";
						return;
					}
					remove.disabled = load.disabled = true;
					try {
						await deleteRecording(info.id);
						row.remove();
					} catch (e) {
						error.textContent = String(e);
						remove.disabled = false;
						load.disabled = !info.count;
					}
				};
				row.append(details, load, remove);
				list.append(row);
			}
		} catch (e) {
			list.replaceChildren();
			error.textContent = `Local recording unavailable: ${String(e)}`;
		}
	}
	return {
		show,
		get retention() {
			return retention;
		},
	};
}
