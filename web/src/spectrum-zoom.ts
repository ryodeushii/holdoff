import { pinchGesture, pinchView } from "./pinch.ts";

const MIN_BINS = 8;

/**
 * Owns which FFT bins the spectrum plot shows and the gestures that change
 * it: wheel and pinch zoom, and a drag that pans once the plot is zoomed.
 * The view only affects drawing; readings always use every bin.
 */
export function spectrumZoom(
	canvas: HTMLElement,
	plot: {
		/** False while the canvas shows something other than a spectrum. */
		active(): boolean;
		/** Left edge and width of the plot area in viewport pixels. */
		area(): { left: number; width: number };
		changed(): void;
	},
) {
	/** The plot shows `span` bin intervals starting at bin `first`, out of `size`. */
	const view = { first: 0, span: 0 };
	let size = 0;
	let drag: { id: number; x: number; first: number; span: number } | undefined;
	let panned = false;
	const minimum = () => Math.min(size, MIN_BINS);

	function show(first: number, span: number) {
		if (first === view.first && span === view.span) return false;
		view.first = first;
		view.span = span;
		plot.changed();
		return true;
	}
	/** Scales the span of `start` by `factor` and moves the bin at plot fraction `from` to fraction `to`. */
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
			minimum(),
		);
		return show(next.first, next.span);
	}

	canvas.addEventListener(
		"wheel",
		(event) => {
			if (!plot.active() || !event.deltaY) return;
			const { left, width } = plot.area();
			const at = (event.clientX - left) / width;
			// An unchanged view leaves the wheel to the page, so the panel still scrolls at full span.
			if (
				at >= 0 &&
				at <= 1 &&
				reframe(view, at, at, event.deltaY < 0 ? 0.5 : 2)
			)
				event.preventDefault();
		},
		{ passive: false },
	);
	const pinching = pinchGesture(canvas, {
		area: plot.area,
		begin() {
			if (!plot.active() || size <= minimum()) return;
			drag = undefined;
			return { ...view, size, minimum: minimum() };
		},
		show,
	});
	canvas.addEventListener("pointerdown", (event) => {
		if (!event.isPrimary || event.button !== 0) return;
		panned = false;
		if (!plot.active() || view.span === size) return;
		drag = { id: event.pointerId, x: event.clientX, ...view };
		canvas.setPointerCapture(event.pointerId);
	});
	canvas.addEventListener("pointermove", (event) => {
		if (drag?.id !== event.pointerId || pinching()) return;
		const moved = event.clientX - drag.x;
		if (!panned && Math.abs(moved) <= 3) return;
		panned = true;
		reframe(drag, 0, moved / plot.area().width, 1);
	});
	function release() {
		drag = undefined;
	}
	canvas.addEventListener("pointerup", release);
	canvas.addEventListener("pointercancel", release);
	canvas.addEventListener("lostpointercapture", release);

	return {
		view,
		/** A spectrum with a different bin grid arrived: show all of it. */
		fit(bins: number) {
			size = view.span = bins;
			view.first = 0;
		},
		full: () => view.span === size,
		closest: () => view.span === minimum(),
		/** Zooms on `bin` and centres it when the view shows it, otherwise zooms around the middle. */
		zoom(factor: number, bin?: number) {
			const at = bin === undefined ? 0.5 : (bin - view.first) / view.span;
			reframe(view, at >= 0 && at <= 1 ? at : 0.5, 0.5, factor);
		},
		reset: () => show(0, size),
		/** Centres the view on `bin` when it is outside. */
		reveal(bin: number) {
			const at = (bin - view.first) / view.span;
			if (at < 0 || at > 1) reframe(view, at, 0.5, 1);
		},
		/** True when the last press on the plot moved the view, so its click is not a marker placement. */
		panned: () => panned,
	};
}
