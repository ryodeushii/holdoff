export const views = {
	bench: "Bench",
	timeline: "Timeline",
	compare: "Compare",
	analysis: "Analyze",
};
export const panes = {
	closed: "Closed",
	events: "Events",
	lab: "Measure",
	processing: "Display",
	expressions: "Math",
	notes: "Notes",
};
export const groupNames = ["Cursors", "Levels"];
export const groups = [
	[
		["cursor", "At cursor"],
		["a", "A"],
		["b", "B"],
		["delta", "B − A"],
		["slope", "Slope"],
		["frequency", "Frequency"],
		["duty", "Duty"],
	],
	[
		["peak", "Pk–pk"],
		["rms", "RMS"],
		["mean", "Mean"],
		["min", "Min"],
		["max", "Max"],
		["deviation", "Std dev"],
	],
] as const;
export const metrics = groups.flat();
export const defaults = ["#85b9ff", "#f28eae", "#66e1cc", "#f6bc68"];
export type Layout = {
	mode: keyof typeof views;
	pane: keyof typeof panes;
	/** Side panel width in px, or 0 for automatic. */
	width: number;
	/** Readings stay hidden while no tool is open. */
	hidden: boolean;
	power: boolean;
	analysis: string;
	names: string[];
	colors: string[];
	favorites: string[];
};
export type NamedLayout = { name: string; layout: Layout };
export const standard: Layout = {
	mode: "bench",
	pane: "closed",
	width: 0,
	hidden: false,
	power: false,
	analysis: "fft",
	names: ["", "", "", ""],
	colors: defaults,
	favorites: metrics.map(([key]) => key),
};
export const presets: NamedLayout[] = [
	{
		name: "Analog",
		layout: {
			...standard,
			pane: "lab",
			favorites: ["cursor", "frequency", "peak", "rms", "mean", "min", "max"],
		},
	},
	{
		name: "Digital",
		layout: {
			...standard,
			mode: "analysis",
			analysis: "pwm",
			favorites: [
				"cursor",
				"a",
				"b",
				"delta",
				"frequency",
				"duty",
				"min",
				"max",
			],
		},
	},
	{
		name: "Power",
		layout: {
			...standard,
			pane: "expressions",
			power: true,
			width: 480,
			favorites: ["cursor", "delta", "rms", "mean", "min", "max"],
		},
	},
	{ name: "Default", layout: standard },
];
export function readable(color: string) {
	if (!/^#[\da-f]{6}$/i.test(color)) return false;
	const linear = [1, 3, 5].map((i) => {
		const c = Number.parseInt(color.slice(i, i + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] >= 0.23;
}
function valid(p: Layout, analysisModes: string[]) {
	return (
		p &&
		typeof p.mode === "string" &&
		Object.hasOwn(views, p.mode) &&
		typeof p.pane === "string" &&
		Object.hasOwn(panes, p.pane) &&
		analysisModes.includes(p.analysis) &&
		typeof p.hidden === "boolean" &&
		typeof p.power === "boolean" &&
		Number.isInteger(p.width) &&
		(p.width === 0 || (p.width >= 280 && p.width <= 640)) &&
		Array.isArray(p.names) &&
		p.names.length === 4 &&
		p.names.every((n) => typeof n === "string" && n.length <= 16) &&
		Array.isArray(p.colors) &&
		p.colors.length === 4 &&
		p.colors.every((c) => typeof c === "string" && readable(c)) &&
		Array.isArray(p.favorites) &&
		p.favorites.length > 0 &&
		new Set(p.favorites).size === p.favorites.length &&
		p.favorites.every((k) => metrics.some(([key]) => key === k))
	);
}
export function loadLayouts(
	text: string,
	analysisModes: string[],
): NamedLayout[] {
	const rows = JSON.parse(text);
	if (
		!Array.isArray(rows) ||
		rows.length > 32 ||
		!rows.every(
			(r) =>
				typeof r?.name === "string" &&
				r.name.trim() &&
				r.name.length <= 40 &&
				valid(r.layout, analysisModes),
		)
	)
		throw new Error("Invalid saved layouts");
	return rows;
}
