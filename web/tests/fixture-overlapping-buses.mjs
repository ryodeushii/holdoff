export function overlappingBusesFixture() {
	const length = 640;
	const rx = new Float64Array(length).fill(5);
	const scl = new Float64Array(length).fill(1.8);
	const sda = new Float64Array(length).fill(1.8);
	for (const [start, byte] of [
		[40, 0xa5],
		[350, 0x3c],
	]) {
		rx.fill(0, start, start + 20);
		for (let bit = 0; bit < 8; ++bit) {
			const offset = start + (bit + 1) * 20;
			rx.fill(byte & (1 << bit) ? 5 : 0, offset, offset + 20);
		}
	}

	let at = 60;
	function hold(clock, line, count) {
		scl.fill(clock, at, at + count);
		sda.fill(line, at, at + count);
		at += count;
	}
	function sendByte(byte, nack) {
		for (let bit = 7; bit >= -1; --bit) {
			const line = (bit < 0 ? nack : byte & (1 << bit)) ? 1.8 : 0;
			// Change SDA after SCL falls, then hold through the rising edge.
			hold(0, sda[at - 1], 3);
			hold(0, line, 3);
			hold(1.8, line, 6);
		}
	}
	hold(1.8, 0, 6); // START
	sendByte(0xa0, false);
	sendByte(0x37, true); // Write data NACK
	hold(0, 1.8, 3);
	hold(1.8, 1.8, 3);
	hold(1.8, 0, 6); // Repeated START
	sendByte(0xa1, false);
	sendByte(0x5c, true); // Read-ending NACK
	hold(0, 1.8, 3);
	hold(0, 0, 3);
	hold(1.8, 0, 3); // STOP when SDA returns high

	return {
		frame: {
			name: "Overlapping UART and I²C",
			channels: [1, 2, 3],
			values: [rx, scl, sda],
			us: 0.5,
			triggered: null,
			ranges: [2, 0.5, 0.5],
		},
		decoders: [
			{
				mode: "uart",
				filter: "",
				settings: { uart: "CH1", baud: "100000", uartThreshold: "2.5" },
			},
			{
				mode: "i2c",
				filter: "",
				settings: { scl: "CH2", sda: "CH3", i2cThreshold: "0.9" },
			},
		],
	};
}
