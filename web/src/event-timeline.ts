import "./event-timeline.css";
import type { RecordingInfo } from "./disk.ts";

export function eventTimeline(
	root: HTMLElement,
	inspect: (index: number) => Promise<boolean>,
	select: (start: number, end: number) => void,
) {
	root.hidden = true;
	root.setAttribute("aria-labelledby", "event-timeline-title");
	root.innerHTML = `
		<div class="event-timeline-heading">
			<h3 id="event-timeline-title">Capture timeline</h3>
			<p class="event-timeline-summary"></p>
		</div>
		<p class="event-timeline-condition"></p>
		<div class="event-timeline-meta">
			<details class="event-timeline-settings">
				<summary>Recorded settings</summary>
				<pre tabindex="0" aria-label="Recorded settings"></pre>
			</details>
			<details class="event-timeline-gaps">
				<summary></summary>
				<pre tabindex="0" aria-label="Recording gaps"></pre>
			</details>
			<span>Frame numbers are saved positions. Use the acquisition history slider to inspect surrounding frames.</span>
		</div>
		<label class="event-timeline-search">Filter events
			<input type="search" placeholder="Frame, sample or detail" autocomplete="off">
		</label>
		<p class="event-timeline-results" role="status"></p>
		<fieldset aria-label="Recorded events">
			<ol class="event-timeline-rows" role="list" tabindex="0" aria-label="Events in chronological order"></ol>
		</fieldset>
		<p class="event-timeline-jump-status" role="status"></p>
	`;
	function element<T extends HTMLElement = HTMLElement>(selector: string) {
		const el = root.querySelector<T>(selector);
		if (!el) throw new Error(selector);
		return el;
	}
	const summary = element(".event-timeline-summary");
	const condition = element(".event-timeline-condition");
	const settings = element<HTMLDetailsElement>(".event-timeline-settings");
	const snapshot = element(".event-timeline-settings pre");
	const gaps = element<HTMLDetailsElement>(".event-timeline-gaps");
	const gapSummary = element(".event-timeline-gaps summary");
	const gapList = element(".event-timeline-gaps pre");
	const query = element<HTMLInputElement>("input");
	const results = element(".event-timeline-results");
	const controls = element<HTMLFieldSetElement>("fieldset");
	const rows = element(".event-timeline-rows");
	const jumpStatus = element(".event-timeline-jump-status");
	let recording: RecordingInfo | undefined;
	let request = 0;

	function render() {
		const markers = recording?.investigation?.markers ?? [];
		const filter = query.value.trim().toLowerCase();
		const items = document.createDocumentFragment();
		let shown = 0;
		for (const { index, start, end, detail } of markers) {
			const coordinates = `Frame ${index + 1} · Samples [${start}, ${end})`;
			if (
				filter &&
				!coordinates.toLowerCase().includes(filter) &&
				!detail.toLowerCase().includes(filter)
			)
				continue;

			const row = document.createElement("li");
			const range = document.createElement("span");
			range.className = "event-timeline-range";
			range.textContent = coordinates;
			const description = document.createElement("span");
			description.className = "event-timeline-detail";
			description.textContent = detail;
			const jump = document.createElement("button");
			jump.type = "button";
			jump.textContent = "Jump";
			jump.setAttribute("aria-label", `Jump to ${coordinates}`);
			jump.onclick = async () => {
				if (controls.disabled) return;
				const ticket = ++request;
				jumpStatus.textContent = `Opening frame ${index + 1}…`;
				const found = await inspect(index);
				if (ticket !== request) return;
				jumpStatus.textContent = found
					? `Selected ${coordinates}`
					: `Could not open frame ${index + 1}.`;
				if (found) select(start, end);
			};
			row.append(range, description, jump);
			items.append(row);
			shown++;
		}
		rows.replaceChildren(items);
		rows.scrollTop = 0;
		controls.hidden = !shown;
		results.textContent = !markers.length
			? "No events were saved."
			: !shown
				? "No events match this filter."
				: filter
					? `${shown} of ${markers.length} events`
					: "";
	}

	function renderGaps() {
		if (!gaps.open || gapList.firstChild) return;
		gapList.textContent =
			recording?.investigation?.gaps
				.map(
					({ index, skipped }) =>
						`Before frame ${index + 1}: ${skipped} not saved`,
				)
				.join("\n") ?? "";
	}

	query.oninput = render;
	gaps.ontoggle = renderGaps;

	return {
		update(info: RecordingInfo | undefined, busy: boolean) {
			if (controls.disabled !== busy) {
				controls.disabled = busy;
				if (busy) {
					request++;
					jumpStatus.textContent = "";
				}
			}
			if (recording === info) return;
			const investigation = info?.investigation;
			const sourceChanged = recording?.id !== info?.id;
			recording = info;
			request++;
			jumpStatus.textContent = "";
			root.hidden = !investigation;
			if (!info || !investigation) {
				rows.replaceChildren();
				snapshot.textContent = "";
				gapList.textContent = "";
				return;
			}
			if (sourceChanged) {
				query.value = "";
				settings.open = gaps.open = false;
			}
			const { before, after, count, description, markers } = investigation;
			const frameCount = `${info.count} saved ${info.count === 1 ? "frame" : "frames"}`;
			const partial = !info.complete || markers.length < count;
			const first = markers[0],
				last = markers.at(-1);
			const actual =
				first && last
					? ` · ${first.index}/${before} before first · ${info.count - last.index - 1}/${after} after last`
					: "";
			summary.textContent = `${markers.length} / ${count} events · ${frameCount}${actual}${partial ? " · Partial capture" : ""}`;
			condition.textContent = description;
			snapshot.textContent = investigation.settings;
			const omitted = investigation.gaps.reduce(
				(sum, gap) => sum + gap.skipped,
				0,
			);
			gapSummary.textContent = `${omitted} omitted ${omitted === 1 ? "frame" : "frames"}`;
			gapList.textContent = "";
			gaps.hidden = omitted === 0;
			renderGaps();
			query.disabled = markers.length === 0;
			render();
		},
	};
}
