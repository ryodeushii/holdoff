import "./tools.css";
import { node } from "./dom.ts";
import { type Layout, standard } from "./layout-data.ts";
import { layouts } from "./layouts.ts";
import { menu } from "./menu.ts";

export function tools(redraw: () => void, customize: (layout: Layout) => void) {
	const dock = node("#dock");
	const palette = node<HTMLDialogElement>("#palette");
	const search = node<HTMLInputElement>("#command-search");
	const results = node("#command-results");
	const commandStatus = node("#command-status");
	const commands = node<HTMLButtonElement>("#commands");
	const record = node("#record");
	const drawer = node<HTMLButtonElement>("#drawer-open");
	const tabs = Array.from(
		dock.querySelectorAll<HTMLButtonElement>("[data-pane]"),
	);
	const panels = tabs.map((tab) => node(`#${tab.dataset.pane}`));
	// The panel shows one tool, or the readings while no tool is open.
	let tool: string | undefined;
	let hidden = false;
	let mode = "bench";
	const panelByMode = new Map<string, { tool?: string; hidden: boolean }>();
	node("nav").addEventListener("click", (event) => {
		if (
			!(event.target instanceof Element) ||
			!event.target.closest("[data-mode]")
		)
			return;
		const next = document.body.dataset.mode ?? "bench";
		if (next === mode) return;
		panelByMode.set(mode, { tool, hidden });
		mode = next;
		const saved = panelByMode.get(mode);
		tool = saved?.tool;
		hidden = saved?.hidden ?? (mode === "compare" || mode === "analysis");
		show();
		redraw();
	});
	function show() {
		const id = tool ?? (hidden ? undefined : "readings");
		dock.hidden = !id;
		dock.dataset.pane = id ?? "";
		drawer.setAttribute("aria-expanded", String(!!id));
		for (const tab of tabs)
			tab.setAttribute("aria-pressed", String(tab.dataset.pane === id));
		for (const panel of panels) {
			panel.hidden = panel.id !== id;
			panel.scrollTop = 0;
		}
	}
	function update() {
		save();
		show();
		redraw();
	}
	for (const tab of tabs)
		tab.onclick = () => {
			if (document.body.dataset.mode === "generator")
				node<HTMLButtonElement>("nav [data-mode=bench]").click();
			tool = tab.dataset.pane === "readings" ? undefined : tab.dataset.pane;
			hidden = false;
			update();
		};
	function close() {
		tool = undefined;
		hidden = true;
		update();
	}
	node("#dock-close").onclick = () => {
		close();
		drawer.focus();
	};
	drawer.onclick = () => {
		if (dock.hidden) tabs[0].click();
		else close();
	};
	const options = node<HTMLButtonElement>("#trace-options");
	menu(options, node("#plot-more"));
	const actions = [
		["Readings · Live values beside the plot", "[data-pane=readings]"],
		[
			"Measure · Statistics, trends and masks",
			"[data-pane=lab]",
			"",
			"measurements noise jitter test gates limits verdict",
		],
		[
			"Events · Find edges, pulses, faults or sequences",
			"[data-pane=events]",
			"",
			"trigger holdoff protocol",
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
		[
			"Setup · Inputs, timebase, trigger and software calibration",
			"#setup",
			"",
			"channels range coupling probe pulse video alternate advanced",
		],
		["Setups · Save or load a bench setup", "#experiment", "", "experiment"],
		[
			"Layouts · Views, channel names, colors and favorite readings",
			"#workspace",
			"",
			"workspace",
		],
		["History and recordings", "#library"],
		["Save or export · Session, plot and samples", "#save"],
		["Open capture", "#open"],
		["Device · Connection and installation", "#device"],
		[
			"Calibration · Scope zero and probe zero",
			"#calibration-open",
			"",
			"offset eeprom self-calibration",
		],
		["Side panel · Show or hide readings and tools", "#drawer-open"],
		[
			"Trigger timing · Measured edge against nominal T",
			"#edge-toggle",
			"",
			"crossing offset",
		],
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
			requiresCapture:
				record.contains(target) || target.dataset.pane === "readings",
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
	const divider = node<HTMLButtonElement>("#bench-divider");
	const key = "hantek-bench-layout";
	let width = 0;
	function resize(next: number) {
		width = next ? Math.round(Math.max(280, Math.min(640, next))) : 0;
		if (width) dock.style.setProperty("--panel-width", `${width}px`);
		else dock.style.removeProperty("--panel-width");
		divider.setAttribute(
			"aria-label",
			`Resize panel · ${width ? `${width} px` : "automatic"} · Left or right arrows, Home to reset`,
		);
	}
	function save() {
		try {
			localStorage.setItem(
				key,
				JSON.stringify({
					width,
					hidden:
						mode === "bench"
							? hidden
							: (panelByMode.get("bench")?.hidden ?? false),
				}),
			);
		} catch {
			/* Storage is optional. */
		}
	}
	try {
		const saved = JSON.parse(localStorage.getItem(key) ?? "null");
		if (Number.isFinite(saved?.width)) resize(saved.width);
		hidden = saved?.hidden === true;
	} catch {
		/* Ignore invalid or unavailable layout storage. */
	}
	show();
	divider.onpointerdown = (e) => {
		if (e.isPrimary && e.button === 0) divider.setPointerCapture(e.pointerId);
	};
	divider.onpointermove = (e) => {
		if (divider.hasPointerCapture(e.pointerId))
			resize(dock.getBoundingClientRect().right - e.clientX);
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
			pane: (tool ?? "closed") as Layout["pane"],
			power: power.open,
			width,
			hidden,
			analysis: analysis.value,
		}),
		(p) => {
			appearance = p;
			resize(p.width);
			power.open = p.power;
			customize(p);
			node<HTMLButtonElement>(`nav [data-mode="${p.mode}"]`).click();
			tool = p.pane === "closed" ? undefined : p.pane;
			hidden = p.hidden;
			update();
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
				: dock.clientWidth + (e.key === "ArrowLeft" ? 16 : -16),
		);
		save();
	};
}
