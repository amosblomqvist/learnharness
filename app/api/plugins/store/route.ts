import { getStoreCatalog, getStorePluginReadme, pluginStoreErrorStatus } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
	try {
		const { searchParams } = new URL(request.url);
		if (searchParams.get("readme") === "1") {
			const sourceUrl = searchParams.get("sourceUrl")?.trim() ?? "";
			const pluginId = searchParams.get("pluginId")?.trim() ?? "";
			if (!sourceUrl || !pluginId) {
				return json({ error: "sourceUrl and pluginId are required" }, 400);
			}
			const result = await getStorePluginReadme({ sourceUrl, pluginId });
			return json(result);
		}
		const refresh = searchParams.get("refresh") === "1";
		const catalog = await getStoreCatalog({ refresh });
		return json(catalog);
	} catch (error) {
		const { status, message } = pluginStoreErrorStatus(error);
		return json({ error: message }, status);
	}
}
