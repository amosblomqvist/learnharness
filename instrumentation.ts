/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice.
 *
 * The server's PATH is set here too: a desktop launch starts the server with
 * launchd's minimal PATH, so the learner's own tools (Homebrew's python3,
 * an npm-installed node) are missing from every child process the app
 * starts (issue #1011). */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { applyToolchainPath } = await import("./src/server/runtime-path.ts");
		applyToolchainPath();
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
