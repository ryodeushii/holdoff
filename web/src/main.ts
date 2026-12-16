import "./offline.ts";
import "./trigger-preview.css";
import { acquire } from "./acquire.ts";
import { captureRecipe, recipeView } from "./analysis-recipe.ts";
import { burst, type Generator } from "./burst.ts";
import { describe, describeInputs, editor, suggest } from "./controls.ts";
import { DeliveryStats } from "./delivery.ts";
import { createRecording } from "./disk.ts";
import { node } from "./dom.ts";
import {
	type CapturePlan,
	captureEvents,
	type Investigation,
} from "./event-capture.ts";
import { eventSearch } from "./event-search.ts";
import {
	type Condition,
	describeCondition,
	type Match,
	matches,
} from "./events.ts";
import { experimentControls } from "./experiment-controls.ts";
import { exportFrame } from "./exports.ts";
import { generator } from "./generator.ts";
import { MiB, type RawRecord } from "./history.ts";
import { selectedInputs, selectedView } from "./input-view.ts";
import { inspectionPanel, type LiveInspection } from "./inspection-panel.ts";
import { library } from "./library.ts";
import { continuousOutput, type OutputState } from "./output.ts";
import { decodeFrame, playback } from "./playback.ts";
import { filter, probe } from "./probe.ts";
import { assertProbeZeroMatches, mountProbeZero } from "./probe-zero.ts";
import { pulseGuide } from "./pulse-guide.ts";
import { demo, type Frame, load, sessionMiB, type View } from "./record.ts";
import {
	type RecordingTiming,
	recordingStopLabel,
} from "./recording-duration.ts";
import { recordingSession } from "./recording-session.ts";
import { RecordingStatus, recordingFailure } from "./recording-status.ts";
import { referencePicker } from "./reference-picker.ts";
import {
	captureLayout,
	defaults,
	intervalUs,
	ranges,
	type Settings,
	validate,
} from "./settings.ts";
import { type SweepPlan, type SweepPoint, sweep } from "./sweep.ts";
import { switchLab } from "./switch-lab.ts";
import { describeMode } from "./trigger.ts";
import { triggerWait } from "./trigger-wait.ts";
import {
	baseline,
	selectInterval,
	setThreshold,
	show,
	snapshot,
	testDraft,
} from "./workspace.ts";
import { type Exclusive, zeroCenter } from "./zero-center.ts";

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
let retained: { frame: Frame; view: View } | undefined;
const previousFrame = node("#previous-frame");
const reviewFrame = button("review-frame");
let pending = 0;
let offline = true;
const deck = playback((frame) => {
	if (retained) {
		retained = undefined;
		previousFrame.hidden = true;
	}
	displayed = frame;
	guide.display(frame);
	if (!controller) controls();
}, failure);
const openLab = switchLab(deck.visitHistory);
button("switch-welcome").onclick = button("switch-lab").onclick = () => {
	deck.pause();
	openLab(!!displayed || !!retained);
};
const search = eventSearch(
	deck,
	(condition, plan) => void start("run", { condition, plan }),
	() => captureLayout(settings).bytes,
	() => intervalUs(settings),
	() => settings.samples,
);
const tests = inspectionPanel(
	node('#lab [data-lab="audit"]'),
	deck,
	testDraft,
	baseline.snapshot,
	async (inspection, diskLimit, diskSeconds) => {
		if (controller || !available || switchingOutput())
			throw Error("Stop the current acquisition before running a test.");
		if (baseline.armed())
			throw Error("Disarm comparison stopping before running a test.");
		await start("run", { inspection, diskLimit, diskSeconds });
	},
);
const storage = library(
	(diskLimit, diskSeconds, diskDestination) =>
		void start("run", { diskLimit, diskSeconds, diskDestination }),
	async (info) => {
		if (await deck.open(info)) {
			offline = true;
			updateThreshold();
			node("#stats").textContent = "";
			if (info.investigation) showInvestigation(info.investigation);
			report(
				`${info.complete ? "Saved" : "Unfinished"} recording · ${info.count === 1 ? "1 frame" : `${info.count} separate frames`} · No USB commands.`,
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
						range === c.volts
							? description
							: `CH${i + 1} ${Number((range * c.probe).toPrecision(5))} V/div ${c.ac ? "AC" : "DC"} ×${c.probe}`,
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
	} catch {
		edit(next);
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
					report("Generator idle in this tab. Output not measured.", "Stopped");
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
const updateExperiments = experimentControls(
	() => !controller && finite === "Off" && outputDrive.state === "Off",
	() => tests.ready(),
	(includeAnalysis, includeTest) => {
		if (includeAnalysis && !displayed)
			throw Error("Open a frame before including its analysis.");
		const inspection = includeTest ? tests.snapshot() : undefined;
		if (includeTest && !inspection)
			throw Error("Freeze or load a test in Measurements first.");
		return {
			acquisition: settings,
			...panel.readSetup(),
			inspection,
			analysis:
				includeAnalysis && displayed
					? captureRecipe(displayed, snapshot())
					: undefined,
		};
	},
	(next) => {
		deck.pause();
		panel.restoreSetup(next);
		baseline.disarm();
		configure(next.acquisition);
		if (next.inspection) tests.restore(next.inspection);
	},
	(recipe) => {
		if (!displayed)
			throw Error("Open a compatible frame first, then return to Experiment.");
		const view = recipeView(recipe, displayed);
		deck.pause();
		baseline.disarm();
		show(displayed, true, view);
	},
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
				await assertProbeZeroMatches(settings, offset, gain);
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
const calibrationSession: Exclusive = async (work) => {
	if (
		controller ||
		!available ||
		finite !== "Off" ||
		outputDrive.state !== "Off"
	)
		throw Error("Stop capture and generator output first.");
	const session = new AbortController();
	controller = session;
	deck.pause();
	controls();
	try {
		const device = await chooseScope();
		session.signal.throwIfAborted();
		updateZeroCenter(device, true);
		await work(device, session.signal);
		if (device === selected)
			report("Calibration Center · Scope released.", "Ready");
	} finally {
		controller = undefined;
		controls();
	}
};
const updateZeroCenter = zeroCenter(calibrationSession, stop);
const updateProbeZero = mountProbeZero(
	node("#probe-zero"),
	() => settings,
	configure,
	calibrationSession,
	stop,
);
function controls() {
	const name = node("#name");
	name.hidden = running;
	if (!running) name.textContent = displayed?.name ?? "";
	const busy = !!controller;
	const calibrationBlocked =
		!available || busy || finite !== "Off" || outputDrive.state !== "Off";
	updateZeroCenter(selected, calibrationBlocked);
	updateProbeZero(calibrationBlocked);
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
	button("switch-welcome").disabled = button("switch-lab").disabled =
		busy || finite !== "Off" || outputDrive.state !== "Off";
	guide.disable(busy);
	button("forget").disabled = !selected || busy || outputDrive.state !== "Off";
	panel.update(
		finite !== "Off" ? finite : outputDrive.state,
		outputDrive.active,
		busy,
		running && !recording && !searching && !!selected,
	);
	updateExperiments();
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
	reviewFrame.disabled = busy;
	deck.controls(busy);
	tests.update(busy, available && !switchingOutput(), settings);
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
	if (view?.comparison) baseline.use(view.comparison.frame, view.comparison);
	node("#stats").textContent = "";
	report("Offline · No USB commands.", "Replay");
}
referencePicker((record, name) =>
	baseline.use({ ...decodeFrame(record), name }),
);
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
		if (input.size > sessionMiB * MiB)
			throw new Error(`Choose a session or CSV up to ${sessionMiB} MiB.`);
		const { frame, view } = load(await input.text(), input.name);
		if (!controller) replay(frame, view);
	} catch (error) {
		failure(error);
	}
};
function projectInputs() {
	const frame = retained?.frame ?? displayed;
	if (!frame) return;
	const visible = selectedInputs(frame, settings);
	if (visible === frame && !retained) return;
	deck.pause();
	retained ??= { frame, view: snapshot(true) };
	previousFrame.hidden = visible === frame;
	node("#previous-label").textContent = visible
		? "Previous capture · Selected inputs only"
		: "No samples yet for the selected inputs.";
	displayed = visible;
	if (visible) {
		show(
			visible,
			true,
			visible === frame
				? retained.view
				: selectedView(frame, retained.view, visible),
		);
		if (visible === frame) retained = undefined;
	} else {
		node("#record").hidden = true;
		node("#info").textContent = "No matching inputs in previous capture";
	}
}
reviewFrame.onclick = () => {
	if (!retained || controller) return;
	const { frame, view } = retained;
	retained = undefined;
	previousFrame.hidden = true;
	displayed = frame;
	offline = true;
	show(frame, true, view);
	controls();
	report(
		"Reviewing the original capture. Input settings are unchanged.",
		"Replay",
	);
};
function configure(next: Settings, remember = true) {
	if (remember) {
		previous.push(settings);
		if (previous.length > 32) previous.shift();
	}
	const changed = next.channels.some(
		(c, i) => c.enabled !== settings.channels[i].enabled,
	);
	settings = next;
	if (changed) {
		// A paint queued by the old run must not undo the input selection.
		if (pending) cancelAnimationFrame(pending);
		pending = 0;
		projectInputs();
	}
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
	report(
		restart
			? "Stopping the previous acquisition to apply settings…"
			: "Stopping acquisition…",
		"Stopping",
	);
	controls();
}
type Action = "run" | "single" | "autoset" | "check" | Generator;
function showInvestigation(investigation: Investigation) {
	const first = investigation.markers[0];
	if (first) selectInterval(first.start, first.end);
	if (node("#dock").hidden || node("#events").hidden)
		button("event-toggle").click();
	requestAnimationFrame(() =>
		node("#event-timeline").scrollIntoView({ block: "nearest" }),
	);
}
async function start(
	action: Action,
	{
		diskLimit = 0,
		diskSeconds,
		diskDestination,
		inspection,
		condition,
		plan,
	}: {
		diskLimit?: number;
		diskSeconds?: number;
		diskDestination?: FileSystemFileHandle;
		inspection?: LiveInspection;
		condition?: Condition;
		plan?: CapturePlan;
	} = {},
) {
	if (controller || !available || switchingOutput()) return;
	if (plan && baseline.armed()) {
		failure("Disarm comparison stopping before capturing events.");
		return;
	}
	deck.pause();
	recording = diskLimit > 0 || !!plan;
	searching = !!condition;
	let writer: Awaited<ReturnType<typeof createRecording>> | undefined;
	let savedBytes = 0;
	const writes = new RecordingStatus();
	async function persist(
		target: NonNullable<typeof writer>,
		record: RawRecord,
		sample?: number,
	) {
		const started = performance.now();
		const slow = setTimeout(
			() =>
				report(
					`Waiting for storage after frame ${record.sequence}. Acquisition pauses until the write finishes.`,
					"Saving",
				),
			1000,
		);
		try {
			await target.append(record, sample);
			writes.observe(record.time, performance.now() - started);
			savedBytes += record.raw.byteLength;
		} finally {
			clearTimeout(slow);
		}
	}
	let fileStatus = "";
	let recordingClock: ReturnType<typeof recordingSession> | undefined;
	let timing: RecordingTiming | undefined;
	controller = new AbortController();
	const session = controller;
	running = action === "run";
	if ((running || action === "single") && !retained) projectInputs();
	const output = typeof action === "object" ? action : undefined;
	if (output) finite = "Starting";
	controls();
	let s =
		action === "autoset" || (condition && !settings.roll)
			? { ...settings, auto: true, alternate: undefined, mode: undefined }
			: settings;
	let investigation: ReturnType<typeof captureEvents> | undefined;
	let hit: Match | undefined;
	let mask: ReturnType<typeof baseline.monitor>;
	let marked = 0;
	let lastFailure: number | undefined;
	if (running) baseline.reset();
	let matchedFrame: Frame | undefined;
	let frames = 0;
	const delivery = running ? new DeliveryStats() : undefined;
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
		if (session.signal.aborted || recordingClock?.expired()) return;
		const now = performance.now();
		const record: RawRecord = {
			generator: output,
			raw,
			settings: applied,
			triggered,
			time: performance.timeOrigin + now,
			sequence: ++frames,
		};
		// Probe a proposal without evicting the user's stopped capture or history.
		if (action === "autoset" && (displayed || retained)) {
			autosetFrame = decodeFrame(record);
			session.abort();
			return;
		}
		// A pending paint may run during disk I/O. Publish the raw and decoded
		// frame together only after committing its event evidence.
		const decoded =
			investigation || inspection ? decodeFrame(record) : undefined;
		if (investigation && decoded) await investigation.observe(record, decoded);
		if (inspection && decoded && writer) {
			await persist(writer, record);
			inspection.committed(decoded);
		}
		deck.push(record, storage.retention);
		const monitor =
			running && !investigation && !inspection && baseline.armed();
		mask = undefined;
		if (condition || monitor) {
			matchedFrame = decoded ?? decodeFrame(record);
			if (condition && !investigation)
				hit = matches(matchedFrame, condition, 1)[0];
			if (monitor) {
				mask = baseline.monitor(matchedFrame, marked);
				if (mask?.sample !== undefined) {
					deck.mark(record, mask.sample);
					lastFailure = mask.sample;
					marked++;
				}
			}
		} else matchedFrame = decoded;
		if (mask?.done && recordingClock) recordingClock.stop("comparison");
		else if (!running || hit || mask?.done || investigation?.done)
			session.abort();
		const summary = delivery?.observe(now, elapsed, !!pending);
		if (!pending) pending = requestAnimationFrame(paintLatest);
		const source = `CH${applied.source + 1} ${describeMode(applied.mode, applied.falling)}`;
		const hardware = s.roll
			? "Roll · 25 kS/s · No trigger"
			: triggered
				? `${source}${applied.mode ? "" : " edge"}`
				: `${source} · Auto, untriggered · First 16 samples excluded`;
		report(
			investigation
				? investigation.progress
				: condition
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
		if (!running)
			stats.textContent = output
				? `${output.shape} · ${output.hz} Hz · ${output.vpp} Vpp · ${output.offset} V offset · ${output.cycles} cycles`
				: `Single record · ${elapsed.toFixed(1)} ms`;
		else if (summary) stats.textContent = summary;
		if (diskLimit > 0) {
			if (!inspection) {
				writer ??= await createRecording(s, diskLimit);
				await persist(writer, record, mask?.sample);
			}
			if (!recordingClock?.expired() && savedBytes + raw.byteLength > diskLimit)
				recordingClock?.stop(inspection ? "frames" : "bytes");
		}
	}
	try {
		if (condition && plan) investigation = captureEvents(s, condition, plan);
		const device = await chooseScope();
		controls();
		if (session.signal.aborted) {
			report("No acquisition started.", "Stopped");
			return;
		}
		node("#identity").textContent = "Checking board…";
		const progress = (text: string, waiting?: Settings) => {
			if (session.signal.aborted) return;
			if (!text.startsWith("Armed · ")) return report(text);
			const mode = recording
				? "Recording · "
				: action === "single"
					? "Single · "
					: "";
			if (!waiting)
				return report(mode + text.slice("Armed · ".length), "Armed");
			stats.textContent = "";
			const prior = offline ? undefined : (retained?.frame ?? displayed);
			report(mode + triggerWait(waiting, prior), "Armed");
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
						} else {
							await assertProbeZeroMatches(s, offset, gain);
							session.signal.throwIfAborted();
							// A timed wait can expire without any trigger. Keep that outcome in History.
							if (diskSeconds !== undefined || diskDestination)
								writer = await createRecording(
									s,
									diskLimit,
									undefined,
									diskDestination,
									inspection?.text,
								);
							if (diskLimit || investigation)
								recordingClock = recordingSession(
									session,
									diskSeconds,
									undefined,
									window,
								);
							try {
								await acquire(
									device,
									offset,
									gain,
									session.signal,
									capture,
									progress,
									s,
								);
							} finally {
								timing = recordingClock?.finish();
							}
						}
					},
		);
		if (recordingClock?.interrupted)
			throw Error(
				"Page was frozen or left during capture. Resume with a new recording.",
			);
		if (output && !frames) session.signal.throwIfAborted();
		if (device !== selected)
			throw new Error(
				output
					? "Generator disconnected. Unplug USB power before changing cables."
					: "Scope disconnected. Select it again to resume.",
			);
		if (writer) {
			await writer.finish(timing);
			if (inspection && frames) {
				flush();
				const info = writer.info();
				if (await deck.open(info)) {
					offline = true;
					inspection.recordingId = info.id;
				}
			}
			if (diskDestination) {
				report(`Finishing ${diskDestination.name}…`, "Saving");
				try {
					await writer.saveFile();
					fileStatus = ` File: ${diskDestination.name}.`;
				} catch (error) {
					failure(
						`File not saved: ${error instanceof Error ? error.message : String(error)} Browser copy saved in History.`,
					);
					return;
				}
			}
		}
		const identity = `6000 / V1.00 · Offset ${result.offset ? "present" : "missing"} · Gain ${result.gain ? "present" : "missing"} · USB median ${result.median.toFixed(2)} ms / p95 ${result.p95.toFixed(2)} ms`;
		node("#identity").textContent = identity;
		if (investigation) {
			flush();
			const info = await investigation.finish();
			if (info?.investigation) {
				if (!(await deck.open(info))) return;
				offline = true;
				showInvestigation(info.investigation);
			}
			report(
				`${investigation.progress} · ${frames} frames checked · ${info ? `${info.count} saved locally${info.complete ? "" : " · unfinished"}` : "No matches saved"}${outputDrive.active ? " · Generator running" : ""}`,
				investigation.done ? "Matched" : "Stopped",
			);
			return;
		}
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
				message += ` Saved ${(savedBytes / MiB).toFixed(2)} MiB in History.${fileStatus}`;
			if (timing)
				message += ` ${recordingStopLabel[timing.stopReason]} · ${timing.elapsedSeconds.toFixed(2)} s elapsed.`;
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
		await writer?.abortFile();
		if (writer && timing) {
			// A failed storage transaction may also prevent writing the stop reason.
			await writer.finish({ ...timing, stopReason: "failure" }).catch(() => {});
		}
		if (!frames && !recording)
			node("#identity").textContent =
				"Check the USB connection before retrying.";
		if (
			error instanceof DOMException &&
			error.name === "NotFoundError" &&
			!selected
		)
			report("No device selected.", "Ready");
		else if (
			!writer &&
			error instanceof DOMException &&
			error.name === "AbortError" &&
			session.signal.aborted
		)
			report("Cancelled · Acquisition stopped.", "Stopped");
		else if (recording) failure(recordingFailure(error, writer?.info().count));
		else failure(error);
	} finally {
		flush();
		if (delivery && frames)
			stats.textContent = delivery.finish() + writes.summary();
		if (output) finishBurst();
		controller = undefined;
		running = false;
		recording = false;
		searching = false;
		controls();
		if (mask?.done && node("#state").dataset.state !== "Error") {
			baseline.disarm();
			report(
				`${frames} frames · ${marked} marked · Last failure at sample ${lastFailure} · ${mask?.after ?? 0} after · ${writer ? "Saved locally · " : ""}Acquisition stopped${outputDrive.active ? " · Generator still running" : ""}${fileStatus}`,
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
		report(
			finite !== "Off" || outputDrive.state !== "Off"
				? "USB disconnected. Output unconfirmed. Disconnect USB power before changing cables."
				: `USB disconnected. ${recording ? "Check History for committed frames. " : ""}Reconnect and select the scope again.`,
			"Error",
		);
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
void import("./help.ts");
