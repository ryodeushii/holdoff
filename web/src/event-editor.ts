import "./event-editor.css";
import type { CanMatch } from "./can-match.ts";
import editor from "./event-editor.html?raw";
import type { Condition, Threshold } from "./events.ts";
import { physicalChannels } from "./protocol-events.ts";

type Channel = Extract<Condition, { kind: "edge" }>["channel"];
type Predicate = "rising" | "falling" | "high" | "low";

/** Mount condition controls without changing the acquisition settings. */
export function eventEditor(
	root: HTMLElement,
	changed: () => void,
): { read: () => Condition; setChannels: (channels: number[]) => void } {
	root.innerHTML = editor;
	function field<T extends HTMLElement>(id: string) {
		const element = root.querySelector<T>(`#event-${id}`);
		if (!element) throw new Error(`Missing event condition field: ${id}`);
		return element;
	}
	const kind = field<HTMLSelectElement>("kind");
	const logic = field<HTMLSelectElement>("logic");
	const logicCount = field<HTMLSelectElement>("logic-count");
	const logicFirst = field<HTMLSelectElement>("logic-first");
	const logicSecond = field<HTMLSelectElement>("other-state");
	const logicHint = field("logic-hint");
	const extraTemplate = field<HTMLTemplateElement>("logic-extra");
	const logicExtras = [3, 4].map((number) => {
		const fragment = extraTemplate.content.cloneNode(true) as DocumentFragment;
		const group = fragment.querySelector<HTMLElement>(".event-editor-operand");
		const select = fragment.querySelector<HTMLSelectElement>("[data-input]");
		const label = fragment.querySelector("[data-input-label]");
		const predicate =
			fragment.querySelector<HTMLSelectElement>("[data-predicate]");
		const level = fragment.querySelector<HTMLInputElement>("[data-level]");
		const hysteresis =
			fragment.querySelector<HTMLInputElement>("[data-hysteresis]");
		if (!group || !select || !label || !predicate || !level || !hysteresis)
			throw new Error("Missing logic condition fields.");
		group.setAttribute("aria-label", `Logic condition ${number}`);
		label.textContent = `Input ${number}`;
		extraTemplate.before(fragment);
		return { group, select, predicate, level, hysteresis };
	});
	let customLogicSecond = false;
	const estimate = field<HTMLSelectElement>("estimate");
	const comparison = field<HTMLSelectElement>("width-comparison");
	const channel = field<HTMLSelectElement>("channel");
	const otherChannel = field<HTMLSelectElement>("other-channel");
	const thirdChannel = field<HTMLSelectElement>("third-channel");
	const guardChannel = field<HTMLSelectElement>("guard-channel");
	const sequenceLength = field<HTMLSelectElement>("sequence-length");
	const guardState = field<HTMLSelectElement>("guard-state");
	const channelLabel = field<HTMLSpanElement>("channel-label");
	const sequenceLabels = Array.from(
		root.querySelectorAll<HTMLElement>("[data-sequence-label]"),
		(label) => ({ label, regular: label.textContent }),
	);
	const protocol = field<HTMLSelectElement>("protocol");
	const uartMatch = field<HTMLSelectElement>("protocol-uart-match");
	const i2cMatch = field<HTMLSelectElement>("protocol-i2c-match");
	const canFault = field<HTMLSelectElement>("protocol-can-fault");
	const protocolFirst = field<HTMLSelectElement>("protocol-first");
	const protocolSecond = field<HTMLSelectElement>("protocol-second");
	const protocolCs = field<HTMLSelectElement>("protocol-cs");
	const csPolarity = field<HTMLSelectElement>("protocol-cs-polarity");
	const firstRole = field<HTMLSpanElement>("protocol-first-role");
	const secondRole = field<HTMLSpanElement>("protocol-second-role");
	for (const select of [protocolFirst, protocolSecond, protocolCs])
		for (const id of physicalChannels)
			select.add(new Option(`CH${id}`, String(id)));
	protocolSecond.value = "2";
	const groups = Array.from(
		root.querySelectorAll<HTMLElement>("[data-event-for]"),
		(element) => ({
			element,
			modes: element.dataset.eventFor?.split(" ") ?? [],
		}),
	);

	function refresh() {
		const mode = kind.value;
		let detail = "";
		for (const [i, extra] of logicExtras.entries())
			extra.group.hidden =
				mode !== "logic" || i + 2 >= Number(logicCount.value);
		if (mode === "logic")
			logicHint.textContent =
				logic.value === "and"
					? "Edges must occur on the same sample while all selected levels hold. With only levels, match when they first hold together after an observed nonmatch."
					: "Match when any selected edge occurs or any input enters its selected level. Simultaneous hits count once.";
		if (mode === "pulse")
			detail = comparison.value === "range" ? "width-range" : "single-width";
		const visible = [mode];
		if (mode === "sequence" && sequenceLength.value === "3")
			visible.push("third-edge");
		if (
			(mode === "edge" || mode === "logic" || mode === "sequence") &&
			guardState.value
		)
			visible.push("level-guard");
		if (mode === "settling") visible.push(estimate.value);
		if (mode === "protocol") {
			detail = protocol.value;
			if (detail === "can") {
				if (!canFault.value) visible.push("can-filter");
			} else {
				const match =
					detail === "uart"
						? uartMatch.value
						: detail === "i2c"
							? i2cMatch.value
							: "byte";
				if (match === "byte") visible.push("protocol-byte", `${detail}-byte`);
				else visible.push(match);
			}
		}
		visible.push(detail);
		for (const { element, modes } of groups)
			element.hidden = !modes.some((item) => visible.includes(item));
		channelLabel.textContent =
			mode === "sequence"
				? "A input"
				: mode === "logic"
					? "First input"
					: "Input";
		for (const { label, regular } of sequenceLabels)
			label.textContent =
				mode === "sequence"
					? (label.dataset.sequenceLabel ?? regular)
					: regular;
		firstRole.textContent =
			detail === "can"
				? "CAN input"
				: detail === "uart"
					? "RX input"
					: detail === "spi"
						? "SCLK input"
						: "SCL input";
		secondRole.textContent = detail === "spi" ? "Data input" : "SDA input";
		csPolarity.disabled = !protocolCs.value;
	}

	function choice<T extends string>(id: string) {
		return field<HTMLSelectElement>(id).value as T;
	}
	function number(id: string) {
		return field<HTMLInputElement>(id).valueAsNumber;
	}
	function readHex(id: string, digits: 2 | 8) {
		const text = field<HTMLInputElement>(id).value.trim();
		if (!text) return undefined;
		const match = /^(?:0x)?([0-9a-f]+)$/i.exec(text);
		return match && match[1].length <= digits
			? Number.parseInt(match[1], 16)
			: NaN;
	}
	function threshold(input: Channel, prefix = ""): Threshold {
		return {
			channel: input,
			level: number(`${prefix}level`),
			hysteresisV: number(`${prefix}hysteresis`),
		};
	}

	function edge(input: Channel, prefix: "" | "other-" | "third-" = "") {
		return {
			...threshold(input, prefix),
			slope: choice<"rising" | "falling">(`${prefix}edge`),
		};
	}

	function logicInput(threshold: Threshold, predicate: Predicate) {
		return predicate === "high" || predicate === "low"
			? { ...threshold, state: predicate }
			: { ...threshold, slope: predicate };
	}

	function matchOptions() {
		const state = guardState.value as "high" | "low" | "";
		return {
			holdoffUs: number("holdoff-us"),
			guard: state
				? {
						...threshold(Number(guardChannel.value) as Channel, "guard-"),
						state,
					}
				: undefined,
		};
	}

	function read(): Condition {
		const mode = kind.value as Condition["kind"];
		const input = Number(channel.value) as Channel;
		const secondInput = Number(otherChannel.value) as Channel;
		if (mode === "bounce" || mode === "settling") {
			const base = {
				channel: input,
				direction: choice<"rising" | "falling" | "both">("direction"),
				maxUs: number("settle-limit"),
				faultsOnly: choice("verdict") === "fault",
			};
			if (mode === "bounce")
				return {
					...base,
					kind: mode,
					low: number("contact-low"),
					high: number("contact-high"),
					activeLow: choice("wiring") === "low",
					holdUs: number("contact-hold"),
					glitchUs: number("glitch"),
					maxReversals: number("reversals"),
					maxBreakUs: number("break-limit"),
				};
			return {
				...base,
				kind: mode,
				source: Number(choice("source")) || input,
				level: number("step"),
				target: estimate.value === "tail" ? null : number("target"),
				tailUs: estimate.value === "tail" ? number("tail") : 0,
				tolerance: number("band"),
				percent: choice("unit") === "%",
				strict: choice("strict") === "end",
				holdUs: number("step-hold"),
			};
		}
		switch (mode) {
			case "edge":
				return { kind: mode, ...edge(input), ...matchOptions() };
			case "jitter":
				return { kind: mode, ...edge(input), maxUs: number("max-jitter-us") };
			case "period":
				return {
					kind: mode,
					...edge(input),
					minUs: number("min-period-us"),
					maxUs: number("max-period-us"),
				};
			case "pulse": {
				const compare = comparison.value as "above" | "below" | "range";
				return {
					kind: mode,
					...threshold(input),
					polarity: choice("polarity"),
					width:
						compare === "range"
							? {
									comparison: compare,
									minUs: number("min-width-us"),
									maxUs: number("max-width-us"),
								}
							: { comparison: compare, us: number("width-us") },
				};
			}
			case "logic":
				return {
					kind: mode,
					operator: logic.value === "or" ? "or" : "and",
					first: logicInput(threshold(input), logicFirst.value as Predicate),
					second: logicInput(
						threshold(secondInput, "other-"),
						logicSecond.value as Predicate,
					),
					additional: logicExtras
						.filter(({ group }) => !group.hidden)
						.map(({ select, predicate, level, hysteresis }) =>
							logicInput(
								{
									channel: Number(select.value) as Channel,
									level: level.valueAsNumber,
									hysteresisV: hysteresis.valueAsNumber,
								},
								predicate.value as Predicate,
							),
						),
					...matchOptions(),
				};
			case "sequence":
				return {
					kind: mode,
					first: edge(input),
					second: edge(secondInput, "other-"),
					minUs: number("min-us"),
					maxUs: number("max-us"),
					third:
						sequenceLength.value === "3"
							? {
									...edge(Number(thirdChannel.value) as Channel, "third-"),
									minUs: number("third-min-us"),
									maxUs: number("third-max-us"),
								}
							: undefined,
					...matchOptions(),
				};
			case "window":
				return {
					kind: mode,
					channel: input,
					low: number("low"),
					high: number("high"),
					direction: choice("window-direction"),
				};
			case "runt":
				return {
					kind: mode,
					channel: input,
					low: number("low"),
					high: number("high"),
					polarity: choice("polarity"),
				};
			case "timeout":
				return {
					kind: mode,
					...threshold(input),
					state: choice("hold-state"),
					durationUs: number("timeout-us"),
				};
			case "protocol": {
				const byte = () => readHex("protocol-byte", 2) ?? NaN;
				const first = Number(protocolFirst.value) as Channel;
				const second = Number(protocolSecond.value) as Channel;
				const common = {
					kind: "protocol" as const,
					threshold: number("protocol-threshold"),
				};
				switch (choice<"uart" | "spi" | "i2c" | "can">("protocol")) {
					case "can": {
						const wiring = {
							...common,
							protocol: "can" as const,
							input: first,
							bitrate: number("protocol-can-bitrate"),
							dominantHigh: choice("protocol-can-polarity") === "high",
						};
						const fault = canFault.value as CanMatch["fault"] | "";
						if (fault) return { ...wiring, fault };
						const format = choice("protocol-can-format");
						const index = field<HTMLInputElement>("protocol-can-index");
						return {
							...wiring,
							extended: format ? format === "extended" : undefined,
							id: readHex("protocol-can-id", 8),
							byte: readHex("protocol-can-byte", 2),
							index:
								index.value || index.validity.badInput
									? index.valueAsNumber
									: undefined,
						};
					}
					case "uart": {
						const wiring = {
							...common,
							protocol: "uart" as const,
							rx: first,
							baud: number("protocol-baud"),
						};
						return uartMatch.value === "break"
							? { ...wiring, fault: "break" }
							: { ...wiring, byte: byte() };
					}
					case "spi":
						return {
							...common,
							protocol: "spi",
							byte: byte(),
							sclk: first,
							line: second,
							role: choice("protocol-spi-role"),
							cs: protocolCs.value
								? (Number(protocolCs.value) as Channel)
								: undefined,
							csActiveHigh: csPolarity.value === "high",
							mode: Number(choice("protocol-spi-mode")),
							lsb: choice("protocol-spi-order") === "lsb",
						};
					case "i2c": {
						const wiring = {
							...common,
							protocol: "i2c" as const,
							scl: first,
							sda: second,
						};
						const match = i2cMatch.value;
						return match === "address-nack" || match === "data-nack"
							? { ...wiring, fault: match }
							: {
									...wiring,
									byte: byte(),
									field: choice("protocol-i2c-field"),
								};
					}
				}
			}
		}
	}

	const sampledInputs = [
		channel,
		otherChannel,
		thirdChannel,
		guardChannel,
		...logicExtras.map(({ select }) => select),
	];
	let mask = 0;
	function setChannels(channels: number[]) {
		let available = 0;
		for (const id of channels)
			if (Number.isInteger(id) && id >= 1 && id <= 4) available |= 1 << id;
		if (available === mask) return;
		mask = available;
		const first = channel.value;
		const second = otherChannel.options.length > 1 ? otherChannel.value : "";
		const third = thirdChannel.options.length > 1 ? thirdChannel.value : "";
		const extras = logicExtras.map(({ select }) => select.value);
		for (const select of sampledInputs) {
			const previous = select.value;
			select.replaceChildren();
			select.disabled = !mask;
			if (!mask) {
				select.add(new Option("No inputs", ""));
				continue;
			}
			for (const id of physicalChannels)
				if (mask & (1 << id)) select.add(new Option(`CH${id}`, String(id)));
			if (mask & (1 << Number(previous))) select.value = previous;
		}
		if (
			!(mask & (1 << Number(second))) ||
			(channel.value !== first && channel.value === second)
		)
			for (const option of otherChannel.options) {
				if (option.value === channel.value) continue;
				otherChannel.value = option.value;
				break;
			}
		if (!(mask & (1 << Number(third))))
			for (const option of thirdChannel.options) {
				if (
					option.value === channel.value ||
					option.value === otherChannel.value
				)
					continue;
				thirdChannel.value = option.value;
				break;
			}
		const used = new Set([channel.value, otherChannel.value]);
		for (const [i, { select }] of logicExtras.entries()) {
			if (!(mask & (1 << Number(extras[i]))) || used.has(extras[i]))
				for (const option of select.options) {
					if (used.has(option.value)) continue;
					select.value = option.value;
					break;
				}
			used.add(select.value);
		}
	}

	root.addEventListener("change", (event) => {
		if (!(event.target instanceof HTMLSelectElement)) return;
		if (event.target === logicSecond) customLogicSecond = true;
		if (event.target === logic && !customLogicSecond)
			logicSecond.value = logic.value === "and" ? "high" : "rising";
		if (
			event.target === kind ||
			event.target === estimate ||
			event.target === logic ||
			event.target === logicCount ||
			event.target === sequenceLength ||
			event.target === guardState ||
			event.target === comparison ||
			event.target === protocol ||
			event.target === uartMatch ||
			event.target === i2cMatch ||
			event.target === canFault ||
			event.target === protocolCs
		)
			refresh();
		changed();
	});
	root.addEventListener("input", (event) => {
		if (event.target instanceof HTMLInputElement) changed();
	});
	refresh();
	return { read, setChannels };
}
