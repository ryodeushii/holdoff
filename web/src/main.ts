import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import { filter, probe } from "./probe";

function element<T extends HTMLElement = HTMLElement>(selector: string) {
	const node = document.querySelector<T>(selector);
	if (!node) throw new Error(`Missing ${selector}`);
	return node;
}
const button = element<HTMLButtonElement>("button");
const status = element("#status");
function report(message: string, state = "") {
	status.textContent = message;
	status.dataset.state = state;
}
if (!window.isSecureContext || !navigator.usb) {
	report(
		"WebUSB unavailable. Open this page on localhost or HTTPS in Chromium.",
		"error",
	);
} else {
	button.disabled = false;
	report("Ready · Close other scope applications first.");
}
button.onclick = async () => {
	button.disabled = true;
	for (const row of document.querySelectorAll("dd")) row.textContent = "—";
	report("Waiting for device selection…");
	let selected = false;
	try {
		const device = await navigator.usb.requestDevice({ filters: [filter] });
		selected = true;
		const result = await probe(device, report);
		element("#board").textContent = "6000 / V1.00";
		for (const key of ["offset", "gain"] as const)
			element(`#${key}`).textContent = result[key] ? "Present" : "Missing";
		for (const key of ["median", "p95"] as const)
			element(`#${key}`).textContent = `${result[key].toFixed(3)} ms`;
		if (result.offset && result.gain)
			report("Check complete · Scope released.", "done");
		else report("Scope released. A calibration marker is missing.", "error");
	} catch (error) {
		if (
			!selected &&
			error instanceof DOMException &&
			error.name === "NotFoundError"
		)
			report("No device selected.");
		else
			report(
				`${error instanceof Error ? error.message : String(error)} Check USB permissions, close other scope applications and try again.`,
				"error",
			);
	} finally {
		button.disabled = false;
	}
};
