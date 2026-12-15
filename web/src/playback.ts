import { describe, describeInputs } from "./controls.ts";
import { type RecordingInfo, readRecord } from "./disk.ts";
import { HistoryRing, MiB, type RawRecord, type Retention } from "./history.ts";
import type { Frame, View } from "./record.ts";
import { decode, intervalUs } from "./settings.ts";
import { node, show } from "./workspace.ts";

const slider = node<HTMLInputElement>("#history");
const play = node<HTMLButtonElement>("#play"),
	pin = node<HTMLButtonElement>("#pin"),
	prev = node<HTMLButtonElement>("#prev"),
	next = node<HTMLButtonElement>("#next");
const bookmarks = node<HTMLSelectElement>("#bookmarks");
const stamp = node("#stamp"),
	usage = node("#usage"),
	position = node("#position");
const clock = (time: number) => new Date(time).toISOString().slice(11, 23);

function decodeFrame(record: RawRecord): Frame {
	const { raw, settings: s, triggered, sequence } = record;
	const enabled = s.channels.filter((c) => c.enabled);
	return {
		raw,
		generator: record.generator,
		name: `${s.roll ? "Block" : "Frame"} ${sequence}`,
		triggered: s.roll ? null : triggered,
		channels: s.channels.flatMap((c, i) => (c.enabled ? [i + 1] : [])),
		values: decode(raw, s, triggered),
		us: intervalUs(s),
		ranges: enabled.map((c) => c.volts * c.probe),
		setup: `${describeInputs(s).join(" · ")} · ${describe(s)} · ${new Date(record.time).toISOString()} USB`,
	};
}

export function playback(
	paint: (frame: Frame) => void,
	fail: (error: unknown) => void,
) {
	let ring: HistoryRing | undefined;
	let disk: RecordingInfo | undefined;
	let current: RawRecord | undefined;
	let index = 0;
	let busy = false;
	let playing = false;
	let timer = 0,
		generation = 0;
	const pins = new Map<number, RawRecord>();
	let imported: { frame: Frame; view?: View } | undefined;
	const length = () => disk?.count ?? ring?.length ?? 1;
	function controls(active: boolean) {
		busy = active;
		const disabled = active || length() < 2;
		slider.disabled = play.disabled = disabled;
		prev.disabled = disabled || index === 0;
		next.disabled = disabled || index >= length() - 1;
		play.textContent = playing ? "Pause" : "Play";
		bookmarks.disabled = active || !pins.size;
		pin.disabled = !current || (!pins.has(current.time) && pins.size >= 32);
		pin.textContent = current && pins.has(current.time) ? "Unpin" : "Pin";
	}
	function pause() {
		generation++;
		clearTimeout(timer);
		playing = false;
		play.textContent = "Play";
	}
	function render(frame: Frame, reset: boolean, view?: View) {
		show(frame, reset, view);
		slider.max = String(length() - 1);
		slider.valueAsNumber = index;
		position.textContent = bookmarks.value
			? "Pinned"
			: `${index + 1} / ${length()}`;
		stamp.textContent = current
			? `${clock(current.time)} UTC · ${current.settings.roll ? "Roll" : "gaps unknown"}`
			: "";
		usage.textContent = bookmarks.value
			? "Pinned in this tab"
			: ring
				? `${((ring.at(ring.length - 1).time - ring.at(0).time) / 1000).toFixed(1)} s · ${(ring.bytes / MiB).toFixed(2)} MiB`
				: disk
					? `${(disk.bytes / MiB).toFixed(2)} MiB on disk`
					: "";
		if (busy) controls(true);
		paint(frame);
	}
	function display(record: RawRecord, i: number, reset = false) {
		const frame = decodeFrame(record);
		index = i;
		current = record;
		bookmarks.value = "";
		render(frame, reset);
	}
	function replay(frame: Frame, view?: View) {
		pause();
		disk = ring = current = undefined;
		imported = { frame, view };
		index = 0;
		bookmarks.value = "";
		render(frame, true, view);
	}
	function push(record: RawRecord, retention: Retention) {
		if (record.sequence === 1) {
			imported = undefined;
			disk = undefined;
			ring = new HistoryRing(record, retention);
		} else ring?.push(record);
	}
	function latest(reset: boolean) {
		if (ring) display(ring.at(ring.length - 1), ring.length - 1, reset);
	}
	async function seek(i: number, source = disk, open = false) {
		pause();
		const token = generation;
		try {
			const frame = source ? await readRecord(source.id, i) : ring?.at(i);
			if (!frame || token !== generation) return false;
			if (open) {
				disk = source;
				ring = undefined;
				imported = undefined;
			}
			display(frame, i, open || !!bookmarks.value);
			return true;
		} catch (error) {
			if (token === generation) {
				slider.valueAsNumber = index;
				fail(error);
			}
			return false;
		}
	}
	async function advance(token: number, origin: number) {
		const i = index + 1;
		if (i >= length()) {
			pause();
			return;
		}
		try {
			const frame = disk ? await readRecord(disk.id, i) : ring?.at(i);
			if (!frame || token !== generation) return;
			const delay = Math.max(0, frame.time - origin - performance.now());
			timer = window.setTimeout(
				() => {
					if (token !== generation) return;
					display(frame, i);
					void advance(token, origin);
				},
				Math.min(delay, 2147483647),
			);
		} catch (error) {
			if (token === generation) {
				pause();
				fail(error);
			}
		}
	}
	play.onclick = async () => {
		if (playing) {
			pause();
			return;
		}
		if ((index === length() - 1 || bookmarks.value) && !(await seek(0))) return;
		if (!current || busy) return;
		playing = true;
		controls(false);
		void advance(++generation, current.time - performance.now());
	};
	slider.oninput = () => seek(slider.valueAsNumber);
	prev.onclick = () => seek(index - 1);
	next.onclick = () => seek(index + 1);
	function returnToHistory() {
		if (imported) replay(imported.frame, imported.view);
		else void seek(index);
	}
	pin.onclick = () => {
		if (!current) return;
		const viewingPin = !!bookmarks.value;
		if (pins.has(current.time)) pins.delete(current.time);
		else if (pins.size < 32) pins.set(current.time, current);
		bookmarks.replaceChildren(new Option(`Pins (${pins.size})`, ""));
		for (const frame of pins.values())
			bookmarks.add(
				new Option(
					`${clock(frame.time)} · #${frame.sequence}`,
					String(frame.time),
				),
			);
		if (viewingPin) returnToHistory();
		controls(busy);
	};
	bookmarks.onchange = () => {
		const frame = pins.get(Number(bookmarks.value));
		if (!frame) return returnToHistory();
		pause();
		current = frame;
		render(decodeFrame(frame), true);
	};
	return {
		controls,
		pause,
		push,
		latest,
		replay,
		open: (info: RecordingInfo) => seek(0, info, true),
		get diskId() {
			return disk?.id;
		},
	};
}
