import "./playback.css";
import type { VisitHistory } from "./audit.ts";
import { describe, describeInputs } from "./controls.ts";
import { type RecordingInfo, readRecord } from "./disk.ts";
import { node } from "./dom.ts";
import { HistoryRing, MiB, type RawRecord, type Retention } from "./history.ts";
import type { DisplayFrame } from "./processing.ts";
import {
	conversionProfile,
	type Frame,
	legacyProfile,
	type View,
} from "./record.ts";
import { decode, intervalUs } from "./settings.ts";
import { bindAudit, bindEvidence, selectInterval, show } from "./workspace.ts";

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

export function decodeFrame(record: RawRecord): DisplayFrame {
	const { raw, settings: s, triggered, sequence } = record;
	const profile = s.legacyScale ? legacyProfile : conversionProfile;
	const enabled = s.channels.filter((c) => c.enabled);
	const setup = `${describeInputs(s).join(" · ")} · ${describe(s)}`;
	return {
		raw,
		acquisition: {
			profile,
			settings: s,
			sequence,
			usbCompletedMs: record.time,
		},
		trigger: s.roll
			? undefined
			: {
					channel: s.source + 1,
					level: s.level,
					falling: s.falling,
					sample: Math.floor((s.samples * (s.pretrigger ?? 50)) / 100),
				},
		generator: record.generator,
		displayContinuity: {
			sequence,
			time: record.time,
			settingsKey: setup,
		},
		name: `${s.roll ? "Block" : "Frame"} ${sequence}`,
		triggered: s.roll ? null : triggered,
		channels: s.channels.flatMap((c, i) => (c.enabled ? [i + 1] : [])),
		values: decode(raw, s, triggered),
		us: intervalUs(s),
		ranges: enabled.map((c) => c.volts * c.probe),
		setup: `${setup} · ${profile} · ${new Date(record.time).toISOString()} USB`,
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
	const faults = node<HTMLSelectElement>("#faults");
	const transport = node(".history");
	transport.setAttribute("role", "region");
	transport.setAttribute("aria-label", "Frame navigation");
	const seekBar = document.createElement("div");
	seekBar.className = "playback-seek";
	play.before(seekBar);
	seekBar.append(play, prev, slider, next, position);
	const jump = document.createElement("form");
	jump.className = "playback-jump";
	const jumpNumber = document.createElement("input");
	jumpNumber.id = "playback-frame";
	jumpNumber.type = "number";
	jumpNumber.min = "1";
	jumpNumber.step = "1";
	jumpNumber.required = true;
	const jumpLabel = document.createElement("label");
	jumpLabel.htmlFor = jumpNumber.id;
	jumpLabel.textContent = "Frame";
	const jumpSubmit = document.createElement("button");
	jumpSubmit.type = "submit";
	jumpSubmit.textContent = "Go";
	jumpSubmit.setAttribute("aria-label", "Go to frame");
	jump.append(jumpLabel, jumpNumber, jumpSubmit);
	jump.onsubmit = async (event) => {
		event.preventDefault();
		if (await seek(jumpNumber.valueAsNumber - 1)) jumpNumber.value = "";
	};
	const actions = document.createElement("div");
	actions.className = "playback-actions";
	pin.before(actions);
	const analyze = document.createElement("button");
	analyze.id = "playback-analyze";
	analyze.type = "button";
	analyze.textContent = "Analyze frame";
	analyze.onclick = () => {
		pause();
		node('nav [data-mode="analysis"]').click();
		node("#analysis .signal-mode select").focus();
	};
	actions.append(jump, pin, bookmarks, faults, analyze);
	bookmarks.setAttribute("aria-label", "Pinned frames");
	const retained: { record: RawRecord; sample: number }[] = [];
	let historyRevision = 0;
	function resetFaults(source?: RecordingInfo) {
		historyRevision++;
		retained.length = 0;
		faults.replaceChildren(new Option("Failures", ""));
		for (const { index, sample } of source?.faults ?? [])
			faults.add(new Option(`#${index + 1} · sample ${sample}`, String(index)));
		faults.hidden = faults.options.length === 1;
	}
	function mark(record: RawRecord, sample: number) {
		retained.push({ record, sample });
		faults.add(
			new Option(
				`#${record.sequence} · sample ${sample}`,
				String(record.sequence - 1),
			),
		);
		faults.hidden = false;
	}
	faults.onchange = async () => {
		if (!faults.value || busy) return;
		const target = Number(faults.value);
		faults.value = "";
		if (disk) {
			const marker = disk.faults?.find((m) => m.index === target);
			if (marker && (await seek(target)))
				selectInterval(marker.sample, marker.sample + 1);
			return;
		}
		const hit = retained.find((m) => m.record.sequence === target + 1);
		if (!hit || !ring) return;
		pause();
		const offset = hit.record.sequence - ring.at(0).sequence;
		display(hit.record, Math.max(0, offset));
		if (offset < 0) position.textContent = "Retained failure";
		selectInterval(hit.sample, hit.sample + 1);
	};
	let imported: { frame: Frame; view?: View } | undefined;
	const length = () => disk?.count ?? ring?.length ?? 1;
	function controls(active: boolean) {
		busy = active;
		faults.disabled = active;
		const count = length();
		const disabled = active || count < 2;
		slider.disabled = play.disabled = disabled;
		prev.disabled = disabled || index === 0;
		next.disabled = disabled || index >= count - 1;
		jump.hidden = count < 2;
		jumpNumber.disabled = jumpSubmit.disabled = active;
		jumpNumber.max = String(count);
		jumpNumber.placeholder = String(index + 1);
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
		const omitted =
			disk?.investigation && !bookmarks.value
				? disk.investigation.gaps.find((gap) => gap.index === index)?.skipped
				: undefined;
		stamp.textContent = current
			? `${clock(current.time)} UTC · ${omitted ? `${omitted} omitted · ` : ""}${current.settings.roll ? "Roll" : "gaps unknown"}`
			: "";
		usage.textContent = bookmarks.value
			? "Pinned in this tab"
			: ring
				? `${((ring.at(ring.length - 1).time - ring.at(0).time) / 1000).toFixed(1)} s · ${(ring.bytes / MiB).toFixed(2)} MiB`
				: disk
					? `${(disk.bytes / MiB).toFixed(2)} MiB · ${disk.complete ? "Saved" : "Unfinished"}`
					: "";
		if (busy) controls(true);
		paint(frame);
	}
	function display(
		record: RawRecord,
		i: number,
		reset = false,
		frame: Frame = decodeFrame(record),
	) {
		index = i;
		current = record;
		bookmarks.value = "";
		render(frame, reset);
	}
	function replay(frame: Frame, view?: View) {
		pause();
		disk = ring = current = undefined;
		resetFaults();
		jumpNumber.value = "";
		imported = { frame, view };
		index = 0;
		bookmarks.value = "";
		render(frame, true, view);
	}
	bindEvidence(async ({ time, name }) => {
		if (busy) {
			fail("Stop acquisition to inspect a trend frame.");
			return;
		}
		pause();
		const token = generation;
		const sequence = Number(/^(?:Frame|Block) ([0-9]+)$/.exec(name)?.[1]);
		let i = sequence - (ring?.at(0).sequence ?? 1);
		// Event recordings keep acquisition sequences, not contiguous frame IDs.
		for (const gap of disk?.investigation?.gaps ?? []) {
			if (i < gap.index) break;
			i -= gap.skipped;
		}
		const unavailable = "This trend frame is no longer in the active history.";
		if (!Number.isInteger(i) || i < 0 || i >= length()) {
			fail(unavailable);
			return;
		}
		try {
			const item = disk ? await readRecord(disk.id, i) : ring?.at(i);
			if (token !== generation || busy) return;
			if (
				!item ||
				Math.trunc(item.time) !== time ||
				item.sequence !== sequence
			) {
				fail(unavailable);
				return;
			}
			display(item, i);
			controls(false);
		} catch (e) {
			if (token === generation) fail(e);
		}
	});
	function push(record: RawRecord, retention: Retention) {
		if (record.sequence === 1) {
			imported = undefined;
			disk = undefined;
			ring = new HistoryRing(record, retention);
			jumpNumber.value = "";
			resetFaults();
		} else if (ring) {
			ring.push(record);
			historyRevision++;
		}
	}
	function latest(reset: boolean, decoded?: Frame) {
		if (ring)
			display(ring.at(ring.length - 1), ring.length - 1, reset, decoded);
	}
	async function seek(
		i: number,
		source = disk,
		open = false,
		expectedSource?: number,
	) {
		pause();
		const token = generation;
		try {
			const frame = source ? await readRecord(source.id, i) : ring?.at(i);
			if (
				!frame ||
				token !== generation ||
				(expectedSource !== undefined &&
					(expectedSource !== historyRevision || busy))
			)
				return false;
			if (open) {
				jumpNumber.value = "";
				disk = source;
				resetFaults(source);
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
			// Don't make replay wait through hours deliberately excluded from an investigation.
			if (
				disk?.investigation &&
				current &&
				frame.sequence > current.sequence + 1
			)
				origin = frame.time - performance.now();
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
	const visitHistory: VisitHistory = async (visit, progress) => {
		if (busy) throw Error("Stop acquisition before checking history.");
		if (bookmarks.value)
			throw Error("Return to history before checking records.");
		pause();
		const token = generation;
		const source = historyRevision;
		const currentSource = () =>
			token === generation && source === historyRevision && !busy;
		const count = length();
		const gaps = disk?.investigation?.gaps;
		let nextGap = 0;
		for (let i = 0; i < count; i++) {
			const raw = disk ? await readRecord(disk.id, i) : ring?.at(i);
			if (!currentSource()) return false;
			const frame = raw ? decodeFrame(raw) : imported?.frame;
			if (!frame) return false;
			const gap = gaps?.[nextGap];
			let skipped = 0;
			if (gap?.index === i) {
				skipped = gap.skipped;
				nextGap++;
			}
			if (!visit(frame, i, skipped)) return false;
			if (i % 16 === 15) {
				progress(i + 1);
				const { promise, resolve } = Promise.withResolvers<void>();
				setTimeout(resolve, 0);
				await promise;
				if (!currentSource()) return false;
			}
		}
		return true;
	};
	const historySource = () => historyRevision;
	async function inspect(i: number, expectedSource = historyRevision) {
		if (
			busy ||
			expectedSource !== historyRevision ||
			!Number.isInteger(i) ||
			i < 0 ||
			i >= length()
		)
			return false;
		if (imported) {
			if (bookmarks.value) returnToHistory();
			return true;
		}
		return seek(i, disk, false, expectedSource);
	}
	bindAudit({
		visitHistory,
		historySource,
		inspect,
		unfinished: () => disk?.complete === false,
	});
	// Read one frame at a time. Any transport action invalidates an in-flight search.
	async function find<T>(
		match: (frame: Frame, first: boolean) => T | undefined,
		backwards: boolean,
		progress: (count: number) => void,
	) {
		pause();
		const token = generation;
		const count = bookmarks.value || imported ? 1 : length();
		for (let step = 0; step < count; step++) {
			if (token !== generation || busy) return null;
			const i = (index + (backwards ? -step : step) + count) % count;
			const raw =
				step === 0
					? current
					: disk
						? await readRecord(disk.id, i)
						: ring?.at(i);
			if (token !== generation) return null;
			const frame = raw ? decodeFrame(raw) : imported?.frame;
			if (!frame) return;
			const result = match(frame, step === 0);
			if (result !== undefined) {
				if (step && raw) display(raw, i, false, frame);
				controls(false);
				return { result, frame };
			}
			if (step % 16 === 15) {
				progress(step + 1);
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				if (token !== generation) return null;
			}
		}
	}
	return {
		controls,
		find,
		visitHistory,
		historySource,
		inspect,
		pause,
		push,
		latest,
		mark,
		replay,
		open: (info: RecordingInfo) =>
			seek(info.investigation?.markers[0]?.index ?? 0, info, true),
		get recording() {
			return disk;
		},
		get diskId() {
			return disk?.id;
		},
	};
}
