import "./help.css";
import { analysisHelp } from "./help-analysis.ts";
import { benchHelp } from "./help-bench.ts";
import { generatorHelp } from "./help-generator.ts";
import { labHelp } from "./help-lab.ts";
import { switchHelp } from "./help-switch.ts";

const tip = document.createElement("div");
tip.id = "scope-help";
tip.setAttribute("role", "tooltip");

function findHelp(target: EventTarget | null) {
	if (!(target instanceof Element) || target === tip) return;
	for (
		let el: Element | null = target;
		el && el !== document.body;
		el = el.parentElement
	) {
		if (!(el instanceof HTMLElement)) continue;
		const control = el instanceof HTMLLabelElement ? (el.control ?? el) : el;
		const text =
			switchHelp(control) ??
			generatorHelp(control) ??
			analysisHelp(control) ??
			labHelp(control) ??
			benchHelp(control);
		const titled = control.closest<HTMLElement>("[title]");
		const message = text || control.title || el.title;
		if (message)
			return { anchor: control, text: message, titled, title: titled?.title };
	}
}

type Hint = NonNullable<ReturnType<typeof findHelp>>;
let active: Hint | undefined;
let timer: number | undefined;
let modality: "keyboard" | "mouse" | "touch" = "mouse";
let touch: { x: number; y: number } | undefined;
let held = false;
const refreshLabHelp = new MutationObserver(() => {
	if (active && tip.isConnected) show();
});

function dismiss() {
	window.clearTimeout(timer);
	if (!active) return;
	const { anchor, titled, title } = active;
	if (titled && title && !titled.hasAttribute("title")) titled.title = title;
	const ids = anchor.getAttribute("aria-describedby")?.split(/\s+/);
	if (ids?.includes(tip.id)) {
		const rest = ids.filter((id) => id !== tip.id).join(" ");
		if (rest) anchor.setAttribute("aria-describedby", rest);
		else anchor.removeAttribute("aria-describedby");
	}
	refreshLabHelp.disconnect();
	tip.remove();
	active = undefined;
}
function show() {
	if (!active) return;
	const { anchor } = active;
	if (!anchor.isConnected || !anchor.getClientRects().length) return dismiss();
	const text = anchor.hasAttribute("data-lab-unavailable")
		? labHelp(anchor)
		: active.text;
	if (!text) return dismiss();
	if (tip.isConnected && tip.textContent === text) return;
	const rect = anchor.getBoundingClientRect();
	const viewport = document.documentElement;
	const width = viewport.clientWidth,
		height = viewport.clientHeight;
	if (
		rect.bottom <= 0 ||
		rect.top >= height ||
		rect.right <= 0 ||
		rect.left >= width
	)
		return dismiss();
	tip.textContent = text;
	// A modal makes the rest of the document inert, including body-level overlays.
	if (!tip.isConnected) {
		(anchor.closest("dialog[open]") ?? document.body).append(tip);
		if (anchor.hasAttribute("data-lab-unavailable"))
			refreshLabHelp.observe(anchor, {
				attributeFilter: ["data-lab-unavailable"],
			});
		const ids = anchor.getAttribute("aria-describedby");
		anchor.setAttribute("aria-describedby", ids ? `${ids} ${tip.id}` : tip.id);
	}
	const gap = 8;
	const left = Math.min(
		width - tip.offsetWidth - gap,
		rect.left + (rect.width - tip.offsetWidth) / 2,
	);
	const below = height - rect.bottom;
	const top =
		below >= tip.offsetHeight + gap * 2 || below >= rect.top
			? rect.bottom + gap
			: rect.top - tip.offsetHeight - gap;
	tip.style.left = `${Math.max(gap, left)}px`;
	tip.style.top = `${Math.max(gap, Math.min(top, height - tip.offsetHeight - gap))}px`;
	if (modality === "touch") held = true;
}
function schedule(target: EventTarget | null, delay: number) {
	dismiss();
	active = findHelp(target);
	if (!active) return;
	// Preserve existing, sometimes live, title hints without a second native popup.
	active.titled?.removeAttribute("title");
	timer = window.setTimeout(show, delay);
}

document.addEventListener("pointerover", (e) => {
	if (e.pointerType === "touch" || e.buttons) return;
	if (e.target === tip) {
		window.clearTimeout(timer);
		return;
	}
	if (e.target instanceof Node && active?.anchor.contains(e.target)) {
		if (tip.isConnected) window.clearTimeout(timer);
		return;
	}
	modality = "mouse";
	if (tip.isConnected) {
		// Allow crossing the gap between a control and its tooltip.
		window.clearTimeout(timer);
		timer = window.setTimeout(() => schedule(e.target, 420), 130);
	} else schedule(e.target, 550);
});
document.addEventListener("pointerout", (e) => {
	if (!active || e.pointerType === "touch") return;
	if (
		e.relatedTarget === tip ||
		(e.relatedTarget instanceof Node && active.anchor.contains(e.relatedTarget))
	)
		return;
	if (!tip.isConnected || !e.relatedTarget) dismiss();
	else {
		window.clearTimeout(timer);
		timer = window.setTimeout(dismiss, 130);
	}
});
document.addEventListener(
	"pointerdown",
	(e) => {
		dismiss();
		held = false;
		modality = e.pointerType === "touch" ? "touch" : "mouse";
		if (modality !== "touch" || !e.isPrimary) {
			touch = undefined;
			return;
		}
		touch = { x: e.clientX, y: e.clientY };
		schedule(e.target, 550);
	},
	true,
);
document.addEventListener(
	"pointermove",
	(e) => {
		if (touch && Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 10) {
			touch = undefined;
			dismiss();
		}
	},
	{ passive: true },
);
document.addEventListener("pointercancel", () => {
	touch = undefined;
	dismiss();
});
document.addEventListener("contextmenu", (e) => {
	if (touch && active) e.preventDefault();
});
// Suppress the compatibility click only after a real hold, never during a tap or scroll.
document.addEventListener(
	"touchend",
	(e) => {
		touch = undefined;
		if (held) {
			e.preventDefault();
			return;
		}
		dismiss();
	},
	{ capture: true, passive: false },
);
document.addEventListener(
	"click",
	(e) => {
		if (held && e.detail) {
			e.preventDefault();
			e.stopImmediatePropagation();
			held = false;
		} else dismiss();
	},
	true,
);
document.addEventListener(
	"keydown",
	(e) => {
		modality = "keyboard";
		held = false;
		if (e.key === "Escape" && tip.isConnected) {
			e.preventDefault();
			e.stopPropagation();
		}
		dismiss();
	},
	true,
);
document.addEventListener("focusin", (e) => {
	if (modality === "keyboard") schedule(e.target, 300);
});
document.addEventListener("focusout", () => {
	if (modality === "keyboard") dismiss();
});
document.addEventListener("close", dismiss, true);
document.addEventListener(
	"scroll",
	(e) => {
		// Moving focus can scroll a field into view before its help delay expires.
		if (e.target !== tip && (tip.isConnected || modality === "touch"))
			dismiss();
	},
	true,
);
window.addEventListener("blur", dismiss);
window.addEventListener("resize", dismiss);
