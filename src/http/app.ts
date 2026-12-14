import { Hono } from "hono";
import { apiAccessGate } from "./access.ts";
import { compareSpecificity, extractParams, toHonoPath } from "./params.ts";
import { type Method, routes as defaultRoutes, type RouteEntry } from "./routes.ts";
import { createSpaHandler, type SpaOptions } from "./spa.ts";

const METHODS: readonly Method[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export interface AppOptions {
	routes?: readonly RouteEntry[];
	env?: () => Record<string, string | undefined>;
	/** Serve the built client (assets + index.html fallback for page routes). */
	spa?: SpaOptions;
}

/** Next's behaviour for a method the route file does not export: HEAD runs
 * GET without a body, OPTIONS answers 204 with Allow, anything else is 405. */
async function dispatch(entry: RouteEntry, request: Request): Promise<Response> {
	const handlers = await entry.load();
	const method = request.method.toUpperCase();
	const exported = METHODS.filter((m) => typeof handlers[m] === "function");
	const allow = [...new Set([...exported, ...(exported.includes("GET") ? ["HEAD"] : []), "OPTIONS"])].join(", ");
	let handler = handlers[method as Method];
	if (!handler && method === "HEAD") handler = handlers.GET;
	if (!handler) {
		return method === "OPTIONS"
			? new Response(null, { status: 204, headers: { Allow: allow } })
			: new Response(null, { status: 405, headers: { Allow: allow } });
	}
	// Hono matches a trailing slash (strict: false); Next redirected it. Serve it.
	const params = extractParams(entry.pattern, new URL(request.url).pathname.replace(/(.)\/$/, "$1"));
	if (!params) return new Response("Bad Request", { status: 400 });
	const response = await handler(request, { params: Promise.resolve(params) });
	if (method === "HEAD" && handlers.HEAD === undefined) {
		void response.body?.cancel();
		return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
	}
	return response;
}

export function createApp(options: AppOptions = {}): Hono {
	const app = new Hono({ strict: false });
	app.use("*", apiAccessGate(options.env));
	const ordered = [...(options.routes ?? defaultRoutes)].sort((a, b) => compareSpecificity(a.pattern, b.pattern));
	for (const entry of ordered) app.all(toHonoPath(entry.pattern), (c) => dispatch(entry, c.req.raw));
	app.onError((error) => {
		console.error("[http] unhandled route error:", error);
		return new Response("Internal Server Error", { status: 500 });
	});
	app.notFound(options.spa ? createSpaHandler(options.spa) : () => new Response("Not Found", { status: 404 }));
	return app;
}
