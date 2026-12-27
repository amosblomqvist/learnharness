/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const logTiming = process.env.NODE_ENV !== "test";
		const origin = performance.now();
		const mark = (label: string) => {
			if (logTiming) console.log(`[startup] ${label} (+${Math.round(performance.now() - origin)}ms)`);
		};
		mark("instrumentation start");
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		mark("model-catalog ready");
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		mark("plugins ready");
		mark("instrumentation done");
	}
}
