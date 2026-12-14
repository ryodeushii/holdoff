import { acquire } from "./acquire.ts";
import { burst } from "./burst.ts";
import { describe, describeInputs, editor, suggest } from "./controls.ts";
import { filter, probe } from "./probe.ts";
import {
	csvText,
	demo,
	type Frame,
	load,
	serialize,
	type View,
} from "./record.ts";
import { decode, defaults, intervalUs, type Settings } from "./settings.ts";
import { node, show, snapshot } from "./workspace.ts";

const button = (id: string) => node<HTMLButtonElement>(`#${id}`);
const run = button("run"),
	single = button("single"),
	autoset = button("autoset"),
	undo = button("undo"),
	setup = button("setup"),
	save = button("save");
const hardware = node<HTMLDialogElement>("#hardware"),
	exportsDialog = node<HTMLDialogElement>("#exports");
const history = node<HTMLInputElement>("#history"),
	file = node<HTMLInputElement>("#file"),
	wired = node<HTMLInputElement>("#wired");
const available = window.isSecureContext && !!navigator.usb;
let selected: USBDevice | undefined;
let settings = defaults;
const previous: Settings[] = [];
let controller: AbortController | undefined;
let restart = false;
let running = false;
let records: Frame[] = [];
let displayed: Frame | undefined;
let pending = 0;
let offline = true;
const limit = 100;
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
			const tag = document.createElement("span");
			tag.dataset.ch = String(i + 1);
			tag.textContent = descriptions[index++];
			channels.append(tag);
		}
}
function controls() {
	const name = node("#name");
	name.hidden = running;
	if (!running) name.textContent = displayed?.name ?? "";
	const busy = !!controller;
	run.textContent = busy ? "Stop" : "Run";
	run.dataset.busy = String(busy);
	run.disabled = !available || !!controller?.signal.aborted;
	for (const b of [single, autoset, button("check"), button("verify")])
		b.disabled = !available || busy;
	button("open").disabled =
		button("device").disabled =
		button("demo").disabled =
			busy;
	button("forget").disabled = !selected || busy;
	button("burst").disabled = !available || !wired.checked || busy;
	setup.disabled = busy && !running;
	undo.disabled = !previous.length || setup.disabled;
	save.disabled = !displayed || busy;
	history.disabled = busy || records.length < 2;
	button("prev").disabled = history.disabled || history.valueAsNumber === 0;
	button("next").disabled =
		history.disabled || history.valueAsNumber === records.length - 1;
}
function display(index: number, reset = false, view?: View) {
	displayed = records[index];
	show(displayed, reset, view);
	history.max = String(records.length - 1);
	history.valueAsNumber = index;
	node("#position").textContent = `${index + 1} / ${records.length}`;
	if (!controller) controls();
}
function replay(frame: Frame, view?: View) {
	records = [frame];
	offline = true;
	display(0, true, view);
	node("#stats").textContent = "";
	report("Offline · No USB commands.", "Replay");
}
history.oninput = () => display(history.valueAsNumber);
button("prev").onclick = () => display(history.valueAsNumber - 1);
button("next").onclick = () => display(history.valueAsNumber + 1);
button("demo").onclick = () => replay(demo());
button("open").onclick = () => file.click();
file.onchange = async () => {
	const input = file.files?.[0];
	file.value = "";
	if (!input) return;
	try {
		if (input.size > 1024 * 1024)
			throw new Error("Choose a session or CSV up to 1 MiB.");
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
setup.onclick = () => edit(settings);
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
function frameOf(
	raw: DataView,
	s: Settings,
	triggered: boolean,
	name: string,
): Frame {
	const enabled = s.channels.filter((c) => c.enabled);
	return {
		raw,
		name,
		triggered,
		channels: s.channels.flatMap((c, i) => (c.enabled ? [i + 1] : [])),
		values: decode(raw, s, triggered),
		us: intervalUs(s),
		ranges: enabled.map((c) => c.volts * c.probe),
		setup: `${describeInputs(s).join(" · ")} · ${describe(s)}`,
	};
}
type Action = "run" | "single" | "autoset" | "check" | "burst";
async function start(action: Action) {
	if (controller || !available) return;
	controller = new AbortController();
	const session = controller;
	running = action === "run";
	controls();
	const s =
		action === "burst"
			? defaults
			: action === "autoset"
				? { ...settings, auto: true }
				: settings;
	let frames = 0,
		skips = 0,
		windowStart = 0;
	const times: number[] = [];
	const stats = node("#stats");
	stats.textContent = "";
	let preview: Settings | undefined;
	function capture(raw: DataView, elapsed: number, triggered: boolean) {
		if (session.signal.aborted) return;
		if (!frames) node("#welcome").hidden = true;
		const frame = frameOf(
			raw,
			s,
			triggered,
			action === "burst" ? "Loopback" : `Frame ${frames + 1}`,
		);
		const now = performance.now();
		if (!frames) {
			records = [];
			windowStart = now - elapsed;
		}
		if (records.length === limit) records.shift();
		records.push(frame);
		frames++;
		if (!running) session.abort();
		if (pending) skips++;
		else
			pending = requestAnimationFrame(() => {
				pending = 0;
				display(records.length - 1, offline);
				offline = false;
			});
		report(
			triggered
				? `CH${s.source + 1} ${s.falling ? "falling" : "rising"} edge`
				: "Untriggered · First 16 samples excluded",
			running ? "Live" : "Captured",
		);
		times.push(elapsed);
		if (!running)
			stats.textContent =
				action === "burst"
					? "64 cycles · CH3 loopback"
					: `Single record · ${elapsed.toFixed(1)} ms`;
		else if (frames === 1 || times.length % 10 === 0) {
			const sorted = times.toSorted((a, b) => a - b),
				n = sorted.length;
			stats.textContent = `Frames ${frames - n + 1}–${frames} · ${((1000 * n) / (now - windowStart)).toFixed(1)} fps · p50 ${((sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2).toFixed(1)} / p95 ${sorted[Math.ceil(n * 0.95) - 1].toFixed(1)} ms · ${skips} display skips`;
			if (n === 100) {
				times.length = 0;
				windowStart = now;
			}
		}
	}
	try {
		if (!selected) {
			report("Choose your 6204BD in the device list.");
			selected = await navigator.usb.requestDevice({ filters: [filter] });
		}
		if (session.signal.aborted) {
			report("No acquisition started.", "Stopped");
			return;
		}
		node("#identity").textContent = "Checking board…";
		const device = selected;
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
						if (action === "burst") {
							const samples = await burst(
								device,
								offset,
								gain,
								session.signal,
								progress,
							);
							capture(samples, 0, true);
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
		if (device !== selected)
			throw new Error("Scope disconnected. Select it again to resume.");
		const identity = `6000 / V1.00 · Offset ${result.offset ? "present" : "missing"} · Gain ${result.gain ? "present" : "missing"} · USB median ${result.median.toFixed(2)} ms / p95 ${result.p95.toFixed(2)} ms`;
		node("#identity").textContent = identity;
		if (action === "check")
			report(identity, result.offset && result.gain ? "Checked" : "Error");
		else {
			report(
				`${frames} complete · Scope released.${action === "burst" ? " Output off." : ""}`,
				"Stopped",
			);
			if (action === "autoset" && frames) {
				try {
					preview = suggest(records[0], s);
				} catch (error) {
					failure(error);
				}
			}
		}
	} catch (error) {
		restart = false;
		node("#identity").textContent = "Check the USB connection before retrying.";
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
			report("Cancelled · Scope released.", "Stopped");
		else failure(error);
	} finally {
		if (pending) {
			cancelAnimationFrame(pending);
			pending = 0;
			display(records.length - 1, offline);
			offline = false;
		}
		controller = undefined;
		running = false;
		controls();
		if (preview) edit(preview, true);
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
	wired.checked = false;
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
wired.onchange = controls;
button("burst").onclick = () => {
	if (!wired.checked) return;
	wired.checked = false;
	hardware.close();
	void start("burst");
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
window.addEventListener("pagehide", () => {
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
	node("#save-info").textContent = snapshot().region
		? "Session saves the full frame and selection. CSV exports the selected samples."
		: "Session saves samples and view settings. CSV exports all input voltages.";
	exportsDialog.showModal();
};
function download(content: Blob, extension: string) {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(content);
	a.download = `hantek-${Date.now()}.${extension}`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	exportsDialog.close();
}
button("session").onclick = () => {
	if (displayed)
		download(
			new Blob([serialize(displayed, snapshot())], {
				type: "application/json",
			}),
			"json",
		);
};
button("csv").onclick = () => {
	const r = snapshot().region;
	if (displayed)
		download(
			new Blob([csvText(displayed, r?.start, r?.end)], { type: "text/csv" }),
			"csv",
		);
};
button("png").onclick = () => {
	const trace = node<HTMLCanvasElement>("#trace"),
		canvas = document.createElement("canvas");
	canvas.width = trace.width;
	canvas.height = trace.height + 48;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.fillStyle = "#100f0e";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.drawImage(trace, 0, 48);
	ctx.fillStyle = "#eeeae2";
	ctx.font = "14px monospace";
	ctx.fillText(
		`${displayed?.name} · ${displayed?.setup ?? node("#metadata").textContent}`,
		12,
		28,
		canvas.width - 24,
	);
	canvas.toBlob((blob) => {
		if (blob) download(blob, "png");
		else failure("PNG export failed.");
	});
};
settingsBar();
controls();
