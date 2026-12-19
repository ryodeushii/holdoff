import assert from "node:assert/strict";
import test from "node:test";
import { setupNote } from "../src/controls.ts";
import { defaults } from "../src/settings.ts";

test("the strip note names only settings without a direct control", () => {
	assert.equal(setupNote(defaults), "");
	assert.equal(
		setupNote({
			...defaults,
			pretrigger: 10,
			alternate: { source: 2, falling: true, level: 0 },
		}),
		"Alternating with CH3 · 10% pre-trigger",
	);
	// Roll has no trigger, so a stale pre-trigger choice is not in use.
	assert.equal(setupNote({ ...defaults, roll: true, pretrigger: 10 }), "");
});
