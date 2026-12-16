import { node } from "./dom.ts";
import { type CapturePlan, captureBudget } from "./event-capture.ts";
import { eventEditor } from "./event-editor.ts";
import { eventTimeline } from "./event-timeline.ts";
import {
	type Condition,
	describeCondition,
	type Match,
	matches,
	validateCondition,
} from "./events.ts";
import { MiB } from "./history.ts";
import type { playback } from "./playback.ts";
import { physicalChannels, protocolSamplingIssue } from "./protocol-events.ts";
import type { Frame } from "./record.ts";
import { transientPanel } from "./transient-panel.ts";
import { selectInterval } from "./workspace.ts";

export function eventSearch(
	deck: ReturnType<typeof playback>,
	arm: (condition: Condition, plan?: CapturePlan) => void,
	frameBytes: () => number,
	liveSampleUs: () => number,
) {
	const query = node("#event-query"),
		result = node("#event-result");
	const previous = node<HTMLButtonElement>("#event-prev"),
		next = node<HTMLButtonElement>("#event-next"),
		run = node<HTMLButtonElement>("#event-arm");
	const fields = node<HTMLFieldSetElement>("#event-fields");
	let frame: Frame | undefined,
		channels: number[] = [],
		live: number[] = [];
	let last: Match | undefined,
		request = 0,
		searching = false,
		busy = false,
		available = false;
	const panel = transientPanel(deck);
	const timeline = eventTimeline(
		node("#event-timeline"),
		deck.inspect,
		selectInterval,
	);
	const capture = node<HTMLButtonElement>("#capture-start");
	const context = node<HTMLFieldSetElement>("#capture-fields");
	const count = node<HTMLInputElement>("#capture-count"),
		before = node<HTMLInputElement>("#capture-before"),
		after = node<HTMLInputElement>("#capture-after");
	const budget = node("#capture-budget");
	const plan = () => ({
		count: count.valueAsNumber,
		before: before.valueAsNumber,
		after: after.valueAsNumber,
	});
	function preview() {
		capture.disabled = true;
		try {
			const bytes = captureBudget(plan(), frameBytes());
			budget.textContent = `Up to ${bytes < MiB ? `${bytes / 1024} KiB` : `${(bytes / MiB).toFixed(2)} MiB`} raw`;
			capture.disabled = run.disabled;
		} catch (error) {
			budget.textContent =
				error instanceof Error ? error.message : String(error);
		}
	}
	context.oninput = preview;
	capture.onclick = () => {
		cancel();
		arm(editor.read(), plan());
	};
	const editor = eventEditor(query, () => {
		panel.clear();
		last = undefined;
		cancel();
		refresh();
	});
	function cancel() {
		if (searching) deck.pause();
		searching = false;
		request++;
		result.textContent = "";
	}
	function refresh() {
		const description = node("#event-description");
		previous.disabled = next.disabled = true;
		run.disabled = true;
		let condition: Condition | undefined;
		try {
			condition = editor.read();
			const protocol = condition.kind === "protocol";
			validateCondition(condition, protocol ? physicalChannels : channels);
			description.textContent = describeCondition(condition);
			if (
				frame &&
				(condition.kind === "bounce" || condition.kind === "settling") &&
				condition.holdUs > (frame.values[0].length - 1) * frame.us
			)
				description.textContent +=
					" · Stable window exceeds this capture. Increase depth or shorten the window.";
			if (frame && !busy) {
				// Protocol wiring can differ between retained captures.
				if (protocol) previous.disabled = next.disabled = false;
				try {
					validateCondition(condition, frame.channels);
					previous.disabled = next.disabled = false;
					const issue =
						condition.kind === "protocol" &&
						protocolSamplingIssue(condition, frame.us);
					if (issue)
						description.textContent += ` · This capture is too slow. ${issue}`;
				} catch {
					description.textContent += " · Inputs missing from this capture.";
				}
			}
			if (available && !busy) {
				try {
					validateCondition(condition, live);
					const issue =
						condition.kind === "protocol" &&
						condition.protocol === "can" &&
						protocolSamplingIssue(condition, liveSampleUs());
					run.disabled = !!issue;
					if (issue)
						description.textContent += ` · Live sample rate is too low. ${issue} Capture faster or choose a lower bit rate.`;
				} catch {
					description.textContent += " · Enable these inputs to arm.";
				}
			}
		} catch (error) {
			description.textContent =
				error instanceof Error ? error.message : String(error);
		}
		context.disabled = busy;
		preview();
		timeline.update(deck.recording, busy);
		panel.update(
			condition?.kind === "bounce" || condition?.kind === "settling"
				? condition
				: undefined,
			frame,
			!next.disabled,
		);
	}
	function show(match: Match, c: Condition, source: Frame, label: string) {
		last = match;
		const time = (index: number) => Number((source.us * index).toPrecision(7));
		const delay =
			c.kind === "sequence"
				? ` · A→B ${time(match.end - 1 - match.start)} µs`
				: "";
		const location =
			c.kind === "period" || c.kind === "jitter"
				? `${time(match.start)}–${time(match.end - 1)} µs evidence`
				: c.kind === "protocol"
					? `${time(match.start)}–${time(match.end)} µs`
					: `${time(match.start)} µs${delay}`;
		result.textContent = `${label} · ${source.name} · ${location}${match.detail ? ` · ${match.detail}` : ""}`;
		selectInterval(match.start, match.end);
		if (match.transient && (c.kind === "bounce" || c.kind === "settling"))
			panel.show(source, c, match.transient);
	}
	async function search(backwards: boolean) {
		if (searching) {
			cancel();
			return;
		}
		const c = editor.read();
		const id = ++request;
		searching = true;
		let wrap: Match | undefined;
		let undersampled = 0;
		try {
			const found = await deck.find(
				(candidate, first) => {
					if (
						c.kind === "protocol" &&
						c.protocol === "can" &&
						candidate.channels.includes(c.input) &&
						protocolSamplingIssue(c, candidate.us)
					) {
						undersampled++;
						return undefined;
					}
					const from = first ? last?.start : undefined;
					const limit =
						backwards || from !== undefined ? candidate.values[0].length : 1;
					const hits = matches(candidate, c, limit);
					const nearest = backwards ? hits.at(-1) : hits[0];
					if (first) wrap = nearest;
					if (from === undefined) return nearest;
					return backwards
						? hits.findLast((hit) => hit.start < from)
						: hits.find((hit) => hit.start > from);
				},
				backwards,
				(count) => {
					result.textContent = `Searching ${count} frames · Press again to cancel`;
				},
			);
			if (id !== request || found === null) return;
			if (found) show(found.result, c, found.frame, "History match");
			else if (wrap && frame) show(wrap, c, frame, "Wrapped");
			else
				result.textContent = undersampled
					? "No match in eligible captures."
					: "No match in retained samples.";
			if (undersampled)
				result.textContent += ` · Skipped ${undersampled} ${undersampled === 1 ? "capture" : "captures"} with too few samples per CAN bit.`;
		} catch (error) {
			if (id === request)
				result.textContent =
					error instanceof Error ? error.message : String(error);
		} finally {
			if (id === request) searching = false;
		}
	}
	previous.onclick = () => search(true);
	next.onclick = () => search(false);
	run.onclick = () => {
		cancel();
		arm(editor.read());
	};
	return {
		update(
			current: Frame | undefined,
			enabled: number[],
			canArm: boolean,
			active: boolean,
		) {
			if (active && !busy) cancel();
			if (current !== frame) {
				last = undefined;
				if (!searching) result.textContent = "";
			}
			frame = current;
			busy = active;
			available = canArm;
			live = enabled;
			const ids = [...new Set([...(current?.channels ?? []), ...live])];
			if (ids.join() !== channels.join()) {
				channels = ids;
				editor.setChannels(ids);
				last = undefined;
			}
			fields.disabled = busy;
			refresh();
		},
		found(match: Match, c: Condition) {
			if (frame) show(match, c, frame, "Software match");
		},
	};
}
