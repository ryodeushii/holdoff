const bitsOf = (value, width) =>
	Array.from(
		{ length: width },
		(_, index) => (value >>> (width - index - 1)) & 1,
	);

export function canFixture(frames, period = 10) {
	const wire = Array(12).fill(1);
	for (const { id, extended, data, fault, idle = 0 } of frames) {
		wire.push(...Array(idle).fill(1));
		const body = extended
			? [0, ...bitsOf(id >>> 18, 11), 1, 1, ...bitsOf(id, 18), 0, 0, 0]
			: [0, ...bitsOf(id, 11), 0, 0, 0];
		body.push(...bitsOf(data.length, 4));
		for (const byte of data) body.push(...bitsOf(byte, 8));

		let crc = 0;
		for (const bit of body) {
			const feedback = ((crc >>> 14) & 1) ^ bit;
			crc = ((crc << 1) & 0x7fff) ^ (feedback ? 0x4599 : 0);
		}
		body.push(...bitsOf(fault === "crc" ? crc ^ 1 : crc, 15));

		let previous = -1;
		let streak = 0;
		for (const bit of body) {
			wire.push(bit);
			streak = bit === previous ? streak + 1 : 1;
			previous = bit;
			if (streak === 5) {
				previous ^= 1;
				wire.push(previous);
				streak = 1;
			}
		}
		wire.push(1, fault === "no-ack" ? 1 : 0, ...Array(11).fill(1));
	}
	const samples = new Float64Array(Math.round(wire.length * period));
	for (let i = 0; i < wire.length; ++i)
		samples.fill(wire[i], Math.round(i * period), Math.round((i + 1) * period));
	return samples;
}
