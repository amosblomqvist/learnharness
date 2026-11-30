/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		// Background download of the wanted tools (TeX on first open); never awaited, never fatal.
		try {
			const { startRuntimeSetup } = await import("./src/server/runtime/setup.ts");
			startRuntimeSetup();
		} catch (error) { console.error("[runtime] Could not start setup:", error); }
	}
}
