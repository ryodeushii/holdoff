import { node } from "./dom.ts";

export function parseVolts(text: string) {
	const match =
		/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(µ|μ|u|m|k)?V?$/i.exec(
			text.trim().replace("−", "-"),
		);
	if (!match || match[2] === "M") return NaN;
	const prefix = match[2]?.toLowerCase();
	const exponent = prefix === "k" ? 3 : prefix === "m" ? -3 : prefix ? -6 : 0;
	return Number(match[1]) * 10 ** exponent;
}

// The handle always represents requested hardware volts, never a transformed signal.
export function levelHandle() {
	const handle = node<HTMLButtonElement>("#threshold");
	const graph = node("#trace");
	const guide = node("#threshold-guide");
	let drag:
		| {
				id: number;
				y: number;
				start: number;
				voltsPerPixel: number;
				level: number;
		  }
		| undefined;
	let scale = 0,
		zero = 0,
		top = 0,
		bottom = 0;
	let source = -1,
		level = 0,
		apply: (value: number) => void;
	function position(value: number) {
		const y = Math.min(bottom, Math.max(top, zero - value / scale));
		handle.style.top = guide.style.top = `${y}px`;
		handle.textContent = drag ? `CH${source + 1} · ${value} V` : "T";
		handle.title = `CH${source + 1} trigger: ${value} V · Drag or use arrow keys to adjust. Run rearms on release.`;
		handle.setAttribute("aria-label", handle.title);
	}
	function cancel() {
		drag = undefined;
		guide.hidden = true;
		if (!handle.hidden) position(level);
	}
	handle.onpointerdown = (e) => {
		if (!e.isPrimary || e.button !== 0 || drag) return;
		handle.setPointerCapture(e.pointerId);
		drag = {
			id: e.pointerId,
			y: e.clientY,
			start: level,
			voltsPerPixel: scale,
			level,
		};
		guide.hidden = false;
		position(level);
	};
	handle.onpointermove = (e) => {
		if (drag?.id === e.pointerId) {
			drag.level = Number(
				(drag.start + (drag.y - e.clientY) * drag.voltsPerPixel).toPrecision(5),
			);
			position(drag.level);
		}
	};
	handle.onpointerup = (e) => {
		if (drag?.id !== e.pointerId) return;
		const value = drag.level;
		cancel();
		if (value !== level) apply(value);
	};
	handle.onpointercancel = handle.onlostpointercapture = cancel;
	handle.onkeydown = (e) => {
		if (e.key === "Escape") {
			cancel();
			return;
		}
		if (e.key === "ArrowUp" || e.key === "ArrowDown") {
			e.preventDefault();
			e.stopPropagation();
			apply(
				Number(
					(
						level +
						scale * (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1)
					).toPrecision(5),
				),
			);
		}
	};
	return {
		configure(channel: number, value: number, commit: (value: number) => void) {
			cancel();
			source = channel;
			level = value;
			apply = commit;
			handle.hidden = true;
		},
		get source() {
			return source;
		},
		hide() {
			handle.hidden = true;
			if (drag) cancel();
		},
		show(y0: number, step: number, min: number, max: number, color: string) {
			if (!(step > 0) || graph.clientHeight < 60) return;
			zero = y0;
			scale = step;
			top = min + 10;
			bottom = max - 10;
			handle.hidden = false;
			handle.style.backgroundColor = color;
			position(drag?.level ?? level);
		},
	};
}
