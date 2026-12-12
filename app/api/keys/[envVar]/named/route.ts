/**
 * GET /api/keys/:envVar/named — list all named keys for a provider
 * POST /api/keys/:envVar/named — create a new named key for a provider
 *
 * Body (POST): { name: string, value: string, active?: boolean }
 * Response: { keys: NamedKey[] } or { key: NamedKey }
 */
import { listNamedKeys, saveNamedKey } from "@/src/server/keys.ts";
import type { NamedKey } from "@/src/core/auth-keys.ts";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ envVar: string }> };

export async function GET(_req: Request, { params }: Params) {
	const { envVar } = await params;
	const keys = listNamedKeys(envVar);
	return Response.json({ keys });
}

export async function POST(req: Request, { params }: Params) {
	const { envVar } = await params;
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "body must be JSON" }, { status: 400 });
	}
	if (
		!body ||
		typeof body !== "object" ||
		Array.isArray(body) ||
		typeof (body as { name?: unknown; value?: unknown; active?: unknown }).name !== "string" ||
		typeof (body as { name?: unknown; value?: unknown; active?: unknown }).value !== "string"
	) {
		return Response.json({ error: "body must be {name: string, value: string, active?: boolean}" }, { status: 400 });
	}
	const { name, value, active } = body as { name: string; value: string; active?: boolean };
	try {
		const result = saveNamedKey(envVar, { id: `key_${Date.now()}`, name, value, active });
		if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
		return Response.json({ key: result.key });
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		return Response.json({ error: error.message }, { status: 500 });
	}
}
