import "./tools.css";
import { node } from "./dom.ts";
import { type Layout, standard } from "./layout-data.ts";
import { layouts } from "./layouts.ts";

export function tools(redraw: () => void, customize: (layout: Layout) => void) {
	const dock = node("#dock");
	const palette = node<HTMLDialogElement>("#palette");
	const search = node<HTMLInputElement>("#command-search");
	const results = node("#command-results");
	const commandStatus = node("#command-status");
	const commands = node<HTMLButtonElement>("#commands");
	const record = node("#record");
	const tabs = Array.from(
		document.querySelectorAll<HTMLButtonElement>("[data-pane]"),
	);
	const panels = Array.from(dock.children).slice(1) as HTMLElement[];
	function activate(id?: string) {
		if (id && document.body.dataset.mode === "generator")
			document
				.querySelector<HTMLButtonElement>("nav [data-mode=bench]")
				?.click();
		dock.hidden = !id;
		for (const tab of tabs)
			tab.setAttribute("aria-pressed", String(tab.dataset.pane === id));
		for (const panel of panels) panel.hidden = panel.id !== id;
		dock.scrollTop = 0;
		redraw();
	}
	for (const tab of tabs)
		tab.onclick = () =>
			activate(
				tab.id && tab.getAttribute("aria-pressed") === "true"
					? undefined
					: tab.dataset.pane,
			);
	node("#dock-close").onclick = () => {
		const events = node<HTMLButtonElement>("#event-toggle");
		const returnTo =
			events.getAttribute("aria-pressed") === "true" ? events : commands;
		activate();
		returnTo.focus();
	};
	const options = node<HTMLButtonElement>("#trace-options");
	options.onclick = () => {
		const open = record.classList.toggle("show-options");
		options.setAttribute("aria-expanded", String(open));
		const label = open ? "Less" : "More";
		options.textContent = label;
		options.setAttribute("aria-label", `${label} waveform controls`);
	};
	const actions = [
		[
			"Events · Find edges, pulses, faults or sequences",
			"[data-pane=events]",
			"",
			"trigger holdoff protocol",
		],
		[
			"Measurements · Statistics, trends and masks",
			"[data-pane=lab]",
			"",
			"noise jitter test gates limits verdict",
		],
		[
			"SwitchLab · Review taps and simulate debounce",
			"#switch-lab",
			"",
			"switch bounce settling",
		],
		[
			"Switching · Propagation delay, thresholds and logic limits",
			"[data-pane=lab]",
			".switching-lab",
		],
		["Display · Scale, filters and persistence", "[data-pane=processing]"],
		["Math · Edit expression", "[data-pane=expressions]"],
		["Notes · Annotate cursor or selection", "[data-pane=notes]"],
		["Bench", "[data-mode=bench]"],
		["Timeline · Record overview", "[data-mode=timeline]"],
		["Compare · XY plot and recorded reference", "[data-mode=compare]"],
		["Open as reference · Compare recording and stop on failure", "#load-base"],
		["Compare a local recording · From history", "#recorded-base"],
		[
			"Analyze · FFT and bus decoding",
			"[data-mode=analysis]",
			"",
			"spectrum noise harmonics can uart i2c spi protocol",
		],
		["Generator · Waveforms and sweeps", "[data-mode=generator]"],
		["Inputs & trigger", "#setup"],
		["Experiment · Save or load setup", "#experiment"],
		[
			"Workspace · Layouts, channel names, colors and favorite readings",
			"#workspace",
		],
		["History and recording", "#library"],
		["Save · Session, plot and samples", "#save"],
		["Open capture", "#open"],
		["Device · Connection and installation", "#device"],
		[
			"Set cursor or range · Enter exact times",
			"#edit-time",
			"",
			"vertical time cursors delta t",
		],
		[
			"Voltage cursors · Choose input for ΔV",
			"#voltage",
			"",
			"horizontal delta v",
		],
		["Cursor snapping · Choose an edge or peak", "#snap"],
		["Move traces vertically · Link positions", "#position-y"],
		["Track waveform · Crosshair", "#crosshair"],
		["Zoom to selection", "#zoom-region"],
		["Fit full record", "#fit"],
		["Toggle readings", "#panes"],
		["Hold or clear reference", "#reference"],
		["Undo input settings", "#undo"],
		["Reset channel positions", "#reset"],
		["Measure a recorded pulse · Probe, period and clipping lesson", "#learn"],
		["Find a missing pulse · Offline timing lesson", "#learn-missing"],
		["Decode a synthetic SPI burst · Offline bus lesson", "#learn-spi"],
		["Synthetic demo · Open a generated capture", "#demo"],
	].map(([label, selector, detail, keywords = ""]) => {
		const target = document.querySelector<
			HTMLButtonElement | HTMLSelectElement
		>(
			`${selector.startsWith("[data-mode") ? "nav " : selector.startsWith("[data-pane") ? "#dock " : ""}${selector}`,
		);
		if (!target) throw new Error(selector);
		return {
			label,
			title: label.split(" · ")[0].toLowerCase(),
			text: `${label} ${keywords}`.toLowerCase(),
			target,
			detail,
			requiresCapture: record.contains(target),
		};
	});
	function filter() {
		results.replaceChildren();
		const query = search.value.toLowerCase().trim();
		const terms = query.split(/\s+/);
		const matches = actions.filter(({ text }) =>
			terms.every((term) => text.includes(term)),
		);
		if (query) {
			const score = (title: string) => (title.includes(query) ? 1 : 0);
			matches.sort((a, b) => score(b.title) - score(a.title));
		}
		let available = false;
		for (const { label, target, detail, requiresCapture } of matches) {
			const item = document.createElement("button");
			item.textContent = label;
			item.disabled = target.disabled || (requiresCapture && !!record.hidden);
			available ||= !item.disabled;
			item.onclick = () => {
				palette.close();
				if (
					(requiresCapture || target.id === "demo") &&
					document.body.dataset.mode === "generator"
				)
					node<HTMLButtonElement>("nav [data-mode=bench]").click();
				if (target instanceof HTMLSelectElement) {
					if (!target.getClientRects().length) options.click();
					target.focus();
					return;
				}
				target.click();
				if (target.dataset.mode) {
					const overview = node("#overview");
					(target.dataset.mode === "timeline" &&
					overview.getClientRects().length
						? overview
						: target
					).focus();
				} else if (detail) {
					const panel = node<HTMLDetailsElement>(detail);
					panel.open = true;
					panel.querySelector("summary")?.focus();
					panel.scrollIntoView({ block: "center" });
				} else if (target.dataset.pane) {
					target.focus();
				}
			};
			results.append(item);
		}
		commandStatus.textContent = !results.childElementCount
			? "No matching command."
			: available
				? ""
				: "Matching commands are not available right now.";
	}
	const open = () => {
		search.value = "";
		filter();
		palette.showModal();
		results.scrollTop = 0;
	};
	dock.addEventListener("keydown", (event) => {
		if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
			return;
		if (
			event.target instanceof Element &&
			event.target.closest("input,textarea,select,[contenteditable]")
		)
			return;
		event.preventDefault();
		event.stopPropagation();
		node<HTMLButtonElement>("#dock-close").click();
	});
	commands.addEventListener("click", open);
	search.oninput = filter;
	palette.onkeydown = (e) => {
		if (e.key === "Enter" && e.target === search) {
			e.preventDefault();
			results.querySelector<HTMLButtonElement>("button:enabled")?.click();
			return;
		}
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		e.preventDefault();
		const items = Array.from(
			results.querySelectorAll<HTMLButtonElement>("button:enabled"),
		);
		const active = document.activeElement;
		const index =
			active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
		const down = e.key === "ArrowDown";
		const next =
			index === -1 ? (down ? 0 : items.length - 1) : index + (down ? 1 : -1);
		(items[next] ?? search).focus();
	};
	window.addEventListener("keydown", (e) => {
		if (
			!(e.ctrlKey || e.metaKey) ||
			e.key.toLowerCase() !== "k" ||
			document.querySelector("dialog[open]") ||
			(e.target instanceof Element &&
				e.target.closest("input,textarea,select,[contenteditable]"))
		)
			return;
		e.preventDefault();
		open();
	});
	const readings = node<HTMLButtonElement>("#panes");
	const divider = node<HTMLButtonElement>("#bench-divider");
	const work = node(".work");
	const key = "hantek-bench-layout";
	let width = 0;
	function resize(next: number) {
		width = next ? Math.round(Math.max(280, Math.min(640, next))) : 0;
		if (width) work.style.setProperty("--readings-width", `${width}px`);
		else work.style.removeProperty("--readings-width");
		divider.setAttribute(
			"aria-label",
			`Resize readings · ${width ? `${width} px` : "automatic"} · Left or right arrows, Home to reset`,
		);
	}
	function save() {
		try {
			localStorage.setItem(
				key,
				JSON.stringify({
					width,
					hidden: document.body.classList.contains("no-readings"),
				}),
			);
		} catch {
			/* Storage is optional. */
		}
	}
	function visibility(hidden: boolean) {
		document.body.classList.toggle("no-readings", hidden);
		readings.setAttribute("aria-pressed", String(!hidden));
	}
	try {
		const saved = JSON.parse(localStorage.getItem(key) ?? "null");
		if (Number.isFinite(saved?.width)) resize(saved.width);
		visibility(saved?.hidden === true);
	} catch {
		/* Ignore invalid or unavailable layout storage. */
	}
	readings.onclick = () => {
		visibility(!document.body.classList.contains("no-readings"));
		save();
	};
	divider.onpointerdown = (e) => {
		if (e.isPrimary && e.button === 0) divider.setPointerCapture(e.pointerId);
	};
	divider.onpointermove = (e) => {
		if (divider.hasPointerCapture(e.pointerId))
			resize(work.getBoundingClientRect().right - e.clientX);
	};
	divider.onlostpointercapture = save;
	let appearance = standard;
	const analysis = node<HTMLSelectElement>(".signal-mode select");
	const power = node<HTMLDetailsElement>("#power details");
	layouts(
		() => ({
			...appearance,
			mode:
				document.body.dataset.mode === "generator"
					? "bench"
					: (document.body.dataset.mode as Layout["mode"]),
			pane: (dock.hidden
				? "closed"
				: (dock.querySelector<HTMLElement>("[data-pane][aria-pressed=true]")
						?.dataset.pane ?? "closed")) as Layout["pane"],
			power: power.open,
			width,
			height: dock.style.height
				? Math.min(
						2000,
						Math.max(84, Math.round(Number.parseFloat(dock.style.height))),
					)
				: 0,
			hidden: document.body.classList.contains("no-readings"),
			analysis: analysis.value,
		}),
		(p) => {
			appearance = p;
			resize(p.width);
			visibility(p.hidden);
			save();
			dock.style.height = p.height ? `${p.height}px` : "";
			power.open = p.power;
			customize(p);
			node<HTMLButtonElement>(`nav [data-mode="${p.mode}"]`).click();
			activate(p.pane === "closed" ? undefined : p.pane);
			if (p.mode === "analysis" && analysis.value !== p.analysis) {
				analysis.value = p.analysis;
				analysis.dispatchEvent(new Event("input", { bubbles: true }));
			}
		},
	);
	divider.ondblclick = () => {
		resize(0);
		save();
	};
	divider.onkeydown = (e) => {
		if (!["Home", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
		e.preventDefault();
		e.stopPropagation();
		resize(
			e.key === "Home"
				? 0
				: node(".work aside").clientWidth + (e.key === "ArrowLeft" ? 16 : -16),
		);
		save();
	};
}
