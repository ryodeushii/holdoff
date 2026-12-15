import "./offline.ts";
import { acquire } from "./acquire.ts";
import { burst, type Generator } from "./burst.ts";
import { describe, describeInputs, editor, suggest } from "./controls.ts";
import { createRecording } from "./disk.ts";
import { node } from "./dom.ts";
import { eventSearch } from "./event-search.ts";
import {
	type Condition,
	describeCondition,
	type Match,
	matches,
} from "./events.ts";
import { exportFrame } from "./exports.ts";
import { generator } from "./generator.ts";
import { MiB, type RawRecord } from "./history.ts";
import { library } from "./library.ts";
import { continuousOutput, type OutputState } from "./output.ts";
import { decodeFrame, playback } from "./playback.ts";
import { filter, probe } from "./probe.ts";
import { pulseGuide } from "./pulse-guide.ts";
import { demo, type Frame, load, type View } from "./record.ts";
import { defaults, ranges, type Settings, validate } from "./settings.ts";
import { type SweepPlan, type SweepPoint, sweep } from "./sweep.ts";
import { describeMode } from "./trigger.ts";
import {
	baseline,
	selectInterval,
	setThreshold,
	snapshot,
} from "./workspace.ts";

const button = (id: string) => node<HTMLButtonElement>(`#${id}`);
const run = button("run"),
	single = button("single"),
	autoset = button("autoset"),
	undo = button("undo"),
	setup = button("setup"),
	save = button("save");
const hardware = node<HTMLDialogElement>("#hardware");
const file = node<HTMLInputElement>("#file");
const available = window.isSecureContext && !!navigator.usb;
let selected: USBDevice | undefined;
let settings = defaults;
const previous: Settings[] = [];
let controller: AbortController | undefined;
let restart = false;
let running = false;
let recording = false;
let searching = false;
let displayed: Frame | undefined;
let pending = 0;
let offline = true;
const deck = playback((frame) => {
	displayed = frame;
	guide.display(frame);
	if (!controller) controls();
}, failure);
const search = eventSearch(
	deck,
	(condition) => void start("run", 0, condition),
);
const storage = library(
	(bytes) => void start("run", bytes),
	async (info) => {
		if (await deck.open(info)) {
			offline = true;
			updateThreshold();
			node("#stats").textContent = "";
			report(
				`${info.complete ? "Saved" : "Unfinished"} recording · ${info.count} separate frames · No USB commands.`,
				"Replay",
			);
		}
	},
);
button("library").onclick = () => {
	deck.pause();
	void storage.show(settings, deck.diskId, available);
};
function report(message: string, state = "Connecting") {
	node("#status").textContent = message;
	const tag = node("#state");
	tag.textContent = state;
	tag.dataset.state = state;
}
function failure(error: unknown) {
	report(error instanceof Error ? error.message : String(error), "Error");
}
function settingsBar() {
	node("#trigger").textContent = describe(settings);
	const channels = node("#channels");
	channels.replaceChildren();
	let index = 0;
	const descriptions = describeInputs(settings);
	for (const [i, c] of settings.channels.entries())
		if (c.enabled) {
			const tag = document.createElement("select");
			tag.dataset.ch = String(i + 1);
			tag.setAttribute("aria-label", `CH${i + 1} acquisition range at BNC`);
			const description = descriptions[index++];
			for (const range of ranges)
				tag.add(
					new Option(
						range === c.volts ? description : `CH${i + 1} · ${range} V/div`,
						String(range),
					),
				);
			tag.value = String(c.volts);
			tag.title =
				"Input range at BNC. Changing this during Run rearms acquisition.";
			tag.onchange = () => {
				const next = structuredClone(settings);
				next.channels[i].volts = Number(tag.value);
				tag.value = String(c.volts);
				quickApply(next);
			};
			channels.append(tag);
		}
}
function quickApply(next: Settings) {
	if (setup.disabled) return;
	try {
		validate(next);
	} catch (error) {
		failure(error);
		return;
	}
	configure(next);
}
function updateThreshold() {
	const enabled =
		!offline &&
		!setup.disabled &&
		!settings.roll &&
		!settings.alternate &&
		!settings.mode;
	setThreshold(enabled ? settings.source : -1, settings.level, (level) =>
		quickApply({ ...settings, level }),
	);
}
async function chooseScope() {
	if (!selected) {
		report("Choose your 6204BD in the device list.");
		selected = await navigator.usb.requestDevice({ filters: [filter] });
	}
	return selected;
}
let finite: OutputState = "Off";
const outputDrive = continuousOutput(chooseScope, controls, (text) => {
	if (!controller) report(text, "Generator");
});
function finishBurst() {
	if (finite !== "Unknown") finite = "Off";
}
function stopOutput() {
	if (finite !== "Off") stop();
	else outputDrive.stop();
}
const panel = generator(
	available,
	(request, continuous) => {
		if (finite !== "Off" || !available) return;
		if (continuous) {
			if (controller && (!running || recording || !selected)) return;
			void outputDrive.start(request).then(() => {
				if (outputDrive.state === "Off" && !controller)
					report("Generator output off.", "Stopped");
			}, failure);
		} else if (outputDrive.state === "Off" && !controller) void start(request);
	},
	stopOutput,
	() => {
		if (!displayed || controller) return;
		const region = snapshot().region;
		return {
			frame: displayed,
			start: region?.start ?? 0,
			end: region?.end ?? displayed.values[0].length,
		};
	},
	runSweep,
);
async function runSweep(
	plan: SweepPlan,
	wave: Generator,
	progress: (point: SweepPoint) => void,
) {
	if (
		controller ||
		!available ||
		finite !== "Off" ||
		outputDrive.state !== "Off"
	)
		throw new Error("Stop acquisition and output before sweeping.");
	deck.pause();
	const session = new AbortController();
	controller = session;
	finite = "Starting";
	controls();
	try {
		const device = await chooseScope();
		session.signal.throwIfAborted();
		await probe(
			device,
			(text) => report(text, "Connecting"),
			async (offset, gain) => {
				await sweep(
					device,
					offset,
					gain,
					plan,
					wave,
					settings,
					session.signal,
					(point) => {
						progress(point);
						report(
							`Sweep · ${point.hz.toLocaleString("en-US")} Hz · ${wave.vpp} Vpp · ${wave.offset} V DC`,
							"Generator",
						);
					},
					(state) => {
						finite = state === "Off" ? "Starting" : state;
						controls();
					},
				);
			},
		);
		session.signal.throwIfAborted();
		report("Sweep complete · Output-off command sent.", "Stopped");
	} catch (error) {
		if (!selected && session.signal.aborted) {
			const message =
				"USB disconnected during sweep. Unplug USB power before changing cables.";
			report(message, "Error");
			throw new Error(message);
		}
		if (
			session.signal.aborted &&
			error instanceof DOMException &&
			error.name === "AbortError"
		) {
			report("Sweep cancelled.", "Stopped");
			throw new Error("Sweep cancelled.");
		}
		failure(error);
		throw error;
	} finally {
		finishBurst();
		controller = undefined;
		controls();
	}
}
function switchingOutput() {
	return outputDrive.state === "Starting" || outputDrive.state === "Stopping";
}
function controls() {
	const name = node("#name");
	name.hidden = running;
	if (!running) name.textContent = displayed?.name ?? "";
	const busy = !!controller;
	run.textContent = busy ? "Stop" : "Run";
	run.dataset.busy = String(busy);
	run.disabled =
		!available || !!controller?.signal.aborted || (!busy && switchingOutput());
	for (const b of [single, autoset, button("check"), button("verify")])
		b.disabled = !available || busy || switchingOutput();
	if (settings.roll) autoset.disabled = true;
	button("open").disabled =
		button("device").disabled =
		button("demo").disabled =
		button("learn").disabled =
			busy;
	guide.disable(busy);
	button("forget").disabled = !selected || busy || outputDrive.state !== "Off";
	panel.update(
		finite !== "Off" ? finite : outputDrive.state,
		outputDrive.active,
		busy,
		running && !recording && !searching && !!selected,
	);
	button("library").disabled = busy;
	button("trigger").disabled = setup.disabled =
		switchingOutput() || (busy && (!running || recording || searching));
	for (const input of document.querySelectorAll<HTMLSelectElement>(
		"#channels select",
	))
		input.disabled = setup.disabled;
	updateThreshold();
	undo.disabled = !previous.length || setup.disabled;
	save.disabled = !displayed || busy;
	deck.controls(busy);
	search.update(
		displayed,
		settings.channels.flatMap((c, i) => (c.enabled ? [i + 1] : [])),
		available && !switchingOutput(),
		busy,
	);
}
function replay(frame: Frame, view?: View) {
	offline = true;
	deck.replay(frame, view);
	node("#stats").textContent = "";
	report("Offline · No USB commands.", "Replay");
}
button("demo").onclick = () => replay(demo());
const guide = pulseGuide(replay, snapshot, selectInterval);
button("open").onclick = () => {
	deck.pause();
	file.click();
};
file.onchange = async () => {
	const input = file.files?.[0];
	file.value = "";
	if (!input) return;
	try {
		if (input.size > 4 * MiB)
			throw new Error("Choose a session or CSV up to 4 MiB.");
		const { frame, view } = load(await input.text(), input.name);
		if (!controller) replay(frame, view);
	} catch (error) {
		failure(error);
	}
};
function configure(next: Settings, remember = true) {
	if (remember) {
		previous.push(settings);
		if (previous.length > 32) previous.shift();
	}
	settings = next;
	settingsBar();
	controls();
	if (running) {
		restart = true;
		stop();
	} else report("Settings ready for the next acquisition.", "Ready");
}
const edit = editor(configure);
button("trigger").onclick = setup.onclick = () => edit(settings);
undo.onclick = () => {
	const value = previous.pop();
	if (value) configure(value, false);
};
function stop() {
	if (!controller) return;
	controller.abort();
	report("Releasing the scope…", "Stopping");
	controls();
}
type Action = "run" | "single" | "autoset" | "check" | Generator;
async function start(action: Action, diskLimit = 0, condition?: Condition) {
	if (controller || !available || switchingOutput()) return;
	deck.pause();
	recording = diskLimit > 0;
	searching = !!condition;
	let writer: Awaited<ReturnType<typeof createRecording>> | undefined;
	let savedBytes = 0,
		reachedLimit = false;
	controller = new AbortController();
	const session = controller;
	running = action === "run";
	const output = typeof action === "object" ? action : undefined;
	if (output) finite = "Starting";
	controls();
	let s =
		action === "autoset" || (condition && !settings.roll)
			? { ...settings, auto: true, alternate: undefined, mode: undefined }
			: settings;
	let hit: Match | undefined;
	let mask: ReturnType<typeof baseline.monitor>;
	let marked = 0;
	let lastFailure: number | undefined;
	if (running) baseline.reset();
	let matchedFrame: Frame | undefined;
	let frames = 0,
		skips = 0,
		windowStart = 0;
	const times: number[] = [];
	const stats = node("#stats");
	stats.textContent = "";
	let preview: Settings | undefined;
	let autosetFrame: Frame | undefined;
	function paintLatest() {
		pending = 0;
		const reset = offline;
		offline = false;
		deck.latest(reset, matchedFrame);
		matchedFrame = undefined;
		if (reset) updateThreshold();
	}
	function flush() {
		if (!pending) return;
		cancelAnimationFrame(pending);
		paintLatest();
	}
	async function capture(
		raw: DataView,
		elapsed: number,
		triggered: boolean,
		applied = s,
	) {
		if (session.signal.aborted) return;
		const now = performance.now();
		if (!frames) windowStart = now - elapsed;
		const record: RawRecord = {
			generator: output,
			raw,
			settings: applied,
			triggered,
			time: performance.timeOrigin + now,
			sequence: ++frames,
		};
		// Probe a proposal without evicting the user's stopped capture or history.
		if (action === "autoset" && displayed) {
			autosetFrame = decodeFrame(record);
			session.abort();
			return;
		}
		deck.push(record, storage.retention);
		const monitor = running && baseline.armed();
		mask = undefined;
		if (condition || monitor) {
			matchedFrame = decodeFrame(record);
			if (condition) hit = matches(matchedFrame, condition, 1)[0];
			if (monitor) {
				mask = baseline.monitor(matchedFrame, marked);
				if (mask?.sample !== undefined) {
					deck.mark(record, mask.sample);
					lastFailure = mask.sample;
					marked++;
				}
			}
		} else matchedFrame = undefined;
		if (!running || hit || mask?.done) session.abort();
		if (pending) skips++;
		else pending = requestAnimationFrame(paintLatest);
		const source = `CH${applied.source + 1} ${describeMode(applied.mode, applied.falling)}`;
		const hardware = s.roll
			? "Roll · 25 kS/s · No trigger"
			: triggered
				? `${source}${applied.mode ? "" : " edge"}`
				: `${source} · Auto, untriggered · First 16 samples excluded`;
		report(
			condition
				? `Software · ${describeCondition(condition)}`
				: `${s.alternate ? "Alternating acquisitions · " : ""}${hardware}`,
			condition
				? "Searching"
				: recording
					? "Recording"
					: running
						? "Live"
						: "Captured",
		);
		times.push(elapsed);
		if (!running)
			stats.textContent = output
				? `${output.shape} · ${output.hz} Hz · ${output.vpp} Vpp · ${output.offset} V offset · ${output.cycles} cycles`
				: `Single record · ${elapsed.toFixed(1)} ms`;
		else if (frames === 1 || times.length % 10 === 0) {
			const sorted = times.toSorted((a, b) => a - b),
				n = sorted.length;
			// Figure spaces keep each field together when the status line wraps.
			const range = `${frames - n + 1}–${frames}`.padEnd(15, "\u2007");
			const fps = (1000 * n) / (now - windowStart);
			const median = (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2;
			const p95 = sorted[Math.ceil(n * 0.95) - 1];
			const field = (value: number) => value.toFixed(1).padStart(6, "\u2007");
			stats.textContent = `Frames ${range} · ${field(fps)} fps · p50 ${field(median)} / p95 ${field(p95)} ms · ${String(skips).padStart(7, "\u2007")} display skips`;
			if (n === 100) {
				times.length = 0;
				windowStart = now;
			}
		}
		if (recording) {
			writer ??= await createRecording(s, diskLimit);
			await writer.append(record, mask?.sample);
			savedBytes += raw.byteLength;
			if (savedBytes + raw.byteLength > diskLimit) {
				reachedLimit = true;
				session.abort();
			}
		}
	}
	try {
		const device = await chooseScope();
		controls();
		if (session.signal.aborted) {
			report("No acquisition started.", "Stopped");
			return;
		}
		node("#identity").textContent = "Checking board…";
		const progress = (text: string) => {
			if (!session.signal.aborted)
				report(text, text.startsWith("Armed") ? "Armed" : "Connecting");
		};
		const result = await probe(
			device,
			progress,
			action === "check"
				? undefined
				: async (offset, gain) => {
						if (session.signal.aborted) return;
						if (output) {
							const samples = await burst(
								device,
								offset,
								gain,
								session.signal,
								progress,
								output,
								(state) => {
									if (state === "Off" && finite === "Starting") return;
									finite = state === "Off" ? "Stopping" : state;
									controls();
								},
							);
							if (samples) {
								s = samples.settings;
								await capture(samples.raw, 0, true);
							}
						} else
							await acquire(
								device,
								offset,
								gain,
								session.signal,
								capture,
								progress,
								s,
							);
					},
		);
		if (output && !frames) session.signal.throwIfAborted();
		if (device !== selected)
			throw new Error(
				output
					? "Generator disconnected. Unplug USB power before changing cables."
					: "Scope disconnected. Select it again to resume.",
			);
		if (writer) await writer.finish();
		const identity = `6000 / V1.00 · Offset ${result.offset ? "present" : "missing"} · Gain ${result.gain ? "present" : "missing"} · USB median ${result.median.toFixed(2)} ms / p95 ${result.p95.toFixed(2)} ms`;
		node("#identity").textContent = identity;
		if (action === "check")
			report(identity, result.offset && result.gain ? "Checked" : "Error");
		else if (output && !output.loopback) {
			report(
				`Output-off command sent · ${output.shape} · ${output.hz} Hz · ${output.vpp} Vpp · ${output.cycles} cycles requested · No input capture.`,
				"Stopped",
			);
		} else {
			const summary = s.roll
				? `Roll · ${frames} ${frames === 1 ? "block" : "blocks"}`
				: `${frames} complete`;
			let message = `${summary} · ${outputDrive.active ? "Acquisition stopped · Generator running." : "Scope released."}`;
			if (output) message += ` Output off · CH${output.loopback} idle.`;
			if (writer)
				message += ` Saved ${(savedBytes / MiB).toFixed(2)} MiB locally.`;
			if (reachedLimit) message += " Disk limit reached.";
			if (marked) message += ` ${marked} failing frames marked.`;
			report(message, "Stopped");
			if (action === "autoset" && frames) {
				flush();
				const sample = autosetFrame ?? displayed;
				if (sample) preview = suggest(sample, s);
			}
		}
	} catch (error) {
		restart = false;
		if (!frames)
			node("#identity").textContent =
				"Check the USB connection before retrying.";
		if (
			error instanceof DOMException &&
			error.name === "NotFoundError" &&
			!selected
		)
			report("No device selected.", "Ready");
		else if (
			error instanceof DOMException &&
			error.name === "AbortError" &&
			session.signal.aborted
		)
			report("Cancelled · Acquisition stopped.", "Stopped");
		else if (recording && frames)
			failure(
				`${error instanceof Error ? error.message : String(error)} Recording interrupted. Check History for committed frames.`,
			);
		else failure(error);
	} finally {
		flush();
		if (output) finishBurst();
		controller = undefined;
		running = false;
		recording = false;
		searching = false;
		controls();
		if (mask?.done && node("#state").dataset.state !== "Error") {
			baseline.disarm();
			report(
				`${frames} frames · ${marked} marked · Last failure at sample ${lastFailure} · ${mask?.after ?? 0} after · ${writer ? "Saved locally · " : ""}Acquisition stopped${outputDrive.active ? " · Generator still running" : ""}`,
				"Stopped",
			);
		} else if (hit && condition) {
			search.found(hit, condition);
			if (node("#state").dataset.state !== "Error")
				report(
					`Software match · ${describeCondition(condition)} · ${frames} frames checked`,
					"Matched",
				);
		}
		if (preview) edit(preview, settings);
		if (restart) {
			restart = false;
			void start("run");
		}
	}
}
run.onclick = () => {
	if (controller) {
		restart = false;
		stop();
	} else void start("run");
};
single.onclick = () => start("single");
autoset.onclick = () => start("autoset");
button("check").onclick = button("verify").onclick = () => {
	hardware.close();
	void start("check");
};
button("device").onclick = () => {
	controls();
	hardware.showModal();
};
button("forget").onclick = () => {
	selected = undefined;
	hardware.close();
	controls();
	report(
		"Choose a device on the next run. Browser permissions are unchanged.",
		"Ready",
	);
};
for (const close of document.querySelectorAll<HTMLButtonElement>(
	"[data-close]",
))
	close.onclick = () => close.closest("dialog")?.close();
if (available) {
	navigator.usb.addEventListener("disconnect", (e) => {
		if (e.device !== selected) return;
		selected = undefined;
		restart = false;
		outputDrive.stop();
		controller?.abort();
		report("USB disconnected. Reconnect and select the scope again.", "Error");
		controls();
	});
	// Reuse a previous browser grant only when there is exactly one matching device.
	void navigator.usb
		.getDevices()
		.then((devices) => {
			const scopes = devices.filter(
				(d) =>
					d.vendorId === filter.vendorId && d.productId === filter.productId,
			);
			if (!selected && !controller && scopes.length === 1) {
				selected = scopes[0];
				controls();
			}
		})
		.catch(failure);
} else
	report(
		"WebUSB needs Chromium on HTTPS or localhost. Replay is available.",
		"Offline",
	);
window.addEventListener("beforeunload", (event) => {
	if (outputDrive.state !== "Off" || finite !== "Off") event.preventDefault();
});
window.addEventListener("pagehide", () => {
	outputDrive.stop();
	deck.pause();
	restart = false;
	controller?.abort();
});
window.addEventListener("keydown", (e) => {
	if (
		e.repeat ||
		e.altKey ||
		e.metaKey ||
		document.querySelector("dialog[open]") ||
		e.target instanceof HTMLInputElement ||
		e.target instanceof HTMLTextAreaElement ||
		e.target instanceof HTMLSelectElement
	)
		return;
	if (e.ctrlKey) {
		if (e.key === "z") {
			e.preventDefault();
			undo.click();
		}
		return;
	}
	if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
		e.preventDefault();
		run.click();
	}
	if (e.key === "s") single.click();
	if (e.key === "a") autoset.click();
});
save.onclick = () => {
	deck.pause();
	if (displayed) exportFrame(displayed, failure);
};
settingsBar();
controls();
