import type { Transient } from "./transient.ts";

export type SwitchTrace = {
	id: string;
	values: Float64Array;
	us: number;
	review: "pending" | "accepted" | "excluded";
	probe?: number;
	trigger?: number;
	clipped?: boolean;
	triggered?: boolean;
	voltsPerCode?: number;
};
export type SwitchRun = {
	maker: string;
	model: string;
	specimen: string;
	run: string;
	method: string;
	switchType: string;
	supplyV: number | null;
	pullupOhms: number | null;
	channel: number;
	activeLow: boolean;
	traces: SwitchTrace[];
};
export type Thresholds = {
	low: number;
	high: number;
	holdUs: number;
	activeLow: boolean;
};
type Confirmed = Transient & { settled: number; confirmed: number };
export type Trial = {
	trace: SwitchTrace;
	edges: number[];
	press: Confirmed;
	release: Confirmed;
};
export type Policy = {
	kind: "lockout" | "deferred" | "asymmetric" | "consecutive" | "integrator";
	hz: number;
	press: number;
	release: number;
};
export type Step = {
	us: number;
	pressed: boolean;
	output: boolean;
	state: number;
};
export type Outcome = {
	missedPress: boolean;
	missedRelease: boolean;
	extraPress: number;
	extraRelease: number;
	wrongFinal: boolean;
	pressUs?: number;
	releaseUs?: number;
	unresolved?: string;
};
