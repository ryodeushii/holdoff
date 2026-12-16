export const filter = { vendorId: 0x04b5, productId: 0x6cde };

export async function transfer<T>(operation: Promise<T>) {
	const { promise, reject } = Promise.withResolvers<never>();
	const timer = setTimeout(
		() => reject(new Error("USB transfer timed out.")),
		2000,
	);
	try {
		return await Promise.race([operation, promise]);
	} finally {
		clearTimeout(timer);
	}
}

async function connect(device: USBDevice, progress: (text: string) => void) {
	if (
		device.vendorId !== filter.vendorId ||
		device.productId !== filter.productId
	)
		throw new Error("Unexpected USB identity.");
	const config = device.configurations.find((c) => c.configurationValue === 1);
	const alt = config?.interfaces
		.find((i) => i.interfaceNumber === 0)
		?.alternates.find((a) => a.alternateSetting === 0);
	for (const [direction, number] of [
		["in", 6],
		["out", 2],
	] as const) {
		if (
			!alt?.endpoints.some(
				(e) =>
					e.direction === direction &&
					e.endpointNumber === number &&
					e.type === "bulk" &&
					e.packetSize === 512,
			)
		)
			throw new Error(
				"Expected high-speed bulk endpoints 02 and 86. Check the cable and reconnect.",
			);
	}

	async function read(value: number, length: number) {
		const { status, data } = await transfer(
			device.controlTransferIn(
				{
					requestType: "vendor",
					recipient: "device",
					request: 0xa2,
					value,
					index: 0,
				},
				length,
			),
		);
		if (status !== "ok" || data?.byteLength !== length)
			throw new Error(
				`Read at ${value.toString(16)}: ${status}, ${data?.byteLength ?? 0} of ${length} bytes.`,
			);
		return data;
	}
	progress("Opening interface 0…");
	await device.open();
	try {
		if (!device.configuration) await device.selectConfiguration(1);
		if (device.configuration?.configurationValue !== 1)
			throw new Error("Unexpected active configuration.");
		try {
			await device.claimInterface(0);
		} catch (cause) {
			throw new Error(
				"Cannot claim USB interface 0. Stop other scope tabs or apps and check USB permissions.",
				{ cause },
			);
		}
		progress("Reading board identity…");
		const info = await read(0x1580, 71);
		function field(start: number, end: number) {
			let text = "";
			for (let i = start; i < end; i++) {
				const c = info.getUint8(i);
				if (c === 0 || c === 255) break;
				text += String.fromCharCode(c);
			}
			return text;
		}
		if (field(6, 14) !== "6000" || field(14, 20) !== "V1.00")
			throw new Error(
				"Expected a 6000 family board with PCB V1.00. Stopped before calibration reads.",
			);
		progress("Timing 20 identity reads…");
		const times: number[] = [];
		for (let n = 0; n < 20; n++) {
			const start = performance.now();
			const reply = await read(0x1580, 71);
			times.push(performance.now() - start);
			for (let i = 0; i < 71; i++)
				if (reply.getUint8(i) !== info.getUint8(i))
					throw new Error("Board information changed during the trial.");
		}
		times.sort((a, b) => a - b);
		progress("Checking calibration markers…");
		const offset = await read(0x1600, 1154);
		const gain = await read(0x1b00, 578);
		const result = {
			median: (times[9] + times[10]) / 2,
			p95: times[18],
			offset: offset.getUint16(1152, true) === 0xfbcf,
			gain: gain.getUint16(576, true) === 0xfacf,
		};
		return { result, offset, gain, info };
	} catch (error) {
		await device.close();
		throw error;
	}
}

// Scope and DDS can each hold one lease. A new lease waits for any pending close.
type Session = {
	opening: ReturnType<typeof connect>;
	users: number;
	closing?: Promise<void>;
	fpga?: Promise<void>;
};
const sessions = new WeakMap<USBDevice, Session>();

// The FPGA version request resets acquisition. Share even an in-flight check.
export function verifyOnce(device: USBDevice, check: () => Promise<void>) {
	const session = sessions.get(device);
	if (!session) return check();
	session.fpga ??= check();
	return session.fpga;
}

type Factory = { offset: DataView; gain: DataView; info: DataView };
const overrides = new WeakMap<
	USBDevice,
	(factory: Factory) => Promise<DataView>
>();
export function setZeroOverride(
	device: USBDevice,
	apply?: (factory: Factory) => Promise<DataView>,
) {
	if (apply) overrides.set(device, apply);
	else overrides.delete(device);
}
export function probe(
	device: USBDevice,
	progress: (text: string) => void,
	capture?: (offset: DataView, gain: DataView) => Promise<void>,
) {
	return factoryProbe(
		device,
		progress,
		capture &&
			(async (factory) => {
				const apply = overrides.get(device);
				await capture(
					apply ? await apply(factory) : factory.offset,
					factory.gain,
				);
			}),
	);
}

export async function factoryProbe(
	device: USBDevice,
	progress: (text: string) => void,
	capture?: (factory: Factory) => Promise<void>,
) {
	let session = sessions.get(device);
	if (session?.closing) {
		await session.closing;
		session = sessions.get(device);
	}
	if (!session) {
		session = { opening: connect(device, progress), users: 0 };
		sessions.set(device, session);
	}
	session.users++;
	try {
		const factory = await session.opening;
		const { result } = factory;
		if (capture) {
			if (!result.offset || !result.gain)
				throw new Error("Missing calibration marker. Capture refused.");
			await capture(factory);
		}
		return result;
	} finally {
		if (--session.users === 0) {
			try {
				if (device.opened) {
					session.closing = device.close();
					await session.closing;
				}
			} finally {
				sessions.delete(device);
			}
		}
	}
}

// A preamble, command and pending readback must never be split by another client.
const pending = new WeakMap<USBDevice, Promise<void>>();
export async function transaction<T>(
	device: USBDevice,
	work: () => Promise<T>,
) {
	const previous = pending.get(device);
	const gate = Promise.withResolvers<void>();
	pending.set(device, gate.promise);
	try {
		if (previous) await previous;
		return await work();
	} finally {
		if (pending.get(device) === gate.promise) pending.delete(device);
		gate.resolve();
	}
}
