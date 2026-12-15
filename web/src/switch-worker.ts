import { type Sweep, score } from "./switch-score.ts";

self.onmessage = ({
	data: { runs, phases, policies },
}: MessageEvent<Sweep>) => {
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
