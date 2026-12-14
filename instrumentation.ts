/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const { recoverPendingSyncRestore, getSyncEngine } = await import("./src/server/sync/engine.ts");
		const { setRestoreBlocked, setRestoreSwapping } = await import("./src/core/restore-gate.ts");
		try {
			await recoverPendingSyncRestore();
		} catch (error) {
			setRestoreBlocked(true);
			setRestoreSwapping(true);
			console.error("[sync] Pending restore recovery failed; keeping restore gates closed and skipping plugin/sync startup:", error);
			throw error;
		}
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { migrateTeacherOverridesToStyle } = await import("./src/server/teaching-styles.ts");
		try { migrateTeacherOverridesToStyle(); }
		catch (error) { console.error("[styles] Teacher override migration failed:", error); }
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		try { void getSyncEngine().start(); }
		catch (error) { console.error("[sync] SyncEngine startup failed:", error); }
	}
}
