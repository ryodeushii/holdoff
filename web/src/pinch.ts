/** Two fingers on the plot: `middle` is their midpoint as a fraction of the plot width, `distance` their separation in pixels. */
export type Fingers = { middle: number; distance: number };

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
