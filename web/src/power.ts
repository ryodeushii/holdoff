import {
	analyzePower,
	type PowerInput,
	powerCsv,
	powerFormulas,
	preparePower,
	type ShuntCircuit,
} from "./power-data.ts";
import "./power.css";
import template from "./power.html?raw";
import type { Frame } from "./record.ts";

type Gate = { frame: Frame; start: number; end: number; selected: boolean };

function showText(node: HTMLElement, value: string) {
	if (node.textContent !== value) node.textContent = value;
}

function reading(value: number | undefined, unit: string) {
	return value !== undefined && Number.isFinite(value)
		? `${Number(value.toPrecision(5))} ${unit}`
		: "—";
}

export function powerPanel(
	root: HTMLElement,
	apply: (expressions: [string, string, string]) => void,
) {
	root.innerHTML = template;
	function field<T extends HTMLElement>(id: string) {
		const element = root.querySelector<T>(`#power-${id}`);
		if (!element) throw new Error(`Missing power panel field: ${id}`);
		return element;
	}
	const panel = field<HTMLDetailsElement>("panel");
	const voltage = field<HTMLSelectElement>("voltage");
	const high = field<HTMLSelectElement>("high");
	const low = field<HTMLSelectElement>("low");
	const ohms = field<HTMLInputElement>("ohms");
	const direction = field<HTMLSelectElement>("direction");
	const gate = field("gate");
	const rms = field("rms");
	const mean = field("mean");
	const net = field("net");
	const positive = field("positive");
	const negative = field("negative");
	const coverage = field("coverage");
	const status = field("status");
	const plot = field<HTMLButtonElement>("plot");
	const download = field<HTMLButtonElement>("export");
	const channelFields = [voltage, high, low];
	const readouts = [rms, mean, net, positive, negative];
	for (const select of channelFields) {
		for (let ch = 1; ch <= 4; ch++) {
			const option = new Option(`CH${ch}`, String(ch));
			option.disabled = true;
			select.add(option);
		}
	}
	let latest: Gate | undefined;
	let channels: readonly number[] = [];
	let ready: PowerInput | undefined;

	function render() {
		if (!panel.open || !latest) return;
		const { frame, start, end, selected } = latest;
		if (
			frame.channels.length !== channels.length ||
			frame.channels.some((ch, i) => ch !== channels[i])
		) {
			channels = frame.channels;
			for (const select of channelFields) {
				for (let ch = 1; ch <= 4; ch++)
					select.options[ch].disabled = !frame.channels.includes(ch);
			}
		}
		const circuit: ShuntCircuit = {
			voltage: Number(voltage.value),
			high: Number(high.value),
			low: Number(low.value),
			ohms: ohms.valueAsNumber,
			reversed: direction.value === "reverse",
		};
		const setup = preparePower(frame, circuit);
		const count = end - start;
		showText(
			gate,
			`${selected ? "Selection" : "Visible range"} · ${Number((start * frame.us).toPrecision(12))}–${Number((end * frame.us).toPrecision(12))} µs · Original inputs`,
		);
		if ("error" in setup) {
			ready = undefined;
			for (const cell of readouts) showText(cell, "—");
			showText(coverage, "");
			showText(status, setup.error);
		} else {
			ready = setup;
			const result = analyzePower(setup, start, end);
			showText(rms, reading(result.rmsAmps, "A"));
			showText(mean, reading(result.meanWatts, "W"));
			showText(net, reading(result.netJoules, "J"));
			showText(positive, reading(result.positiveJoules, "J"));
			showText(negative, reading(result.negativeJoules, "J"));
			showText(
				coverage,
				`Coverage: ${result.currentSamples}/${count} current samples · ${result.powerSamples}/${count} power samples · ${result.intervals}/${Math.max(0, count - 1)} time steps`,
			);
			let message = "";
			if (!result.powerSamples)
				message = "No valid power samples in this interval.";
			else if (!result.intervals)
				message = "Energy requires two adjacent valid power samples.";
			showText(status, message);
		}
		plot.disabled = !ready;
		download.disabled = !ready || !count;
	}

	panel.addEventListener("toggle", render);
	root.addEventListener("input", render);
	plot.onclick = () => {
		if (ready) apply(powerFormulas(ready.circuit));
	};
	download.onclick = () => {
		if (!ready || !latest) return;
		const text = powerCsv(ready, latest.start, latest.end);
		const link = document.createElement("a");
		const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
		try {
			link.href = url;
			link.download = `hantek-power-${Date.now()}.csv`;
			link.click();
		} finally {
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		}
	};
	return {
		update(frame: Frame, start: number, end: number, selected: boolean) {
			if (
				latest?.frame === frame &&
				latest.start === start &&
				latest.end === end &&
				latest.selected === selected
			)
				return;
			latest = { frame, start, end, selected };
			render();
		},
	};
}
