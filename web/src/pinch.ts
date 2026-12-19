/** Two fingers on the plot: `middle` is their midpoint as a fraction of the plot width, `distance` their separation in pixels. */
type Fingers = { middle: number; distance: number };
/** A plot's time range in samples, with the limits a zoom has to respect. */
export type Range = {
	first: number;
	span: number;
	size: number;
	minimum: number;
};

/**
 * Time range after a two-finger gesture. The sample that was under the
 * midpoint stays under it, so spreading zooms and moving both fingers pans.
 */
export function pinchView(
	start: { first: number; span: number },
	from: Fingers,
	to: Fingers,
	size: number,
	minimum: number,
) {
	const span = Math.min(
		size,
		Math.max(minimum, Math.round((start.span * from.distance) / to.distance)),
	);
	const anchor = start.first + from.middle * start.span;
	return {
		span,
		first: Math.max(
			0,
			Math.min(size - span, Math.round(anchor - to.middle * span)),
		),
	};
}

/**
 * Lets two fingers zoom and pan the time axis of the plot drawn in `target`.
 * Register it before the plot's own pointer handlers and have those return
 * while the result reports a pinch, so one finger of the pair cannot also
 * select or drag.
 */
export function pinchGesture(
	target: HTMLElement,
	plot: {
		/** Left edge and width of the plot area in viewport pixels. */
		area(): { left: number; width: number };
		/** The second finger landed: undo a one-finger gesture and return the range, or nothing when the plot cannot zoom. */
		begin(): Range | undefined;
		show(first: number, span: number): void;
	},
) {
	const touches = new Map<number, { x: number; y: number }>();
	let start: (Range & { from: Fingers }) | undefined;
	function fingers(): Fingers {
		const [a, b] = touches.values();
		const { left, width } = plot.area();
		return {
			middle: ((a.x + b.x) / 2 - left) / width,
			distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
		};
	}
	target.addEventListener("pointerdown", (e) => {
		if (e.pointerType !== "touch" || touches.size === 2) return;
		touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (touches.size < 2) return;
		const range = plot.begin();
		if (!range) return;
		target.setPointerCapture(e.pointerId);
		start = { ...range, from: fingers() };
	});
	target.addEventListener("pointermove", (e) => {
		const touch = touches.get(e.pointerId);
		if (!touch) return;
		touch.x = e.clientX;
		touch.y = e.clientY;
		if (!start) return;
		const view = pinchView(
			start,
			start.from,
			fingers(),
			start.size,
			start.minimum,
		);
		plot.show(view.first, view.span);
	});
	function release(e: PointerEvent) {
		if (touches.delete(e.pointerId)) start = undefined;
	}
	target.addEventListener("pointerup", release);
	target.addEventListener("pointercancel", release);
	target.addEventListener("lostpointercapture", release);
	return () => start !== undefined;
}
