import { modelCatalog, refreshConnectionCatalog, refreshModelCatalog, syncChatGPTCatalogAfterRefresh } from "@/src/server";
import type { ModelCatalogRefreshOutcome, ModelCatalogRefreshResponse } from "@/src/core";

const headers = { "Cache-Control": "no-store" };

/**
 * The model picker's data (model-control wave): pi-ai's configured-provider
 * catalog as client-safe DTOs — id/name/cost/context/modality plus each
 * model's supported thinking levels. Reads bundled and locally saved
 * metadata; the existing connection catalogs still refresh independently.
 */
export async function GET() {
	await refreshConnectionCatalog();
	return Response.json(modelCatalog(), { headers });
}

/** Only this explicit action may contact pi.dev. The API Proxy guards it. */
export async function POST() {
	let outcome: ModelCatalogRefreshOutcome;
	try { outcome = await refreshModelCatalog(); }
	catch { return Response.json({ error: "Model catalog refresh failed" }, { status: 502, headers }); }
	if (await syncChatGPTCatalogAfterRefresh() && outcome === "unchanged") outcome = "updated";
	return Response.json({ outcome, catalog: modelCatalog() } satisfies ModelCatalogRefreshResponse, { headers });
}
