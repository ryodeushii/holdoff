import {
	durationMs,
	type Generator,
	preset,
	shapes,
	voltage,
} from "./burst.ts";
import { node } from "./workspace.ts";

export function generator(
	available: boolean,
	launch: (settings: Generator) => void,
) {
	const dialog = node<HTMLDialogElement>("#generator-panel");
	const form = node<HTMLFormElement>("#generator-form");
	const shape = node<HTMLSelectElement>("#shape");
	const input = (id: string) => node<HTMLInputElement>(`#${id}`);
	const hz = input("frequency"),
		vpp = input("amplitude"),
		offset = input("offset"),
		cycles = input("cycles"),
		loopback = node<HTMLSelectElement>("#loopback"),
		wired = input("wired");
	const preview = node("#wave-preview"),
		summary = node("#wave-summary"),
		send = node<HTMLButtonElement>("#burst");
	node("#generator-offline").hidden = available;
	for (const name of shapes) shape.add(new Option(name));
	function read(): Generator {
		return {
			loopback: loopback.value ? Number(loopback.value) : null,
			shape: shapes[shape.selectedIndex],
			hz: hz.valueAsNumber,
			vpp: vpp.valueAsNumber,
			offset: offset.valueAsNumber,
			cycles: cycles.valueAsNumber,
		};
	}
	function update() {
		const g = read();
		node("#loopback-wiring").hidden = !g.loopback;
		node("#external-info").hidden = g.loopback !== null;
		if (g.loopback)
			node("#wire-label").textContent =
				`I connected generator OUT directly to CH${g.loopback} by BNC with no other circuit on that input.`;
		send.textContent = g.loopback ? "Send and capture" : "Send one burst";
		send.disabled = true;
		try {
			const duration = durationMs(g);
			let path = "";
			for (let i = 0; i <= 512; i++) {
				const phase = (i % 256) / 256;
				path += `${i ? "L" : "M"}${i} ${(60 - 100 * voltage(g, phase)).toFixed(2)}`;
			}
			preview.setAttribute("d", path);
			summary.textContent = `${(g.offset - g.vpp / 2).toFixed(3)} to ${(g.offset + g.vpp / 2).toFixed(3)} V · ${Number(duration.toFixed(2))} ms burst`;
			summary.removeAttribute("data-error");
			send.disabled = !available || (g.loopback !== null && !wired.checked);
		} catch (error) {
			preview.removeAttribute("d");
			summary.dataset.error = "true";
			summary.textContent =
				error instanceof Error ? error.message : String(error);
		}
	}
	function reset() {
		shape.value = preset.shape;
		hz.valueAsNumber = preset.hz;
		vpp.valueAsNumber = preset.vpp;
		offset.valueAsNumber = preset.offset;
		cycles.valueAsNumber = preset.cycles;
		wired.checked = false;
		update();
	}
	reset();
	node("#generator-reset").onclick = reset;
	form.oninput = (event) => {
		if (event.target !== wired) wired.checked = false;
		update();
	};
	send.onclick = () => {
		if (!dialog.open || !available) return;
		update();
		if (send.disabled) return;
		const request = read();
		wired.checked = false;
		send.disabled = true;
		dialog.close();
		launch(request);
	};
	form.onsubmit = (e) => e.preventDefault();
	return () => {
		wired.checked = false;
		update();
		dialog.showModal();
	};
}
