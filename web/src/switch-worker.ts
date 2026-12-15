import { type Sweep, score } from "./switch-score.ts";

import { shortestWindows, type TuneJob, tune } from "./switch-tune.ts";

self.onmessage = async ({
	data,
}: MessageEvent<Sweep | (TuneJob & { windows?: boolean })>) => {
	if ("reference" in data) {
		try {
			self.postMessage(
				data.windows
					? { windows: await shortestWindows(data) }
					: { tuning: await tune(data) },
			);
		} catch (error) {
			self.postMessage({ failure: String(error) });
		}
		return;
	}
	const { runs, phases, policies } = data;
	for (const policy of policies) {
		for (const run of runs) {
			try {
				self.postMessage({ result: score(run, policy, phases) });
			} catch (error) {
				self.postMessage({ slot: run.slot, policy, error: String(error) });
			}
		}
	}
	self.postMessage({ done: true });
};
