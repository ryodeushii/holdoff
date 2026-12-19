import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Plain Node has no Vite env, so substitute the flag a VITE_HOSTED=1 build produces.
registerHooks({
	load(url, context, next) {
		return url.endsWith("/src/scope-writes.ts")
			? {
					format: "module",
					source: "export const scopeWrites = false;",
					shortCircuit: true,
				}
			: next(url, context);
	},
});
const { offsetTransaction } = await import("../src/offset-store.ts");

test("hosted build refuses EEPROM writes before touching USB", async () => {
	const touched = [];
	const device = new Proxy(
		{},
		{
			get(_, key) {
				touched.push(key);
				return () => assert.fail(`USB ${String(key)}`);
			},
		},
	);
	const table = new DataView(new ArrayBuffer(8));
	await assert.rejects(
		offsetTransaction(
			device,
			{ info: table, offset: table, gain: table },
			new AbortController().signal,
			{ kind: "restore" },
			new Uint8Array(1732),
			{ getItem: () => null, setItem() {} },
			{ review: {}, phrase: "", progress() {} },
		),
		/not available on the hosted page/,
	);
	assert.deepEqual(touched, []);
});
