import assert from "node:assert/strict";
import test from "node:test";
import { RecordingStatus, recordingFailure } from "../src/recording-status.ts";

test("storage exhaustion points at committed frames, not received frames or a USB fault", () => {
	const full = new DOMException("Disk failed", "QuotaExceededError");
	assert.match(
		recordingFailure(full, 0),
		/Storage is full.*No frames were committed/,
	);
	assert.match(recordingFailure(full, 1), /1 committed frame\. Open History/);
	assert.match(
		recordingFailure(Error("File unavailable"), 2),
		/File unavailable.*2 committed frames/,
	);
	assert.match(recordingFailure(full), /Check History/);
});
test("one frame has no host interval and a slow write is separate from the longest host gap", () => {
	const status = new RecordingStatus();
	assert.equal(status.summary(), "");
	status.observe(1200, 1010.2);
	assert.doesNotMatch(status.summary(), /interval/);
	status.observe(2300, 0.2);
	status.observe(4400, 0.1);
	status.observe(4410, 2);
	assert.match(status.summary(), /write 1010.2 ms.*USB interval 2100.0 ms/);
});
