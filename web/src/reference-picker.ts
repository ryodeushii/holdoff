import { listRecordings, type RecordingInfo, readRecord } from "./disk.ts";
import { node } from "./dom.ts";
import type { RawRecord } from "./history.ts";

export function referencePicker(
	use: (record: RawRecord, name: string) => void,
) {
	const dialog = node<HTMLDialogElement>("#choose-reference"),
		form = node<HTMLFormElement>("#reference-form"),
		recording = node<HTMLSelectElement>("#reference-recording"),
		marker = node<HTMLSelectElement>("#reference-failure"),
		number = node<HTMLInputElement>("#reference-index"),
		status = node("#reference-status"),
		submit = node<HTMLButtonElement>("#reference-form .primary");
	let entries: RecordingInfo[] = [];
	let generation = 0;
	function choose() {
		const entry = entries[recording.selectedIndex];
		submit.disabled = !entry;
		node("#reference-markers").hidden =
			!entry?.faults?.length && !entry?.investigation?.markers.length;
		marker.replaceChildren(new Option("Choose a marked frame", ""));
		if (!entry) {
			status.textContent =
				"No recorded frames. Record or import an archive in History first.";
			return;
		}
		number.value = "1";
		number.max = String(entry.count);
		for (const fault of entry.faults ?? [])
			marker.add(
				new Option(
					`Frame ${fault.index + 1} · sample ${fault.sample}`,
					String(fault.index + 1),
				),
			);
		for (const [i, event] of (entry.investigation?.markers ?? []).entries())
			marker.add(
				new Option(
					`Event ${i + 1} · frame ${event.index + 1} · ${event.detail}`,
					String(event.index + 1),
				),
			);
		status.textContent = `Frames 1–${entry.count}. Only the selected frame is loaded. Acquisition is unchanged.`;
	}
	recording.onchange = choose;
	marker.onchange = () => {
		if (marker.value) number.value = marker.value;
	};
	number.oninput = () => {
		marker.value = "";
	};
	node("#recorded-base").onclick = async () => {
		const token = ++generation;
		recording.replaceChildren();
		node("#reference-markers").hidden = true;
		submit.disabled = true;
		status.textContent = "Reading local recordings…";
		dialog.showModal();
		try {
			const list = await listRecordings();
			if (token !== generation || !dialog.open) return;
			entries = list.filter((r) => r.count);
			for (const r of entries)
				recording.add(
					new Option(
						`${new Date(r.started).toLocaleString()} · ${r.count} frames${r.investigation ? ` · ${r.investigation.markers.length} events` : ""}${r.complete ? "" : " · unfinished"}`,
						r.id,
					),
				);
			choose();
		} catch (error) {
			if (token === generation) status.textContent = String(error);
		}
	};
	form.onsubmit = async (event) => {
		event.preventDefault();
		if (submit.disabled) return;
		const entry = entries[recording.selectedIndex],
			n = number.valueAsNumber;
		const token = ++generation;
		submit.disabled = true;
		try {
			const record = await readRecord(entry.id, n - 1);
			if (token !== generation || !dialog.open) return;
			dialog.close();
			use(record, `Frame ${n} · ${new Date(entry.started).toLocaleString()}`);
		} catch (error) {
			if (token === generation) {
				status.textContent = String(error);
				submit.disabled = false;
			}
		}
	};
}
