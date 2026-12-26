import { antigravityInstallationResponse, modelCatalogHttp, readSettingsRecord, refreshConnectionCatalog, refreshModelCatalog } from "@/src/server";
import type { ModelCatalogHttpRefreshResponse } from "@/src/core";

const headers = { "Cache-Control": "no-store" };

/**
 * The model picker's data (model-control wave): pi-ai's configured-provider
 * catalog as client-safe DTOs — id/name/cost/context/modality plus each
 * model's supported thinking levels. Reads bundled and locally saved
 * metadata; the existing connection catalogs still refresh independently.
 */
export async function GET() {
	// This response already refreshes its catalog readers. Still publish connection
	// status/authority changes, but don't invalidate the read that requested them.
	await refreshConnectionCatalog(undefined, { notifyCatalogReaders: false });
	return Response.json(modelCatalogHttp(), { headers });
}

/** Only this explicit action may contact pi.dev. The API Proxy guards it. */
export async function POST() {
	let outcome;
	try { outcome = await refreshModelCatalog(); }
	catch { return Response.json({ error: "Model catalog refresh failed" }, { status: 502, headers }); }
	if (readSettingsRecord()?.antigravity?.enabled === true) {
		// Force-refresh Antigravity via the server barrel; offline/failed CLI
		// probes stay scoped to Antigravity status and never fail POST /api/models.
		await antigravityInstallationResponse(new Request("http://localhost/api/antigravity", {
			headers: { "x-learnharness-antigravity": "1" },
		})).catch(() => {});
	}
	return Response.json({ outcome, catalog: modelCatalogHttp() } satisfies ModelCatalogHttpRefreshResponse, { headers });
}
