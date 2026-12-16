import { canGroups, estimateCanRate } from "./can-traffic.ts";
import type { Decoded } from "./decode.ts";
import type { CanFilter } from "./decode-timeline.ts";
import "./can-panel.css";

const hex = (n: number, width = 2) =>
	n.toString(16).toUpperCase().padStart(width, "0");
function parseHex(text: string) {
	if (!text.trim()) return undefined;
	return /^(?:0x)?[0-9a-f]+$/i.test(text.trim())
		? Number.parseInt(text, 16)
		: NaN;
}
export function canPanel(
	toolbar: HTMLElement,
	reset: () => void,
	open: (slot: string, start: number) => void,
) {
	const panel = document.createElement("details");
	panel.className = "can-panel";
	panel.hidden = true;
	panel.innerHTML = `<summary>CAN traffic <span></span></summary>
 <div class="signal-fields">
 <label class="signal-field">ID (hex)<input name="can-id" placeholder="Any" maxlength="10"></label>
 <label class="signal-field">Format<select name="can-format"><option value="">Either</option><option value="std">11-bit</option><option value="ext">29-bit</option></select></label>
 <label class="signal-field">Byte (hex)<input name="can-byte" placeholder="Any" maxlength="4"></label>
 <label class="signal-field">Index (0–7)<select name="can-index"><option value="">Any</option>${Array.from({ length: 8 }, (_, i) => `<option>${i}</option>`).join("")}</select></label>
 <label class="signal-field">Fault<select name="can-fault"><option value="">All frames</option><option value="any">Any fault</option><option value="crc">CRC</option><option value="stuff">Stuffing</option><option value="form">Form</option><option value="no-ack">No ACK</option><option value="unsupported">FD / reserved</option></select></label>
 <label class="signal-field">Max interval (µs)<input name="can-limit" type="number" min="0" step="any" placeholder="Off"></label>
 <button class="signal-action" type="button">Clear CAN</button></div>
 <p>Full record · Data frames only. Highlighted bytes changed in the latest payload. A late return may indicate a missing message, not proof of loss.</p>
 <div class="can-groups"></div>`;
	toolbar.after(panel);
	const [id, byte, limit] = panel.querySelectorAll("input");
	const [format, index, fault] = panel.querySelectorAll("select");
	const summary = panel.querySelector("summary span") as HTMLElement;
	const list = panel.querySelector(".can-groups") as HTMLElement;
	const detect = document.createElement("button");
	detect.className = "signal-action can-detect";
	detect.type = "button";
	detect.textContent = "Detect bit rate";
	detect.hidden = true;
	const note = document.createElement("output");
	note.className = "can-rate";
	toolbar.append(detect, note);
	function set(f?: CanFilter) {
		id.value = f?.id === undefined ? "" : hex(f.id, 3);
		format.value = f?.extended === undefined ? "" : f.extended ? "ext" : "std";
		byte.value = f?.byte === undefined ? "" : hex(f.byte);
		index.value = String(f?.index ?? "");
		fault.value = f?.fault ?? "";
		limit.value = String(f?.maxUs ?? "");
	}
	function read(): CanFilter | undefined {
		if (
			!id.value &&
			!format.value &&
			!byte.value &&
			!index.value &&
			!fault.value &&
			!limit.value
		)
			return;
		return {
			id: parseHex(id.value),
			extended: format.value ? format.value === "ext" : undefined,
			byte: parseHex(byte.value),
			index: index.value ? Number(index.value) : undefined,
			fault: (fault.value || undefined) as CanFilter["fault"],
			maxUs: limit.value ? limit.valueAsNumber : undefined,
		};
	}
	let streams: { slot: string; rows: Decoded[] }[] = [];
	let us = 0;
	function render() {
		if (!panel.open || panel.hidden) return;
		const fragment = document.createDocumentFragment();
		for (const stream of streams) {
			const groups = canGroups(
				stream.rows,
				us,
				limit.valueAsNumber > 0 ? limit.valueAsNumber : undefined,
			);
			for (const g of groups) {
				const row = document.createElement("div");
				const button = document.createElement("button");
				button.type = "button";
				button.className = "signal-action";
				button.textContent = `${stream.slot} · ${g.extended ? "Ext" : "Std"} 0x${hex(g.id, g.extended ? 8 : 3)}`;
				const jump = (start: number) => {
					set({
						id: g.id,
						extended: g.extended,
						maxUs: limit.valueAsNumber > 0 ? limit.valueAsNumber : undefined,
					});
					open(stream.slot, start);
				};
				button.onclick = () => jump(g.start);
				const bytes = document.createElement("span");
				for (
					let i = 0;
					i < Math.max(g.last.length, (g.changed.at(-1) ?? -1) + 1);
					i++
				) {
					const cell = document.createElement(
						g.changed.includes(i) ? "mark" : "span",
					);
					cell.textContent = g.last[i] === undefined ? "—" : hex(g.last[i]);
					bytes.append(cell, " ");
				}
				const interval = document.createElement("span");
				interval.textContent = `${g.count} ${g.count === 1 ? "frame" : "frames"} · ${g.minUs === undefined ? "No interval" : `${Number(g.minUs.toPrecision(6))}${g.maxUs !== g.minUs ? `–${Number(g.maxUs?.toPrecision(6))}` : ""} µs`}`;
				row.append(button, bytes, interval);
				if (g.late.length) {
					const late = document.createElement("select");
					late.setAttribute(
						"aria-label",
						`Late returns for ${button.textContent}`,
					);
					late.className = "signal-action";
					late.add(new Option(`${g.late.length} late`, ""));
					for (const start of g.late)
						late.add(
							new Option(
								`${Number((start * us).toPrecision(7))} µs`,
								String(start),
							),
						);
					late.onchange = () => {
						if (late.value) jump(Number(late.value));
					};
					row.append(late);
				}
				fragment.append(row);
			}
		}
		list.replaceChildren(fragment);
	}
	panel.ontoggle = render;
	panel.querySelector(".signal-fields")?.addEventListener("input", reset);
	const clear = panel.querySelector("button") as HTMLButtonElement;
	clear.onclick = () => {
		set();
		reset();
	};
	return {
		set,
		read,
		update(active: boolean, available: boolean) {
			panel.hidden = !available;
			detect.hidden = !active;
			note.hidden = !active;
			if (!active) note.textContent = "";
		},
		bindRate(
			get: () => {
				signal?: Float64Array;
				us: number;
				level: number;
				high: boolean;
			},
			rate: HTMLInputElement,
		) {
			detect.onclick = () => {
				const { signal, us, level, high } = get();
				const guess =
					signal && Number.isFinite(level)
						? estimateCanRate(signal, us, level, high)
						: undefined;
				if (guess) {
					rate.value = String(guess.rate);
					reset();
				}
				note.textContent = guess
					? `Applied ${guess.rate} bit/s · ${guess.count} CRC valid at detection`
					: "No unique CRC-valid rate. Check input, threshold and sampling.";
			};
			toolbar.addEventListener("input", () => {
				note.textContent = "";
			});
		},
		traffic(
			a: Decoded[] | undefined,
			b: Decoded[] | undefined,
			interval: number,
		) {
			if (panel.hidden) return;
			streams = [];
			if (a) streams.push({ slot: "A", rows: a });
			if (b) streams.push({ slot: "B", rows: b });
			us = interval;
			const count = (a?.length ?? 0) + (b?.length ?? 0);
			summary.textContent = `· ${count} ${count === 1 ? "event" : "events"}${id.value || format.value || byte.value || fault.value ? " · filtered" : ""}`;
			render();
		},
		restore(f?: CanFilter) {
			set(f);
			panel.open = !!f;
			note.textContent = "";
		},
	};
}
