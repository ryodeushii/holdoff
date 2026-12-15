import assert from "node:assert/strict";
import test from "node:test";
import { DeliveryStats } from "../src/delivery.ts";

test("partial last window keeps the true last frame and cumulative skips", () => {
	const report = new DeliveryStats();
	for (let i = 1; i <= 100; i++) report.observe(i * 40, 20, i === 50);
	assert.match(report.finish(), /Frames 1–100\s+·/);
	for (let i = 1; i <= 3; i++) report.observe(4000 + i * 50, 10 * i, i === 1);
	assert.match(
		report.finish(),
		/Frames 101–103\s+·\s+20.0 fps · p50\s+20.0 \/ p95\s+30.0 ms ·\s+2 display skips/,
	);
});
test("short runs report the median of both central latencies", () => {
	const report = new DeliveryStats();
	assert.equal(report.finish(), "");
	report.observe(10, 10, false);
	report.observe(60, 40, false);
	assert.match(
		report.finish(),
		/Frames 1–2\s+·\s+33.3 fps · p50\s+25.0 \/ p95\s+40.0 ms/,
	);
});
