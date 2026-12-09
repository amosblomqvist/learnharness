/**
 * PUT /api/keys/:envVar/named/:keyId — rename or update a named key
 * DELETE /api/keys/:envVar/named/:keyId — delete a named key
 * PATCH /api/keys/:envVar/named/:keyId — set active ({active: true}) or rename ({name: string})
 *
 * PUT body: { name: string, value: string }
 * PATCH body: { active: true }  OR  { name: string }
 */
import { deleteNamedKey, saveNamedKey, setActiveNamedKey } from "@/src/server/keys.ts";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ envVar: string; keyId: string }> };

export async function PUT(req: Request, { params }: Params) {
	const { envVar, keyId } = await params;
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
		typeof (body as { name?: unknown; value?: unknown }).name !== "string" ||
		typeof (body as { name?: unknown; value?: unknown }).value !== "string"
	) {
		return Response.json({ error: "body must be {name: string, value: string}" }, { status: 400 });
	}
	const { name, value } = body as { name: string; value: string };
	try {
		const result = saveNamedKey(envVar, { id: keyId, name, value });
		if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
		return Response.json({ key: result.key });
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		return Response.json({ error: error.message }, { status: 500 });
	}
}

export async function DELETE(_req: Request, { params }: Params) {
	const { envVar, keyId } = await params;
	try {
		const result = deleteNamedKey(envVar, keyId);
		if (!result.ok) return Response.json({ error: result.error }, { status: 404 });
		return Response.json({ ok: true });
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		return Response.json({ error: error.message }, { status: 500 });
	}
}

export async function PATCH(req: Request, { params }: Params) {
	const { envVar, keyId } = await params;
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "body must be JSON" }, { status: 400 });
	}

	// Set active: { active: true }
	if (body && typeof body === "object" && !Array.isArray(body) && (body as { active?: unknown }).active === true) {
		try {
			const result = setActiveNamedKey(envVar, keyId);
			if (!result.ok) return Response.json({ error: result.error }, { status: 404 });
			return Response.json({ ok: true });
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			return Response.json({ error: error.message }, { status: 500 });
		}
	}

	// Rename: { name: string }
	if (
		body &&
		typeof body === "object" &&
		!Array.isArray(body) &&
		typeof (body as { name?: unknown }).name === "string" &&
		Object.keys(body).length === 1
	) {
		const { name } = body as { name: string };
		// Fetch current key to preserve value
		const keys = (await import("@/src/server/keys.ts")).listNamedKeys(envVar);
		const existing = keys.find((k) => k.id === keyId);
		if (!existing) return Response.json({ error: "key not found" }, { status: 404 });
		try {
			const result = saveNamedKey(envVar, { id: keyId, name, value: existing.value, active: existing.active });
			if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
			return Response.json({ key: result.key });
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			return Response.json({ error: error.message }, { status: 500 });
		}
	}

	return Response.json({ error: "unsupported PATCH body" }, { status: 400 });
}
