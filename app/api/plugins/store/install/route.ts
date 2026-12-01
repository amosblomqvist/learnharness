import { PLUGIN_ID_PATTERN } from "@/src/core";
import { installStorePlugin, pluginStoreErrorStatus } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: "Expected a JSON object" }, 400);
	}

	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return json({ error: "Expected a JSON object" }, 400);
	}

	const { sourceUrl, pluginId } = body as Record<string, unknown>;
	if (typeof sourceUrl !== "string" || !sourceUrl.trim()) {
		return json({ error: "sourceUrl is required" }, 400);
	}
	if (typeof pluginId !== "string" || !PLUGIN_ID_PATTERN.test(pluginId)) {
		return json({ error: "Invalid pluginId" }, 400);
	}

	try {
		const result = await installStorePlugin({ sourceUrl: sourceUrl.trim(), pluginId }, { signal: request.signal });
		return json(result);
	} catch (error) {
		const { status, message } = pluginStoreErrorStatus(error);
		return json({ error: message }, status);
	}
}
