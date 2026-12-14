import { evaluateSimulation } from "./simulation-engine";
import { parseSimulationOutput, type SimulationSnapshot } from "@/src/core";

self.onmessage = async ({ data }: MessageEvent<SimulationSnapshot>) => {
	try {
		const raw = await evaluateSimulation(data.model, data.values);
		self.postMessage({ output: parseSimulationOutput(raw, data.model.columns.length) });
	} catch (error) {
		self.postMessage({ error: String(error).slice(0, 300) });
	}
};
