import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from "quickjs-emscripten-core";
import type { SimulationModel } from "@/src/core";

// No browser objects or host callbacks are installed in the guest context.
export async function evaluateSimulation(model: SimulationModel, values: number[]) {
	const vm = await newQuickJSWASMModuleFromVariant(variant);
	const params = Object.fromEntries(model.controls.map((c, i) => [c.id, values[i]]));
	const source = 'JSON.stringify((function(p){"use strict";\n' + model.code + "\n})(" + JSON.stringify(params) + "))";
	try {
		return vm.evalCode(source, {
			memoryLimitBytes: 16 * 1024 * 1024,
			maxStackSizeBytes: 256 * 1024,
			shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 650),
		});
	} catch (error) {
		// QuickJS exceptions arrive as plain guest data.
		if (error && typeof error === "object" && "message" in error && typeof error.message === "string")
			throw new Error(
				error.message === "interrupted" ? "Simulation interrupted. Reduce the amount of work." : error.message,
			);
		throw new Error(typeof error === "string" ? error : "Simulation failed.");
	}
}
