/** The documented per-server initialization hook. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		// Data left by the removed plugin system goes away once; never fatal.
		try {
			const { removeOldPluginData } = await import("./src/server/old-plugin-data.ts");
			removeOldPluginData();
		} catch (error) { console.error("[startup] Old plugin data cleanup failed:", error); }
		// Background download of the wanted tools (TeX on first open); never awaited, never fatal.
		try {
			const { startRuntimeSetup } = await import("./src/server/runtime/setup.ts");
			startRuntimeSetup();
		} catch (error) { console.error("[runtime] Could not start setup:", error); }
	}
}
