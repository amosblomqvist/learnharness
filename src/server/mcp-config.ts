import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../../config.ts";
import { integrationSnippets, mcpHttpConfigSnippets, type McpSnippet } from "../core/mcp-config.ts";
import { apiRequestRefusal } from "./desktop-access.ts";
import {
	getMcpStatus,
	regenerateMcpToken,
	revealMcpToken,
	updateMcpSettings,
	type McpRuntimeStatus,
} from "./mcp-runtime.ts";

export interface IntegrationsPayload extends McpRuntimeStatus {
	httpSnippets: McpSnippet[];
	snippets: McpSnippet[];
	unavailable: string | null;
}

export function getMcpConfigSnippets() {
	return integrationSnippets({
		root: ROOT,
		node: process.execPath,
		desktopServer: process.env.LH_DESKTOP_SERVER === "1",
		hasScript: fs.existsSync(/* turbopackIgnore: true */ path.join(ROOT, "scripts", "lh-mcp.mjs")),
	});
}

export function buildIntegrationsPayload(status: McpRuntimeStatus = getMcpStatus()): IntegrationsPayload {
	const url = status.url ?? `http://127.0.0.1:${status.port}/mcp`;
	return {
		...status,
		httpSnippets: mcpHttpConfigSnippets(url),
		...getMcpConfigSnippets(),
	};
}

const jsonNoStore = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export function integrationsGet(request: Request): Response {
	const refusal = apiRequestRefusal(request);
	if (refusal) return jsonNoStore({ error: refusal }, 403);
	return jsonNoStore(buildIntegrationsPayload());
}

export async function integrationsPut(request: Request): Promise<Response> {
	const refusal = apiRequestRefusal(request);
	if (refusal) return jsonNoStore({ error: refusal }, 403);
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return jsonNoStore({ error: "Invalid JSON body" }, 400);
	}
	const result = await updateMcpSettings(body);
	if (!result.ok) return jsonNoStore({ error: result.error }, 400);
	return jsonNoStore(buildIntegrationsPayload(result.status));
}

export async function integrationsPost(request: Request): Promise<Response> {
	const refusal = apiRequestRefusal(request);
	if (refusal) return jsonNoStore({ error: refusal }, 403);
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return jsonNoStore({ error: "Invalid JSON body" }, 400);
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return jsonNoStore({ error: "Invalid JSON body" }, 400);
	}
	const action = (body as Record<string, unknown>).action;
	if (action === "regenerate-token") {
		try {
			const status = await regenerateMcpToken();
			return jsonNoStore(buildIntegrationsPayload(status));
		} catch (error) {
			return jsonNoStore({ error: error instanceof Error ? error.message : "Could not regenerate MCP token." }, 500);
		}
	}
	if (action === "reveal-token") {
		try {
			const token = revealMcpToken();
			if (!token) {
				return jsonNoStore({ error: "No MCP token has been generated yet. Enable the MCP server first." }, 404);
			}
			return jsonNoStore({ token });
		} catch (error) {
			return jsonNoStore({ error: error instanceof Error ? error.message : "Could not read MCP token." }, 500);
		}
	}
	return jsonNoStore({ error: "Unknown integrations action" }, 400);
}
