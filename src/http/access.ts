import type { MiddlewareHandler } from "hono";
import { apiRequestRefusal } from "../server/desktop-access.ts";

/** The proxy.ts policy as Hono middleware: every method on every /api path,
 * SSE and the streamed plugin-document route included. (Next exempted that
 * route from Proxy only to avoid its truncated body clone; it re-checks in its
 * handler, and Hono has no such clone, so the gate simply covers it.) The
 * policy itself is apiRequestRefusal; env is read per request. */
export function apiAccessGate(env: () => Record<string, string | undefined> = () => process.env): MiddlewareHandler {
	return async (c, next) => {
		const path = c.req.path;
		if (path === "/api" || path.startsWith("/api/")) {
			const refusal = apiRequestRefusal(c.req.raw, env());
			if (refusal) return Response.json({ error: refusal }, { status: 403, headers: { "Cache-Control": "no-store" } });
		}
		await next();
	};
}
