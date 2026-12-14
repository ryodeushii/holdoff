import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { acquire } from "./acquire.ts";
import { plot } from "./plot.ts";
import { filter, probe } from "./probe.ts";
import profile from "./profile.json" with { type: "json" };

function element<T extends HTMLElement = HTMLElement>(selector: string) {
	const node = document.querySelector<T>(selector);
	if (!node) throw new Error(`Missing ${selector}`);
	return node;
}
const run = element<HTMLButtonElement>("#run");
const check = element<HTMLButtonElement>("#check");
const stop = element<HTMLButtonElement>("#stop");
const status = element("#status");
const stats = element("#stats");
const diagnostics = element<HTMLDetailsElement>("details");
const traces = [
	element<HTMLCanvasElement>("#ch3"),
	element<HTMLCanvasElement>("#ch4"),
];
let latest: DataView | undefined;
function draw() {
	for (const ch of [0, 1] as const)
		element(`#v${ch + 3}`).textContent = plot(traces[ch], ch, latest) ?? "—";
}
new ResizeObserver(draw).observe(element(".plot"));
function report(message: string, state = "") {
	status.textContent = message;
	status.dataset.state = state;
}
if (!window.isSecureContext || !navigator.usb)
	report(
		"WebUSB unavailable. Open on localhost or HTTPS in Chromium.",
		"error",
	);
else {
	run.disabled = check.disabled = false;
	report("Ready · Close other scope applications first.");
}
async function connect(live: boolean) {
	run.disabled = check.disabled = true;
	for (const row of document.querySelectorAll("dd")) row.textContent = "—";
	diagnostics.open = !live;
	report("Waiting for device selection…");
	const controller = new AbortController();
	stop.onclick = () => {
		controller.abort();
		stop.disabled = true;
		report("Stopping…");
	};
	let selected = false,
		frames = 0,
		skipped = 0,
		paint = 0;
	const durations: number[] = [];
	let windowStart = 0;
	function display(samples: DataView, elapsed: number) {
		const now = performance.now();
		if (!frames) {
			windowStart = now - elapsed;
			report("Live · CH4 triggered", "done");
		}
		frames++;
		latest = samples;
		if (paint) skipped++;
		else
			paint = requestAnimationFrame(() => {
				paint = 0;
				draw();
			});
		durations.push(elapsed);
		if (
			durations.length === profile.count ||
			(frames < profile.count && (frames === 1 || frames % 10 === 0))
		) {
			const n = durations.length;
			const sorted = durations.toSorted((a, b) => a - b);
			const median = (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2;
			stats.textContent = `Frames ${frames - n + 1}–${frames} · ${((1000 * n) / (now - windowStart)).toFixed(1)} fps · median ${median.toFixed(1)} ms / p95 ${sorted[Math.ceil(n * 0.95) - 1].toFixed(1)} ms · ${skipped} display skips so far · missed edges unknown`;
			if (n === profile.count) {
				durations.length = 0;
				windowStart = now;
			}
		}
	}
	try {
		const device = await navigator.usb.requestDevice({ filters: [filter] });
		selected = true;
		if (live) {
			stop.disabled = false;
			latest = undefined;
			draw();
			stats.textContent = "Waiting for the first triggered record…";
		}
		const result = await probe(
			device,
			report,
			live
				? (offset, gain) =>
						acquire(device, offset, gain, controller.signal, display, report)
				: undefined,
		);
		element("#board").textContent = "6000 / V1.00";
		for (const key of ["offset", "gain"] as const)
			element(`#${key}`).textContent = result[key] ? "Present" : "Missing";
		for (const key of ["median", "p95"] as const)
			element(`#${key}`).textContent = `${result[key].toFixed(3)} ms`;
		if (live) {
			if (!frames) stats.textContent = "No triggered frame received.";
			report(
				`Stopped · ${frames} complete · ${skipped} display skips · Scope released.`,
			);
		} else if (result.offset && result.gain)
			report("Check complete · Scope released.", "done");
		else report("Scope released. A calibration marker is missing.", "error");
	} catch (error) {
		if (
			!selected &&
			error instanceof DOMException &&
			error.name === "NotFoundError"
		)
			report("No device selected.");
		else {
			report(error instanceof Error ? error.message : String(error), "error");
			if (live && selected)
				stats.textContent = `${frames} complete · Trial interrupted · ${skipped} display skips · missed edges unknown`;
		}
	} finally {
		if (paint) {
			cancelAnimationFrame(paint);
			draw();
		}
		run.disabled = check.disabled = false;
		stop.disabled = true;
	}
}
run.onclick = () => connect(true);
check.onclick = () => connect(false);
