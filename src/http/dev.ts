/** `npm run dev`: one origin for the whole app. /api goes to the Hono app
 * (route handlers load lazily, as in production); everything else goes to a
 * Vite dev server in middleware mode, with index.html rendered through the
 * same theme injection the production server uses. Every request, not only /api,
 * must pass the Host allow-list (DNS rebinding) before Vite sees it. Flags:
 * -H/--hostname, -p/--port or LH_HOST/PORT (`npm run dev -- -H 0.0.0.0`); the
 * generic HOSTNAME is never read. */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import { createServer as createVite } from "vite";
import { runServerStartup } from "../server/startup.ts";
import { browserHostAllowed } from "../server/desktop-access.ts";
import { listenArgs, loadDotEnv } from "./args.ts";
import { createApp } from "./app.ts";
import { renderIndexHtml } from "./spa.ts";

const root = path.resolve(import.meta.dirname, "../..");
loadDotEnv(root, "development");
const args = listenArgs();
const hostname = args.hostname ?? process.env.LH_HOST ?? "localhost";
const port = Number(args.port ?? process.env.PORT ?? "3000");

await runServerStartup();
const api = getRequestListener(createApp().fetch);

let vite!: Awaited<ReturnType<typeof createVite>>;
const server = http.createServer((req, res) => {
	if (!browserHostAllowed(req.headers.host ?? null)) {
		res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
		return void res.end("This host name is not allowed. Use localhost or an IP address, or add the name to LH_ALLOWED_HOSTS.");
	}
	const pathname = (req.url ?? "/").split("?")[0]!;
	if (pathname === "/api" || pathname.startsWith("/api/")) return void api(req, res);
	vite.middlewares(req, res, async () => {
		// Vite found no file: a page route. Render index.html like production.
		if (req.method !== "GET" && req.method !== "HEAD") {
			res.statusCode = 404;
			return void res.end("Not Found");
		}
		try {
			const template = await fs.readFile(path.join(root, "index.html"), "utf8");
			const html = await vite.transformIndexHtml(req.url ?? "/", renderIndexHtml(template));
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
			res.end(req.method === "HEAD" ? undefined : html);
		} catch (error) {
			vite.ssrFixStacktrace(error as Error);
			console.error(error);
			res.statusCode = 500;
			res.end("Internal Server Error");
		}
	});
});

/** Vite already admits localhost and IP literals; extra names come from the same list as the gate. */
const allowedHosts = () =>
	(process.env.LH_ALLOWED_HOSTS ?? "")
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);

vite = await createVite({
	root,
	appType: "custom",
	server: { middlewareMode: { server }, ws: { server }, allowedHosts: allowedHosts() },
});

server.listen(port, hostname, () => {
	console.log(`[lh-dev] ready on http://${hostname}:${port}`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.once(signal, () => {
		void vite.close().finally(() => process.exit(0));
		server.close();
	});
}
