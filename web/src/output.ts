import { burst, durationMs, type Generator } from "./burst.ts";
import { probe } from "./probe.ts";

export type OutputState =
	"Off" | "Starting" | "Active" | "Stopping" | "Unknown";

// One connection lease spans all edits. Each replacement must finish muting
// its predecessor before it can program the next table.
export function continuousOutput(
	choose: () => Promise<USBDevice>,
	changed: () => void,
	progress: (text: string) => void,
) {
	let state: OutputState = "Off";
	let active: Generator | undefined;
	let pending: Generator | undefined;
	let current: AbortController | undefined;
	function transition(next: OutputState) {
		state = next;
		changed();
	}
	function finish() {
		pending = undefined;
		if (state !== "Unknown") transition("Off");
	}
	async function start(request: Generator) {
		if (state !== "Off" && state !== "Active") return;
		durationMs(request, true);
		pending = request;
		transition("Starting");
		if (current) {
			current.abort();
			return;
		}
		try {
			const device = await choose();
			if (!pending) return;
			await probe(device, progress, async (offset, gain) => {
				while (pending) {
					const next: Generator = pending;
					pending = undefined;
					const session = new AbortController();
					current = session;
					try {
						await burst(
							device,
							offset,
							gain,
							session.signal,
							progress,
							next,
							(value) => {
								if (value === "Unknown") transition("Unknown");
								if (value === "Active" && !session.signal.aborted) {
									active = next;
									transition("Active");
								}
							},
							true,
						);
					} catch (error) {
						if (
							!session.signal.aborted ||
							!(error instanceof DOMException && error.name === "AbortError")
						)
							throw error;
					} finally {
						current = undefined;
						active = undefined;
					}
				}
			});
		} finally {
			finish();
		}
	}
	function stop() {
		if (state === "Off" || state === "Unknown" || state === "Stopping") return;
		pending = undefined;
		transition("Stopping");
		current?.abort();
	}
	return {
		start,
		stop,
		get state() {
			return state;
		},
		get active() {
			return active;
		},
	};
}
