import "./zero-center.css";
import { node } from "./dom.ts";
import { setZeroOverride, storedProbe } from "./probe.ts";
import { selfCalibration } from "./self-calibration.ts";
import { ranges } from "./settings.ts";
import { download } from "./switch-replay.ts";
import {
	address,
	cells,
	fingerprint,
	type Result,
	shiftedTable,
	simulateEndpoints,
	stable,
} from "./zero-model.ts";
import { sampler, zeroTrial } from "./zero-trial.ts";

type Check = { date: number; results: Result[] };
type Board = {
	key: string;
	digest: string;
	backup: Blob;
	history: Check[];
	device: USBDevice;
};
export type Exclusive = (
	work: (device: USBDevice, signal: AbortSignal) => Promise<void>,
) => Promise<void>;
const button = (id: string) => node<HTMLButtonElement>(`#zero-${id}`);
const day = 86400000;
export function zeroCenter(exclusive: Exclusive, stop: () => void) {
	const read = button("read"),
		backup = button("backup"),
		start = button("start"),
		cancel = button("stop"),
		use = button("use"),
		reset = button("reset");
	const bare = node<HTMLInputElement>("#zero-bare"),
		remind = node<HTMLInputElement>("#zero-remind"),
		progress = node<HTMLProgressElement>("#zero-progress");
	const dates = node<HTMLSelectElement>("#zero-date"),
		status = node("#zero-status"),
		dialog = node<HTMLDialogElement>("#calibration");
	const setupStep = node("#zero-setup-step"),
		trialStep = node("#zero-trial-step"),
		settingsStep = node("#zero-settings-step"),
		reminder = node("#zero-reminder");
	let board: Board | undefined,
		verified: number[] | undefined,
		active = false,
		busy = false,
		blocked = false,
		requested = false;
	let connected: USBDevice | undefined,
		since = 0;
	let primary: HTMLButtonElement | undefined = read;
	const updateEndpoints = selfCalibration(exclusive, stop, forget);
	function message(text: string) {
		status.textContent = text;
	}
	function warm() {
		const minutes = Math.floor((performance.now() - since) / 60000);
		node("#zero-warm").textContent = connected
			? `Observed for ${minutes} min in this tab · ${minutes >= 20 ? "20 min elapsed" : "Allow 20 min from power-on"}. Actual power-on time unknown.`
			: "Read the stored tables to identify the connected scope.";
	}
	window.setInterval(() => {
		if (dialog.open) warm();
	}, 30000);
	function update() {
		read.disabled = blocked || busy;
		updateEndpoints(board?.key, blocked || busy || active, bare.checked);
		backup.disabled = !board || busy;
		start.disabled =
			blocked || busy || active || !bare.checked || !board || !requested;
		bare.disabled = busy || blocked;
		cancel.disabled = !busy;
		use.disabled = blocked || busy || active || !verified;
		reset.disabled = blocked || busy || !active;
		remind.disabled = !board || busy;
		backup.hidden = reminder.hidden = !board;
		setupStep.toggleAttribute("data-backup-requested", requested);
		if (!start.disabled) trialStep.hidden = false;
		let next = start;
		if (!board) next = read;
		else if (!requested) next = backup;
		else if (active) next = reset;
		else if (verified) next = use;
		const action = next.disabled ? undefined : next;
		if (primary !== action) {
			primary?.classList.remove("primary");
			action?.classList.add("primary");
			primary = action;
		}
		node("#zero-history").hidden = !board?.history.length;
		const last = board?.history[0];
		const due = remind.checked && (!last || Date.now() - last.date >= 30 * day);
		node("#zero-board").textContent = board
			? `${board.key.slice(0, 12)} · ${active ? "Verified shifts active in this tab" : "Stored offsets"} · Last check: ${last ? new Date(last.date).toLocaleString() : "none here"}${due ? " · Recheck due" : ""}`
			: "";
		node("#device").textContent = active
			? "Device · Zero"
			: due
				? "Device · Due"
				: "Device";
		warm();
	}
	function details() {
		const check = board?.history[dates.selectedIndex];
		const rows = node("#zero-results");
		rows.replaceChildren();
		if (!check) return;
		const table = document.createElement("table");
		const head = table.createTHead().insertRow();
		for (const field of [
			"Input",
			"MS/s",
			"V/div",
			"Before",
			"Spread",
			"Trial",
			"DAC shift",
		]) {
			const th = document.createElement("th");
			th.textContent = field;
			head.append(th);
		}
		const body = table.createTBody();
		for (const result of check.results) {
			const { ch, slot, indices } = address(result.cell);
			for (const [i, index] of indices.entries()) {
				const row = body.insertRow();
				for (const value of [
					`CH${ch + 1}`,
					[1000, 500, 250][slot],
					ranges[index],
					result.before[i].mean.toFixed(2),
					result.before[i].spread.toFixed(2),
					result.after[i]?.mean.toFixed(2) ?? "—",
					result.accepted
						? result.delta
						: result.delta
							? "Rejected"
							: result.before.every(stable)
								? "Unchanged"
								: "Excluded",
				])
					row.insertCell().textContent = String(value);
				const { blocks, frames } = result.before[i];
				row.title = `${blocks ? "16-frame block means" : "Stored frame means"}: ${(blocks ?? frames).map((v) => v.toFixed(2)).join(", ")} · individual frame range ${Math.min(...frames).toFixed(2)} to ${Math.max(...frames).toFixed(2)} codes`;
			}
		}
		rows.append(table);
		const averaging = check.results.some((r) => r.before.some((v) => v.blocks))
			? " At 2 and 5 mV/div, spread compares four 16-frame averages. Individual frames must stay within ±24 codes."
			: "";
		node("#zero-detail").textContent =
			`Mean error in raw codes relative to 128.${averaging} ${check.results.filter((r) => r.accepted).length} of ${cells} groups improved. A dash means no stable correction was proposed. History is read-only.`;
	}
	function history() {
		dates.replaceChildren(
			...(board?.history ?? []).map(
				(h) => new Option(new Date(h.date).toLocaleString()),
			),
		);
		details();
	}
	dates.onchange = details;
	function forget() {
		if (board) setZeroOverride(board.device);
		board = undefined;
		verified = undefined;
		active = false;
		requested = false;
		trialStep.hidden = settingsStep.hidden = true;
		bare.checked = remind.checked = false;
		message("");
		history();
		update();
	}
	async function run(trial: boolean) {
		if (busy || blocked) return;
		busy = true;
		progress.hidden = !trial;
		progress.value = 0;
		update();
		try {
			await exclusive(async (device, signal) => {
				await storedProbe(device, message, async ({ info, offset, gain }) => {
					const key = await fingerprint(info, offset, gain),
						digest = await fingerprint(offset, gain);
					signal.throwIfAborted();
					const storage = `hantek.zero.${key}`;
					if (!trial) {
						shiftedTable(offset, Array(cells).fill(0));
						for (let cell = 0; cell < cells; cell++)
							simulateEndpoints(offset, cell);
						const blob = new Blob([
							new Uint8Array(
								offset.buffer,
								offset.byteOffset,
								offset.byteLength,
							).slice(),
							new Uint8Array(
								gain.buffer,
								gain.byteOffset,
								gain.byteLength,
							).slice(),
						]);
						if (
							(await fingerprint(new DataView(await blob.arrayBuffer()))) !==
							digest
						)
							throw Error("Backup verification failed.");
						signal.throwIfAborted();
						if (board?.key !== key) forget();
						board = { device, key, digest, backup: blob, history: [] };
						let warning = "";
						try {
							const saved = localStorage.getItem(storage);
							if (saved) {
								const entries: Check[] = JSON.parse(saved);
								if (Array.isArray(entries)) board.history = entries.slice(0, 8);
							}
							remind.checked =
								localStorage.getItem(`${storage}.remind`) === "yes";
							history();
						} catch {
							board.history = [];
							remind.checked = false;
							history();
							warning = " Local check history is unreadable or unavailable.";
						}
						message(
							`1,732 bytes verified · SHA-256 ${digest}. Download a backup before trying temporary offsets.${warning}`,
						);
						return;
					}
					if (
						!board ||
						board.device !== device ||
						board.key !== key ||
						!requested ||
						!bare.checked ||
						active
					)
						throw Error("Read this device again and confirm the setup.");
					verified = undefined;
					const results = await zeroTrial(
						offset,
						sampler(device, gain),
						signal,
						(n, text) => {
							progress.value = n;
							message(`${n}/${cells} · ${text}`);
						},
					);
					signal.throwIfAborted();
					const shifts = results.map((r) => (r.accepted ? r.delta : 0));
					const count = shifts.filter(Boolean).length;
					if (count) verified = shifts;
					board.history = [
						{ date: Date.now(), results },
						...board.history,
					].slice(0, 8);
					history();
					settingsStep.hidden = false;
					const excluded = results.filter(
						(r) => !r.before.every(stable),
					).length;
					let saved = true;
					try {
						localStorage.setItem(storage, JSON.stringify(board.history));
					} catch {
						saved = false;
					}
					message(
						`Stored offsets restored. ${count} of ${cells} groups improved. ${excluded} excluded for drift or offset. ${count ? "Use verified shifts to apply them until release or reload." : "No shift meets the acceptance criteria."}${saved ? "" : " History could not be saved."}`,
					);
				});
			});
		} catch (error) {
			message(
				error instanceof DOMException && error.name === "AbortError"
					? "Cancelled. No new profile applied."
					: `Check interrupted: ${error instanceof Error ? error.message : String(error)} No EEPROM changes.`,
			);
		} finally {
			busy = false;
			progress.hidden = true;
			bare.checked = false;
			update();
		}
	}
	read.onclick = () => void run(false);
	start.onclick = () => void run(true);
	cancel.onclick = stop;
	bare.onchange = update;
	dialog.addEventListener("cancel", (e) => {
		if (busy) {
			e.preventDefault();
			stop();
		}
	});
	dialog.addEventListener("close", () => {
		bare.checked = false;
		if (busy) stop();
		update();
	});
	backup.onclick = () => {
		if (!board) return;
		download(
			board.backup,
			`6204bd-${board.key.slice(0, 12)}-${board.digest.slice(0, 12)}.bin`,
		);
		requested = true;
		message(
			`Verify the download before running the trial. Expected SHA-256 ${board.digest}.`,
		);
		update();
	};
	remind.onchange = () => {
		if (!board) return;
		try {
			localStorage.setItem(
				`hantek.zero.${board.key}.remind`,
				remind.checked ? "yes" : "no",
			);
		} catch {
			remind.checked = !remind.checked;
			message("Cannot save a reminder in this browser.");
		}
		update();
	};
	use.onclick = () => {
		if (!board || !verified || busy || blocked) return;
		const { device, key } = board,
			shifts = verified;
		setZeroOverride(device, async ({ info, offset, gain }) => {
			if ((await fingerprint(info, offset, gain)) !== key)
				throw Error(
					"Scope or stored calibration changed. Release device and retry.",
				);
			return shiftedTable(offset, shifts);
		});
		active = true;
		message(
			"Temporary shifts apply on the next acquisition. Do not combine with an external fit made under different offsets.",
		);
		update();
	};
	reset.onclick = () => {
		if (board && !busy && !blocked) {
			setZeroOverride(board.device);
			active = false;
			message("Next acquisition will use the calibration stored on the scope.");
			update();
		}
	};
	return (device: USBDevice | undefined, unavailable: boolean) => {
		blocked = unavailable;
		if (device !== connected) {
			connected = device;
			since = performance.now();
			forget();
		} else update();
	};
}
