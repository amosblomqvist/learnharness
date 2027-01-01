/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		// The active workspace first: the catalog and plugins below resolve
		// their files through the config runtime, so the persisted active
		// workspace must be restored before either of them initializes.
		// Non-fatal: a failed restore leaves the default workspace active.
		try {
			const { initWorkspaces } = await import("./src/server/workspaces.ts");
			initWorkspaces();
		} catch (error) { console.error("[workspaces] Initialization failed; continuing with the default workspace:", error); }
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
