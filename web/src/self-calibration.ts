import { node } from "./dom.ts";
import {
	type EndpointCheck,
	type EndpointResult,
	endpointTrial,
} from "./endpoint-trial.ts";
import { changedCells } from "./offset-plan.ts";
import {
	type Operation,
	offsetTransaction,
	type Review,
} from "./offset-store.ts";
import { storedProbe } from "./probe.ts";
import { railEstimate } from "./rail-estimate.ts";
import { ranges } from "./settings.ts";
import type { Exclusive } from "./zero-center.ts";
import { address, fingerprint, type Result } from "./zero-model.ts";
import { centerPreview, sampler } from "./zero-trial.ts";

function showCenter(
	root: HTMLElement,
	first: Result[],
	repeat: Result[],
	stored: DataView,
) {
	const excluded = document.createElement("details"),
		summary = document.createElement("summary");
	summary.textContent = `Unchanged groups · ${repeat.filter((row) => !row.accepted).length}`;
	excluded.append(summary);
	for (const row of repeat) {
		const prior = first[row.cell];
		const { ch, slot, indices, at } = address(row.cell);
		const detail = document.createElement("details"),
			head = document.createElement("summary");
		const lo = stored.getUint16(at, true),
			hi = stored.getUint16(at + 2, true);
		const outcome = row.accepted
			? `${lo}–${hi} → ${lo + row.delta}–${hi + row.delta} · shift ${row.delta > 0 ? "+" : ""}${row.delta} · span ${hi - lo}`
			: prior.accepted
				? "Not repeatable"
				: prior.delta
					? "Failed first check"
					: "No eligible shift";
		head.textContent = `CH${ch + 1} · ${[1000, 500, 250][slot]} MS/s · ${ranges[indices[0]]}–${ranges[indices[indices.length - 1]]} V/div · ${outcome}`;
		detail.append(head);
		for (const [i, index] of indices.entries()) {
			const p = document.createElement("p");
			const reading = (r: Result) =>
				`${r.before[i].mean.toFixed(2)} → ${r.after[i]?.mean.toFixed(2) ?? "not tested"}`;
			p.textContent = `${ranges[index]} V/div · zero error in codes · first ${reading(prior)} · repeat ${reading(row)}`;
			detail.append(p);
		}
		(row.accepted ? root : excluded).append(detail);
	}
	root.append(excluded);
}

function showChecks(root: HTMLElement, checks: EndpointCheck[]) {
	const summary = document.createElement("details"),
		title = document.createElement("summary");
	title.textContent = `All ${checks.length} groups · baseline and rail evidence`;
	summary.append(title);
	for (const check of checks) {
		const { ch, slot, indices } = address(check.cell);
		const row = document.createElement("details"),
			label = document.createElement("summary");
		label.textContent = `CH${ch + 1} · ${[1000, 500, 250][slot]} MS/s · ${ranges[indices[0]]} V/div · ${check.reason}`;
		row.append(label);
		const baseline = document.createElement("p");
		baseline.textContent = `Center error ${check.baseline.mean.toFixed(2)} codes · spread ${check.baseline.spread.toFixed(2)} codes`;
		row.append(baseline);
		for (const point of check.points) {
			const p = document.createElement("p");
			const { median, low, upper, clipped } = railEstimate(
				point.frames,
				point.high,
			);
			p.textContent = `${point.high ? "High" : "Low"} DAC ${point.word} · median ${median.toFixed(5)} · ${point.frames.length === 4 ? "range" : "4th–13th"} ${low.toFixed(5)}–${upper.toFixed(5)} · ${clipped === undefined ? "unresolved" : clipped ? "at rail" : "inside"} · n=${point.frames.length}`;
			p.title = `Normalized frame means: ${point.frames.map((v) => v.toFixed(5)).join(", ")}`;
			row.append(p);
		}
		summary.append(row);
	}
	root.append(summary);
}
function showResults(root: HTMLElement, results: EndpointResult[]) {
	root.replaceChildren();
	for (const row of results) {
		const { ch, slot, indices } = address(row.cell);
		const detail = document.createElement("details"),
			head = document.createElement("summary");
		head.textContent = `CH${ch + 1} · ${[1000, 500, 250][slot]} MS/s · ${ranges[indices[indices.length - 1]]} V/div base · ${row.original.lo}–${row.original.hi} → ${row.proposed.lo}–${row.proposed.hi}`;
		detail.append(head);
		for (const [i, index] of indices.entries()) {
			const p = document.createElement("p");
			p.textContent = `${ranges[index]} V/div · ${row.before[i].mean.toFixed(2)} → ${row.after[i].mean.toFixed(2)} codes from zero`;
			detail.append(p);
		}
		root.append(detail);
	}
}

export function selfCalibration(
	exclusive: Exclusive,
	stop: () => void,
	clearScope: () => void,
) {
	const file = node<HTMLInputElement>("#endpoint-backup"),
		phrase = node<HTMLInputElement>("#endpoint-confirm");
	const preview = node<HTMLButtonElement>("#endpoint-run"),
		center = node<HTMLButtonElement>("#center-preview"),
		save = node<HTMLButtonElement>("#endpoint-save"),
		restore = node<HTMLButtonElement>("#endpoint-restore"),
		commit = node<HTMLButtonElement>("#endpoint-commit"),
		cancel = node<HTMLButtonElement>("#endpoint-cancel");
	const status = node("#endpoint-status"),
		results = node("#endpoint-results"),
		confirm = node("#endpoint-approval");
	const dialog = node<HTMLDialogElement>("#hardware");
	let board: string | undefined,
		blocked = true,
		bare = false,
		busy = false;
	let candidate: Extract<Operation, { kind: "save" }> | undefined;
	let pending: { review: Review; operation: Operation } | undefined;
	function message(text: string) {
		status.textContent = text;
	}
	function render() {
		const locked = blocked || busy || !board;
		preview.disabled = locked || !bare || !file.files?.length;
		center.disabled = preview.disabled;
		save.disabled = preview.disabled || !candidate;
		restore.disabled = locked || !file.files?.length;
		file.disabled = locked;
		confirm.hidden = !pending;
		phrase.disabled = locked;
		commit.disabled =
			locked ||
			!pending ||
			pending.review.phrase !== phrase.value ||
			(pending.operation.kind === "save" && !bare);
		cancel.disabled = !busy;
	}
	function invalidate() {
		pending = undefined;
		phrase.value = "";
		render();
	}
	function reset() {
		candidate = undefined;
		results.replaceChildren();
		file.value = "";
		invalidate();
	}
	async function run(
		action: "preview" | "center" | "save" | "restore" | "commit",
	) {
		const measuring = action === "preview" || action === "center";
		const selected = file.files?.[0],
			key = board;
		if (busy || blocked || !key || !selected) return;
		if (selected.size !== 1732) {
			message("Select the 1,732-byte stored calibration backup.");
			return;
		}
		const approval = action === "commit" ? pending : undefined;
		const operation =
			approval?.operation ??
			(action === "restore" ? { kind: "restore" as const } : candidate);
		if (action === "commit" && !approval) return;
		if (operation?.kind !== "restore" && !bare) return;
		const typed = phrase.value;
		busy = true;
		invalidate();
		if (measuring) {
			candidate = undefined;
			results.replaceChildren();
		}
		let attempted = false;
		try {
			await exclusive(async (device, signal) => {
				const backup = new Uint8Array(await selected.arrayBuffer());
				signal.throwIfAborted();
				await storedProbe(device, message, async (tables) => {
					const { info, offset, gain } = tables;
					if ((await fingerprint(info, offset, gain)) !== key)
						throw Error("Stored calibration changed. Read the tables again.");
					signal.throwIfAborted();
					if (measuring) {
						if (
							(await fingerprint(offset, gain)) !==
							(await fingerprint(new DataView(backup.buffer)))
						)
							throw Error("Backup does not match this scope.");
						let next: DataView;
						let measured: number[];
						if (action === "center") {
							const trial = await centerPreview(
								offset,
								sampler(device, gain),
								signal,
								message,
							);
							signal.throwIfAborted();
							showCenter(results, trial.first, trial.repeat, offset);
							next = trial.offset;
							measured = trial.repeat
								.filter((row) => row.accepted)
								.map((row) => row.cell);
						} else {
							const trial = await endpointTrial(
								device,
								offset,
								gain,
								signal,
								message,
							);
							signal.throwIfAborted();
							showResults(results, trial.results);
							showChecks(results, trial.checks);
							next = trial.offset;
							measured = trial.results.map((row) => row.cell);
						}
						if (!measured.length) {
							message(
								`No verified ${action === "center" ? "center" : "endpoint"} improvements. Stored calibration unchanged.`,
							);
							return;
						}
						const changes = changedCells(offset, next);
						if (
							changes.length !== measured.length ||
							!changes.every((cell) => measured.includes(cell))
						)
							throw Error("Preview does not match measured groups.");
						candidate = { kind: "save", offset: next, key };
						message(
							`${changes.length} verified pairs. Review the low/high DAC words and residuals. Nothing saved to the scope.`,
						);
						return;
					}
					if (!operation) throw Error("Run a new preview first.");
					message("Checking firmware, backup and two complete EEPROM reads…");
					const review = await offsetTransaction(
						device,
						tables,
						signal,
						operation,
						backup,
						localStorage,
						approval
							? {
									review: approval.review,
									phrase: typed,
									progress(text) {
										attempted = true;
										message(text);
									},
								}
							: undefined,
					);
					if (!approval) {
						signal.throwIfAborted();
						pending = { review, operation };
						node("#endpoint-challenge").textContent =
							`${review.kind === "save" ? "Save new offsets" : "Restore previous offsets"} · ${review.cells.length} pairs · ${review.from.slice(0, 12)} → ${review.to.slice(0, 12)}. Type ${review.phrase} to authorize this EEPROM change.`;
						commit.textContent =
							review.kind === "save"
								? "Save to scope"
								: "Restore previous calibration";
						message(
							`Backup verified · SHA-256 ${review.backup}. No write yet.`,
						);
						return;
					}
					clearScope();
					message(
						"Verified the complete EEPROM twice. Read stored tables again. Power-cycle before checking persistence and re-zeroing probes.",
					);
				});
			});
		} catch (error) {
			if (attempted) clearScope();
			message(error instanceof Error ? error.message : String(error));
		} finally {
			busy = false;
			render();
		}
	}
	file.onchange = () => {
		candidate = undefined;
		results.replaceChildren();
		invalidate();
		message("");
	};
	phrase.oninput = render;
	preview.onclick = () => void run("preview");
	center.onclick = () => void run("center");
	save.onclick = () => void run("save");
	restore.onclick = () => void run("restore");
	commit.onclick = () => void run("commit");
	cancel.onclick = stop;
	dialog.addEventListener("cancel", (e) => {
		if (busy) {
			e.preventDefault();
			stop();
		}
	});
	dialog.addEventListener("close", () => {
		if (busy) stop();
		else message("");
		reset();
	});
	return (
		key: string | undefined,
		unavailable: boolean,
		confirmed: boolean,
	) => {
		blocked = unavailable;
		bare = confirmed;
		if (board !== key) {
			board = key;
			reset();
			if (!busy) message("");
		}
		if (!bare) {
			candidate = undefined;
			if (pending?.operation.kind === "save") invalidate();
		}
		render();
	};
}
