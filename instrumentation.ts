export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		// Background download of the wanted tools (TeX on first open); never awaited, never fatal.
		try {
			const { startRuntimeSetup } = await import("./src/server/runtime/setup.ts");
			startRuntimeSetup();
		} catch (error) { console.error("[runtime] Could not start setup:", error); }
	}
}
