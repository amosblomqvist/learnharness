/** Serves the Vite-built SPA: hashed assets with immutable caching,
 * public/ files with validators, and index.html (never cached) with the
 * first-paint theme injected so no frame shows the wrong theme. Page routes
 * fall back to index.html; /api never does. */
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { Context } from "hono";
import { readThemeBoot, type ThemeBoot } from "../server/theme-boot.ts";

const escapeAttr = (value: string): string =>
	value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** JSON that is safe inside <script type="application/json">. */
const scriptJson = (value: unknown): string =>
	JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");

/** What the layout used to render: the theme's class + CSS variables on
 * <html> (before any script runs), and the same boot data for the client's
 * AppearanceProvider in <script id="lh-boot">. */
export function renderIndexHtml(template: string, boot: ThemeBoot = readThemeBoot()): string {
	const style = Object.entries(boot.vars)
		.map(([name, value]) => `${name}:${value}`)
		.join(";");
	const html = template.replace(
		/<html\b[^>]*>/i,
		() => `<html lang="en" class="${escapeAttr(boot.theme.mode)}" style="${escapeAttr(style)}">`,
	);
	const script = `<script id="lh-boot" type="application/json">${scriptJson({ appearance: boot.appearance ?? null, theme: boot.theme })}</script>`;
	return html.replace(/<\/head>/i, () => `\t${script}\n\t</head>`);
}

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".txt": "text/plain; charset=utf-8",
	".zip": "application/zip",
	".wasm": "application/wasm",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".pdf": "application/pdf",
};

const NO_STORE_HTML = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" };

export interface SpaOptions {
	/** Directory of the Vite build (contains index.html). */
	clientDir: string;
}

/** Whether a missing GET is a page navigation (gets index.html) rather than a
 * missing file: no file extension (or /index.html itself), not under /assets/. */
const isPageRequest = (pathname: string): boolean =>
	!pathname.startsWith("/assets/") && (pathname === "/index.html" || !path.posix.extname(pathname));

export function createSpaHandler({ clientDir }: SpaOptions) {
	const root = path.resolve(clientDir);
	let template: string | undefined;
	// Cache only a successful read, so a transient failure is not permanent.
	const readTemplate = async () => (template ??= await fs.readFile(path.join(root, "index.html"), "utf8"));

	async function serveFile(c: Context, pathname: string): Promise<Response | null> {
		let rel: string;
		try {
			rel = decodeURIComponent(pathname).replace(/^\/+/, "");
		} catch {
			return null;
		}
		if (!rel || rel.includes("\0") || rel === "index.html") return null;
		const file = path.resolve(root, rel);
		if (!file.startsWith(root + path.sep)) return null;
		const stat = await fs.stat(file).catch(() => null);
		if (!stat?.isFile()) return null;
		const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
		const headers: Record<string, string> = {
			"Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
			// Vite names everything under assets/ by content hash.
			"Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
			ETag: etag,
		};
		if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
		headers["Content-Length"] = String(stat.size);
		if (c.req.method === "HEAD") return new Response(null, { headers });
		return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers });
	}

	/** The app's notFound handler: a built file, else index.html for a page
	 * route, else the plain 404. */
	return async (c: Context): Promise<Response> => {
		const { pathname } = new URL(c.req.url);
		const method = c.req.method;
		if ((method !== "GET" && method !== "HEAD") || pathname === "/api" || pathname.startsWith("/api/")) {
			return new Response("Not Found", { status: 404 });
		}
		const file = await serveFile(c, pathname);
		if (file) return file;
		if (!isPageRequest(pathname)) return new Response("Not Found", { status: 404 });
		const body = renderIndexHtml(await readTemplate());
		return new Response(method === "HEAD" ? null : body, { headers: NO_STORE_HTML });
	};
}
