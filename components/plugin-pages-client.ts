/** Best-effort calls for the one-entry-per-plugin sidebar page. Failures are non-fatal and never thrown. */
export async function ensurePluginPage(pluginId: string, viewId: string, title: string): Promise<void> {
	const trimmed = title.trim();
	const safeTitle = trimmed.length > 0 && trimmed.length <= 200 ? trimmed : pluginId;
	try {
		const res = await fetch("/api/plugin-pages", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ pluginId, viewId, title: safeTitle }),
		});
		if (!res.ok) console.warn(`Could not create the sidebar page for plugin "${pluginId}" (HTTP ${res.status}).`);
	} catch (err) {
		console.warn(`Could not create the sidebar page for plugin "${pluginId}".`, err);
	}
}

const syncState = new Map<string, { latest: number; tail: Promise<void> }>();

/** Update the plugin's existing entry to the viewed page. Never creates an entry. Calls are serialized per plugin and superseded or stale ones are skipped, so the last page wins. */
export function syncPluginPageView(pluginId: string, viewId: string, isStale: () => boolean): Promise<void> {
	const state = syncState.get(pluginId) ?? { latest: 0, tail: Promise.resolve() };
	syncState.set(pluginId, state);
	const mine = ++state.latest;
	const run = async () => {
		if (mine !== state.latest || isStale()) return;
		try {
			await fetch("/api/plugin-pages", {
				method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pluginId, viewId }),
			});
		} catch { /* non-fatal */ }
	};
	const next = state.tail.then(run);
	state.tail = next;
	return next;
}
