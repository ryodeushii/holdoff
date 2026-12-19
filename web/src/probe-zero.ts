import { acquire } from "./acquire.ts";
import { localCalibrationProfiles } from "./calibration-profiles.ts";
import { probe } from "./probe.ts";
import {
	captureLayout,
	captureWindow,
	type Settings,
	timeLabel,
	validate,
	voltsAtCode,
} from "./settings.ts";
import { comparatorCodeMax } from "./trigger.ts";
import {
	addProbeZero,
	assertProbeZeroFingerprint,
	correction,
	matchingProbeZero,
	type ProbeZero,
	validateProbeZero,
	withProbeZero,
} from "./voltage-calibration.ts";
import { fingerprint } from "./zero-model.ts";

const profiles = localCalibrationProfiles<ProbeZero>(
	"hantek.probe-zero.v1.",
	validateProbeZero,
);
const framesNeeded = 4;
type Readings = [channel: number, measured: number][];

export function observeProbeZero(s: Settings, selected: readonly number[]) {
	const { stride, bytes } = captureLayout(s);
	const lanes = selected.map((ch) => ({
		ch,
		lane:
			stride === 4
				? ch
				: s.channels.slice(0, ch).filter((input) => input.enabled).length,
		total: 0,
		low: Infinity,
		high: -Infinity,
	}));
	let frames = 0;
	return (raw: DataView, triggered: boolean): Readings | undefined => {
		if (raw.byteLength !== bytes)
			throw new Error("Incomplete probe zero frame.");
		const { firstSample, endSample } = captureWindow(
			s.samples,
			stride,
			triggered,
		);
		const count = endSample - firstSample;
		for (const state of lanes) {
			const { ch, lane } = state;
			const label = `CH${ch + 1}`;
			let low = Infinity,
				high = -Infinity,
				sum = 0,
				squares = 0;
			let blockLow = Infinity,
				blockHigh = -Infinity,
				i = firstSample;
			for (let block = 0; block < 4; block++) {
				const start = i;
				const end = firstSample + Math.floor((count * (block + 1)) / 4);
				let blockSum = 0;
				for (; i < end; i++) {
					const code = raw.getUint8(i * stride + lane);
					if (code <= 2 || code >= 253)
						throw new Error(
							`${label} is near clipping. Check the probe short and zero position.`,
						);
					low = Math.min(low, code);
					high = Math.max(high, code);
					blockSum += code;
					squares += code * code;
				}
				sum += blockSum;
				const mean = blockSum / (end - start);
				blockLow = Math.min(blockLow, mean);
				blockHigh = Math.max(blockHigh, mean);
			}
			const mean = sum / count;
			if (high - low > 16 || squares / count - mean * mean > 9)
				throw new Error(
					`${label} is too noisy. Check the ground clip and probe tip contact.`,
				);
			state.low = Math.min(state.low, mean);
			state.high = Math.max(state.high, mean);
			if (blockHigh - blockLow > 2 || state.high - state.low > 1)
				throw new Error(
					`${label} ground reading is unstable. Check the short and let the scope warm up.`,
				);
			const volts = voltsAtCode(s, ch, mean);
			const { volts: range, probe: factor } = s.channels[ch];
			if (Math.abs(volts) > range * factor)
				throw new Error(
					`${label} is more than one division from zero. Check the short or center the scope first.`,
				);
			state.total += volts;
		}
		if (++frames === framesNeeded)
			return lanes.map(({ ch, total }) => [ch, total / framesNeeded]);
	};
}

export async function assertProbeZeroMatches(
	settings: Settings,
	offset: DataView,
	gain: DataView,
): Promise<void> {
	const zero = settings.calibration?.probeZero;
	if (zero && !settings.legacyScale)
		assertProbeZeroFingerprint(zero, await fingerprint(offset, gain));
}

async function measureProbeZero(
	device: USBDevice,
	signal: AbortSignal,
	applied: Settings,
	selected: number[],
	report: (text: string) => void,
): Promise<ProbeZero> {
	const prior = applied.calibration?.probeZero;
	const source = selected[0];
	const capture: Settings = {
		channels: applied.channels,
		timeUs: applied.timeUs,
		samples: 4096,
		auto: true,
		falling: false,
		source,
		level: 0,
	};
	capture.level = voltsAtCode(capture, source, comparatorCodeMax);
	const local = new AbortController();
	const observe = observeProbeZero(capture, selected);
	let result: ProbeZero | undefined;
	let count = 0;
	await probe(device, report, async (offset, gain) => {
		signal.throwIfAborted();
		const tableFingerprint = await fingerprint(offset, gain);
		if (prior) assertProbeZeroFingerprint(prior, tableFingerprint);
		let readings: Readings | undefined;
		await acquire(
			device,
			offset,
			gain,
			AbortSignal.any([signal, local.signal]),
			(raw, _elapsed, triggered) => {
				readings = observe(raw, triggered);
				if (readings) local.abort();
				report(`Grounded captures: ${++count}/${framesNeeded}.`);
			},
			(text) => {
				if (!count) report(text);
			},
			capture,
		);
		signal.throwIfAborted();
		if (readings)
			result = addProbeZero(prior, applied, readings, tableFingerprint);
	});
	signal.throwIfAborted();
	if (!result)
		throw new Error("Probe zero ended before all captures were complete.");
	return result;
}

export function mountProbeZero(
	root: HTMLElement,
	read: () => Settings,
	apply: (s: Settings) => void,
	exclusive: (
		work: (device: USBDevice, signal: AbortSignal) => Promise<void>,
	) => Promise<void>,
	stop: () => void,
): (blocked: boolean) => void {
	root.classList.add("probe-zero");
	root.setAttribute("aria-labelledby", "probe-zero-title");
	root.innerHTML = `
		<summary id="probe-zero-title">Probe zero · software only</summary>
		<p>Disconnect the selected probes from the circuit. Short each probe tip to its own ground clip. Use DC coupling and the probe factor, range and timebase you intend to use.</p>
		<fieldset class="probe-zero-inputs">
			<legend>Inputs to zero</legend>
			<div class="calibration-actions"></div>
		</fieldset>
		<label class="probe-zero-confirm"><input type="checkbox"> Each selected probe is shorted to its own ground.</label>
		<div class="calibration-actions">
			<button type="button" data-zero>Zero probes</button>
			<button type="button" data-stop>Stop probe zero</button>
			<button type="button" data-clear>Clear probe zero</button>
		</div>
		<p data-active role="status"></p>
		<details class="why">
			<summary>Why</summary>
			<p>Probe zero shifts only the voltage baseline for matching settings. It does not change scope offsets, EEPROM, or the gain from an external two-point fit. Re-zero after changing the scope’s zero calibration.</p>
		</details>
		<details>
			<summary>Local probe zero profiles</summary>
			<p>Save or load offsets for this scope and probe set. Profiles stay in this browser.</p>
			<div class="calibration-actions">
				<label>Profile name <input data-name maxlength="48" placeholder="e.g. Bench probe set"></label>
				<button type="button" data-save>Save locally</button>
			</div>
			<div class="calibration-actions">
				<label>Saved profile <select data-saved></select></label>
				<button type="button" data-load>Load and apply</button>
				<button type="button" data-remove>Remove saved copy</button>
			</div>
		</details>
		<p data-message role="status"></p>`;
	function field<T extends HTMLElement = HTMLElement>(selector: string) {
		const element = root.querySelector<T>(selector);
		if (!element) throw Error(selector);
		return element;
	}
	const inputs = field(".probe-zero-inputs .calibration-actions");
	const confirmShort = field<HTMLInputElement>(".probe-zero-confirm input");
	const start = field<HTMLButtonElement>("[data-zero]");
	const cancel = field<HTMLButtonElement>("[data-stop]");
	const clear = field<HTMLButtonElement>("[data-clear]");
	const name = field<HTMLInputElement>("[data-name]");
	const save = field<HTMLButtonElement>("[data-save]");
	const saved = field<HTMLSelectElement>("[data-saved]");
	const load = field<HTMLButtonElement>("[data-load]");
	const remove = field<HTMLButtonElement>("[data-remove]");
	const active = field("[data-active]");
	const message = field("[data-message]");
	const rows = read().channels.map((_, ch) => {
		const row = document.createElement("span");
		const label = document.createElement("label");
		const check = document.createElement("input");
		const text = document.createTextNode("");
		const enable = document.createElement("button");
		row.className = "probe-zero-input";
		check.type = "checkbox";
		check.onchange = () => {
			confirmShort.checked = false;
			refresh();
		};
		// The dialog covers the scope strip, so an input that is off or on AC is made ready here.
		enable.type = "button";
		enable.onclick = () => {
			const s = read();
			const next = {
				...s,
				channels: s.channels.map((input, i) =>
					i === ch ? { ...input, enabled: true, ac: false } : input,
				),
			};
			try {
				validate(next);
				apply(next);
				report(`CH${ch + 1} is on with DC coupling.`);
			} catch (error) {
				failure(error);
			}
			refresh();
		};
		label.append(check, text);
		row.append(label, enable);
		inputs.append(row);
		return { check, text, enable };
	});
	let blocked = true;
	let working = false;
	let stopping = false;
	let priorSettings: Settings | undefined;

	function report(text: string, error = false) {
		message.textContent = text;
		message.dataset.error = String(error);
	}
	function failure(error: unknown) {
		report(error instanceof Error ? error.message : String(error), true);
	}
	function refresh() {
		const s = read();
		const busy = blocked || working;
		let eligible = false;
		let selected = false;
		const matches: string[] = [];
		for (const [ch, { check, text, enable }] of rows.entries()) {
			const input = s.channels[ch];
			const dc = input.enabled && !input.ac;
			enable.hidden = dc;
			enable.disabled = busy;
			enable.textContent = input.enabled ? "Use DC" : "Turn on";
			enable.setAttribute(
				"aria-label",
				input.enabled
					? `Switch CH${ch + 1} to DC coupling`
					: `Turn on CH${ch + 1}`,
			);
			if (
				dc &&
				(!priorSettings?.channels[ch].enabled || priorSettings.channels[ch].ac)
			)
				check.checked = true;
			if (!dc) check.checked = false;
			check.disabled = busy || !dc;
			text.data = dc
				? `CH${ch + 1} · ${Number((input.volts * input.probe).toPrecision(5))} V/div · ×${input.probe}`
				: `CH${ch + 1} · ${input.enabled ? "AC" : "off"}`;
			eligible ||= dc;
			selected ||= check.checked;
			if (matchingProbeZero(s, ch)) matches.push(`CH${ch + 1}`);
		}
		if (s !== priorSettings) confirmShort.checked = false;
		priorSettings = s;
		const zero = s.calibration?.probeZero;
		const status = zero
			? `“${zero.name}” · ${zero.date.slice(0, 10)} · ${matches.length ? `active on ${matches.join(", ")}` : "no matching inputs"}.`
			: "Probe zero is off.";
		const setup = eligible
			? ` ${timeLabel(s.timeUs)}/div.`
			: " Turn on an input above to zero it.";
		if (active.textContent !== status + setup)
			active.textContent = status + setup;
		start.disabled = busy || !selected || !confirmShort.checked;
		cancel.hidden = !working;
		cancel.disabled = stopping;
		confirmShort.disabled = busy || !selected;
		clear.disabled = name.disabled = busy || !zero;
		save.disabled = name.disabled || !name.value.trim();
		saved.disabled = busy;
		load.disabled = remove.disabled = busy || !saved.value;
	}
	function setZero(s: Settings, zero: ProbeZero | undefined) {
		const next = { ...s };
		const calibration = withProbeZero(s.calibration, zero);
		if (calibration) next.calibration = calibration;
		else delete next.calibration;
		if (!next.roll) {
			// Keep the physical threshold when the requested trigger's voltage scale changes.
			for (const edge of [next, next.alternate && { ...next.alternate }]) {
				if (!edge) continue;
				const before = correction(s, edge.source);
				const after = correction(next, edge.source);
				if (before?.gain === after?.gain && before?.offset === after?.offset)
					continue;
				const nominal =
					(edge.level - (before?.offset ?? 0)) / (before?.gain ?? 1);
				edge.level = nominal * (after?.gain ?? 1) + (after?.offset ?? 0);
				if (edge !== next) next.alternate = edge;
			}
		}
		validate(next);
		apply(next);
		refresh();
	}
	confirmShort.onchange = name.oninput = saved.onchange = refresh;
	function stopMeasurement() {
		if (!working || stopping) return;
		stopping = true;
		stop();
		refresh();
	}
	cancel.onclick = stopMeasurement;
	const dialog = root.closest("dialog");
	dialog?.addEventListener("cancel", (event) => {
		if (!working) return;
		event.preventDefault();
		stopMeasurement();
	});
	dialog?.addEventListener("close", () => {
		confirmShort.checked = false;
		stopMeasurement();
		refresh();
	});
	start.onclick = async () => {
		if (start.disabled) return;
		const initial = read();
		const selected = rows.flatMap(({ check }, ch) =>
			check.checked ? [ch] : [],
		);
		working = true;
		confirmShort.checked = false;
		refresh();
		report("Preparing grounded captures…");
		let measured: ProbeZero | undefined;
		let signal: AbortSignal | undefined;
		try {
			await exclusive(async (device, session) => {
				signal = session;
				measured = await measureProbeZero(
					device,
					session,
					initial,
					selected,
					report,
				);
			});
			signal?.throwIfAborted();
			if (!measured || read() !== initial)
				throw new Error(
					"Input settings changed. Check the probe connections and try again.",
				);
			setZero(initial, measured);
			report(
				`Probe zero applied on ${selected.map((ch) => `CH${ch + 1}`).join(", ")}. Remove the shorts before measuring.`,
			);
		} catch (error) {
			if (
				(stopping || signal?.aborted) &&
				error instanceof DOMException &&
				error.name === "AbortError"
			)
				report("Probe zero stopped. The previous profile is unchanged.");
			else failure(error);
		} finally {
			working = stopping = false;
			refresh();
		}
	};
	clear.onclick = () => {
		try {
			setZero(read(), undefined);
			report(
				"Probe zero cleared. Scope offsets, two-point fits and saved copies are unchanged.",
			);
		} catch (error) {
			failure(error);
		}
	};
	save.onclick = () => {
		const zero = read().calibration?.probeZero;
		if (!zero) return;
		try {
			const profile = { ...zero, name: name.value.trim() };
			if (!profiles.save(profile)) return;
			profiles.refresh(saved, profile.name);
			refresh();
			report(`Saved “${profile.name}” in this browser.`);
		} catch (error) {
			failure(error);
		}
	};
	load.onclick = () => {
		try {
			const zero = profiles.load(saved.value);
			const s = read();
			const next = { ...s, calibration: withProbeZero(s.calibration, zero) };
			if (!next.channels.some((_, ch) => matchingProbeZero(next, ch)))
				throw new Error(
					"No input matches this profile. Set the range, probe factor, DC coupling, zero position, bandwidth and timebase used for the measurement.",
				);
			setZero(s, zero);
			name.value = zero.name;
			refresh();
			report(
				`Loaded “${zero.name}”. The scope calibration will be checked before capture.`,
			);
		} catch (error) {
			failure(error);
		}
	};
	remove.onclick = () => {
		try {
			if (!profiles.remove(saved.value)) return;
			profiles.refresh(saved);
			refresh();
			report("Local copy removed. Active probe zero is unchanged.");
		} catch (error) {
			failure(error);
		}
	};
	try {
		profiles.refresh(saved);
	} catch (error) {
		failure(error);
	}
	refresh();
	return (value) => {
		blocked = value;
		refresh();
	};
}
