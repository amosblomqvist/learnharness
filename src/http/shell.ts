/** The SPA half of the server, for the desktop shell's own front listener
 * (electron/front.cjs): the window loads index.html and the client bundle
 * from disk while the server child still boots. Same files, headers and
 * first-paint theme as the server's own SPA handler. scripts/server-bundle.mjs
 * bundles it as shell.mjs beside server.mjs; the importer sets LH_DATA_DIR
 * first, because config.ts reads it at import. */
import path from "node:path";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { ROOT } from "../../config.ts";
import { browserHostAllowed } from "../server/desktop-access.ts";
import { createSpaHandler } from "./spa.ts";

const app = new Hono();
// Every page request passes the Host allow-list (DNS rebinding), as in src/http/dev.ts.
app.use(async (c, next) => {
	if (!browserHostAllowed(c.req.header("host") ?? null)) return c.text("This host name is not allowed.", 403);
	await next();
});
app.notFound(createSpaHandler({ clientDir: path.join(ROOT, "dist-client") }));

/** A node:http request listener; /api requests get the plain 404. It leaves
 * the host process's global Request and Response alone. */
export const serveSpa = getRequestListener(app.fetch, { overrideGlobalObjects: false });
