import { canPanel } from "./can-panel.ts";
import {
	defaultFilter,
	type TimelineFilter,
	validFilter,
} from "./decode-timeline.ts";
import {
	type DecoderConfig,
	type DecoderView,
	decoderFields,
} from "./decoder-view.ts";

type Control = HTMLSelectElement | HTMLInputElement;
export function decoderPair(
	toolbar: HTMLElement,
	mode: HTMLSelectElement,
	controls: Record<string, Control>,
	query: HTMLInputElement,
	redraw: () => void,
	locate: (slot: string, start: number) => void,
) {
	const slots = document.createElement("div");
	slots.className = "signal-fields decoder-slots";
	slots.hidden = true;
	slots.innerHTML = `<button class="signal-action" type="button" data-slot="A">A</button><button class="signal-action" type="button" data-slot="B">+ Decoder B</button><button class="signal-action" type="button" data-remove-decoder>Remove B</button>`;
	toolbar.prepend(slots);
	const [a, b, remove] = slots.querySelectorAll("button");
	const filters = document.createElement("div");
	filters.className = "signal-fields decoder-filters";
	filters.hidden = true;
	filters.innerHTML = `<label class="signal-field">Show<select name="source"><option value="all">Both</option><option>A</option><option>B</option></select></label>
 <label class="signal-field">I²C address<input name="address" placeholder="0x50" maxlength="6"></label>
 <label class="signal-field">Transfer<select name="direction"><option value="all">Any</option><option value="write">Write</option><option value="read">Read</option></select></label>
 <label class="signal-field">Response<select name="response"><option value="all">Any</option><option value="ack">ACK</option><option value="address-nack">Address NACK</option><option value="data-nack">Write data NACK</option><option value="read-end">Read end NACK</option></select></label>
 <button class="signal-action" type="button">Clear filters</button>`;
	toolbar.append(filters);
	const [source, direction, response] = filters.querySelectorAll("select");
	const address = filters.querySelector("input") as HTMLInputElement;
	const clear = filters.querySelector("button") as HTMLButtonElement;
	const can = canPanel(toolbar, redraw, (slot, start) => {
		query.value = "";
		setFilter({ ...defaultFilter, source: slot as "A" | "B", can: can.read() });
		redraw();
		locate(slot, start);
	});
	let other: DecoderConfig | undefined;
	let editingB = false;
	const names = new Map(Array.from(mode.options, (o) => [o.value, o.text]));
	function current(): DecoderConfig {
		const kind = mode.value as DecoderConfig["mode"];
		const settings: Record<string, string> = {};
		for (const key of Object.keys(decoderFields[kind])) {
			const control = controls[key];
			settings[key] =
				control instanceof HTMLInputElement && control.value !== ""
					? String(control.valueAsNumber)
					: control.value;
		}
		return { mode: kind, settings };
	}
	function show(config: DecoderConfig) {
		mode.value = config.mode;
		if (config.mode === "uart")
			controls.uartSync.value = config.settings.uartSync ?? "edge";
		for (const [key, value] of Object.entries(config.settings)) {
			const control = controls[key];
			if (
				control instanceof HTMLSelectElement &&
				value &&
				!Array.from(control.options).some((o) => o.value === value)
			) {
				const missing = new Option(`${value} (not captured)`, value);
				missing.disabled = true;
				control.add(missing);
			}
			control.value = value;
		}
	}
	function swap() {
		const previous = current();
		if (other) show(other);
		other = previous;
		editingB = !editingB;
		redraw();
	}
	a.onclick = () => {
		if (editingB) swap();
	};
	b.onclick = () => {
		if (!editingB) swap();
	};
	remove.onclick = () => {
		if (editingB && other) show(other);
		editingB = false;
		other = undefined;
		source.value = "all";
		redraw();
	};
	function setFilter(f: TimelineFilter) {
		source.value = f.source;
		address.value = f.address;
		direction.value = f.direction;
		response.value = f.response;
		can.set(f.can);
	}
	clear.onclick = () => {
		query.value = "";
		setFilter(defaultFilter);
		redraw();
	};
	function read() {
		const active = current();
		const first = editingB && other ? other : active;
		const second = editingB ? active : other;
		const i2c = first.mode === "i2c" || second?.mode === "i2c";
		const filter: TimelineFilter = {
			can:
				first.mode === "can" || second?.mode === "can" ? can.read() : undefined,
			source: second ? (source.value as TimelineFilter["source"]) : "all",
			address: i2c ? address.value.trim() : "",
			direction: i2c ? (direction.value as TimelineFilter["direction"]) : "all",
			response: i2c ? (response.value as TimelineFilter["response"]) : "all",
		};
		return { first, second, filter };
	}
	function update(spectral: boolean) {
		slots.hidden = filters.hidden = spectral;
		can.update(
			mode.value === "can",
			!spectral && (mode.value === "can" || other?.mode === "can"),
		);
		if (spectral) return;
		const { first, second, filter } = read();
		const labels = {
			A: names.get(first.mode) ?? first.mode,
			B: second ? (names.get(second.mode) ?? second.mode) : "",
		};
		a.textContent = `A · ${labels.A}`;
		b.textContent = second ? `B · ${labels.B}` : "+ Decoder B";
		a.setAttribute("aria-pressed", String(!editingB));
		b.setAttribute("aria-pressed", String(editingB));
		remove.hidden = !second;
		if (source.parentElement) source.parentElement.hidden = !second;
		const i2c = first.mode === "i2c" || second?.mode === "i2c";
		for (const el of [address, direction, response])
			if (el.parentElement) el.parentElement.hidden = !i2c;
		filters.hidden = !i2c && !second;
		const valid = validFilter(filter);
		address.setAttribute("aria-invalid", String(!valid && !filter.can));
		return { first, second, filter, labels, valid };
	}
	return {
		update,
		can,
		restore(view: DecoderView) {
			can.restore(view.timeline?.can);
			other = view.second;
			editingB = false;
			setFilter(view.timeline ?? defaultFilter);
			query.value = view.filter;
			mode.value = view.mode;
		},
		snapshot(visible: boolean): DecoderView | undefined {
			if (!Object.hasOwn(decoderFields, mode.value)) return;
			const { first, second, filter } = read();
			return {
				...first,
				second,
				filter: query.value,
				visible,
				timeline: validFilter(filter) ? filter : undefined,
			};
		},
	};
}
