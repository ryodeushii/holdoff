import { pinchGesture, pinchView } from "./pinch.ts";

/** Significant digits that keep `ticks` evenly spaced labels between `low` and `high` distinct. */
export function tickDigits(
	low: number,
	high: number,
	ticks: number,
	least = 4,
) {
	const step = (high - low) / ticks;
	const largest = Math.max(Math.abs(low), Math.abs(high));
	return step > 0
		? Math.max(least, Math.ceil(Math.log10(largest / step)) + 2)
		: least;
}

/**
 * Owns which part of one plot axis is shown and the input that changes it:
 * wheel and pinch zoom, a drag that pans once zoomed, and keys while the
 * canvas has focus (+ and − zoom, arrows pan, 0 shows everything). The axis
 * is counted in whole steps, such as FFT bins. The view only affects drawing.
 */
export function axisZoom(
	canvas: HTMLElement,
	plot: {
		/** False while the canvas shows something this axis does not belong to. */
		active(): boolean;
		/** The plot area in viewport pixels. */
		area(): { left: number; top: number; width: number; height: number };
		changed(): void;
		/** The step that the keys and `zoom` centre on, if the plot has one. */
		focus?(): number | undefined;
		/** True when a press here starts the plot's own drag, such as a cursor line, so it does not pan. */
		claims?(event: PointerEvent): boolean;
	},
	{ vertical = false, minimum = 8 } = {},
) {
	/** The axis shows `span` steps starting at step `first`, out of `size`. */
	const view = { first: 0, span: 0 };
	let size = 0;
	let drag: { id: number; at: number; first: number; span: number } | undefined;
	let panned = false;
	const least = () => Math.min(size, minimum);
	/** Where a viewport point sits along the axis, as a fraction of the plot from the low end. */
	function at(x: number, y: number) {
		const { left, top, width, height } = plot.area();
		return vertical ? (top + height - y) / height : (x - left) / width;
	}

	function show(first: number, span: number) {
		if (first === view.first && span === view.span) return false;
		view.first = first;
		view.span = span;
		plot.changed();
		return true;
	}
	/** Scales the span of `start` by `factor` and moves the step at plot fraction `from` to fraction `to`. */
	function reframe(
		start: { first: number; span: number },
		from: number,
		to: number,
		factor: number,
	) {
		const next = pinchView(
			start,
			{ middle: from, distance: factor },
			{ middle: to, distance: 1 },
			size,
			least(),
		);
		return show(next.first, next.span);
	}
	/** Zooms on the plot's focus and centres it when the view shows it, otherwise zooms around the middle. */
	function zoom(factor: number) {
		const focus = plot.focus?.();
		const from = focus === undefined ? 0.5 : (focus - view.first) / view.span;
		return reframe(view, from >= 0 && from <= 1 ? from : 0.5, 0.5, factor);
	}

	canvas.addEventListener(
		"wheel",
		(event) => {
			if (!plot.active() || !event.deltaY) return;
			const { left, top, width, height } = plot.area();
			const x = event.clientX - left;
			const y = event.clientY - top;
			if (x < 0 || x > width || y < 0 || y > height) return;
			const from = at(event.clientX, event.clientY);
			// An unchanged view leaves the wheel to the page, so the panel still scrolls at full span.
			if (reframe(view, from, from, event.deltaY < 0 ? 0.5 : 2))
				event.preventDefault();
		},
		{ passive: false },
	);
	const pinching = pinchGesture(canvas, {
		at,
		begin() {
			if (!plot.active() || size <= least()) return;
			drag = undefined;
			return { ...view, size, minimum: least() };
		},
		show,
	});
	canvas.addEventListener("pointerdown", (event) => {
		if (!event.isPrimary || event.button !== 0) return;
		panned = false;
		if (!plot.active() || view.span === size || plot.claims?.(event)) return;
		drag = {
			id: event.pointerId,
			at: at(event.clientX, event.clientY),
			...view,
		};
		canvas.setPointerCapture(event.pointerId);
	});
	canvas.addEventListener("pointermove", (event) => {
		if (drag?.id !== event.pointerId || pinching()) return;
		const moved = at(event.clientX, event.clientY) - drag.at;
		const { width, height } = plot.area();
		if (!panned && Math.abs(moved) * (vertical ? height : width) <= 3) return;
		panned = true;
		reframe(drag, 0, moved, 1);
	});
	function release() {
		drag = undefined;
	}
	canvas.addEventListener("pointerup", release);
	canvas.addEventListener("pointercancel", release);
	canvas.addEventListener("lostpointercapture", release);
	canvas.addEventListener("keydown", (event) => {
		if (!plot.active() || event.ctrlKey || event.metaKey || event.altKey)
			return;
		const { key } = event;
		const direction =
			key === (vertical ? "ArrowUp" : "ArrowRight")
				? 1
				: key === (vertical ? "ArrowDown" : "ArrowLeft")
					? -1
					: 0;
		if (key === "+" || key === "=") zoom(0.5);
		else if (key === "-") zoom(2);
		else if (key === "0") show(0, size);
		// At full span the arrows keep scrolling the panel.
		else if (direction && view.span < size) reframe(view, 0, -direction / 8, 1);
		else return;
		event.preventDefault();
	});

	return {
		view,
		/** The axis has a different extent: show all of it. */
		fit(steps: number) {
			size = view.span = steps;
			view.first = 0;
		},
		/** Shows a preset range the caller knows to be valid. */
		set: show,
		full: () => view.span === size,
		closest: () => view.span === least(),
		zoom,
		reset: () => show(0, size),
		/** Centres the view on `step` when it is outside. */
		reveal(step: number) {
			const from = (step - view.first) / view.span;
			if (from < 0 || from > 1) reframe(view, from, 0.5, 1);
		},
		/** True when the last press on the plot moved the view, so its click is not a tap on the plot. */
		panned: () => panned,
	};
}

/**
 * One axis drawn on several canvases, such as charts that share a frequency
 * axis: a gesture on any canvas moves the view of all of them.
 */
export function linkedAxisZoom<C extends HTMLElement>(
	canvases: readonly C[],
	plot: {
		active(): boolean;
		/** The plot area of `canvas` in viewport pixels. */
		area(canvas: C): {
			left: number;
			top: number;
			width: number;
			height: number;
		};
		changed(): void;
		focus?(): number | undefined;
		claims?(canvas: C, event: PointerEvent): boolean;
	},
	options?: { minimum?: number },
) {
	const { claims } = plot;
	let syncing = false;
	const axes = canvases.map((canvas) => {
		const axis = axisZoom(
			canvas,
			{
				active: plot.active,
				area: () => plot.area(canvas),
				focus: () => plot.focus?.(),
				claims: (event) => claims?.(canvas, event) ?? false,
				changed() {
					if (syncing) return;
					syncing = true;
					for (const other of axes) other.set(axis.view.first, axis.view.span);
					syncing = false;
					plot.changed();
				},
			},
			options,
		);
		return axis;
	});
	return {
		/** The view every canvas shows. */
		view: axes[0].view,
		fit(steps: number) {
			for (const axis of axes) axis.fit(steps);
		},
		full: axes[0].full,
		/** True when the last press on `canvas` moved the view, so its click is not a tap on the plot. */
		panned: (canvas: C) => axes[canvases.indexOf(canvas)].panned(),
	};
}
