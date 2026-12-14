/** Once-per-process server initialization, shared by Next's instrumentation
 * hook and the Hono server entry. Plugins use the documented per-server
 * initialization hook. A plugin failure must not prevent access to existing
 * learning data or teaching/practice. */
export async function runServerStartup(): Promise<void> {
	const { initializeModelCatalog } = await import("./remote-model-catalog.ts");
	initializeModelCatalog();
	const { initializePlugins } = await import("./plugins.ts");
	try {
		await initializePlugins();
	} catch (error) {
		console.error("[plugins] Initialization failed; plugin management will report the error:", error);
	}
}
