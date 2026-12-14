import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-spa-data-"));
const CLIENT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-spa-client-"));
process.env.LH_DATA_DIR = DATA;
fs.mkdirSync(path.join(CLIENT, "assets"));
fs.mkdirSync(path.join(CLIENT, "fonts"));
fs.writeFileSync(
	path.join(CLIENT, "index.html"),
	`<!doctype html><html lang="en"><head><title>t</title></head><body><div id="root"></div></body></html>`,
);
fs.writeFileSync(path.join(CLIENT, "assets", "index-abc123.js"), "console.log(1)");
fs.writeFileSync(path.join(CLIENT, "fonts", "x.ttf"), "font");
fs.writeFileSync(path.join(path.dirname(CLIENT), "secret.txt"), "outside");

const { createApp } = await import("../src/http/app.ts");
after(() => {
	fs.rmSync(DATA, { recursive: true, force: true });
	fs.rmSync(CLIENT, { recursive: true, force: true });
	fs.rmSync(path.join(path.dirname(CLIENT), "secret.txt"), { force: true });
});

const app = createApp({
	spa: { clientDir: CLIENT },
	routes: [{ pattern: "/api/ping", load: async () => ({ GET: () => Response.json({ ok: true }) }) }],
});
const get = (p: string, headers: Record<string, string> = {}) => app.request(`http://localhost${p}`, { headers });

describe("SPA serving", () => {
	it("serves hashed assets immutable", async () => {
		const res = await get("/assets/index-abc123.js");
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
		assert.match(res.headers.get("content-type")!, /javascript/);
		assert.equal(await res.text(), "console.log(1)");
	});

	it("serves other public files revalidated, with a 304 on a matching ETag", async () => {
		const res = await get("/fonts/x.ttf");
		assert.equal(res.headers.get("cache-control"), "no-cache");
		const etag = res.headers.get("etag")!;
		assert.equal((await get("/fonts/x.ttf", { "if-none-match": etag })).status, 304);
	});

	it("answers every page route with index.html, never cached, theme injected", async () => {
		for (const route of ["/", "/chat/new", "/chat/chat_1?prompt=hi", "/plugins/a/b", "/settings"]) {
			const res = await get(route);
			assert.equal(res.status, 200, route);
			assert.equal(res.headers.get("cache-control"), "no-cache");
			const body = await res.text();
			assert.match(body, /<html lang="en" class="dark" style="--background:#141414/);
			assert.match(body, /id="lh-boot"/);
			assert.match(body, /id="root"/);
		}
	});

	it("never falls back for /api, missing assets or other missing files", async () => {
		assert.equal((await get("/api/ping")).status, 200);
		assert.equal((await get("/api/nope", { accept: "text/html" })).status, 404);
		assert.equal((await get("/api")).status, 404);
		assert.equal((await get("/assets/missing.js")).status, 404);
		assert.equal((await get("/missing.png")).status, 404);
		assert.equal((await app.request("http://localhost/chat/new", { method: "POST" })).status, 404);
	});

	it("does not serve files outside the client dir", async () => {
		const res = await get(`/..%2Fsecret.txt`);
		assert.notEqual(await res.text(), "outside");
		assert.equal((await get("/index.html")).headers.get("content-type"), "text/html; charset=utf-8");
	});
});

describe("server flags", () => {
	it("reads -H/-p in both spellings and ignores the rest", async () => {
		const { listenArgs } = await import("../src/http/args.ts");
		assert.deepEqual(listenArgs(["-H", "0.0.0.0", "-p", "3001"]), { hostname: "0.0.0.0", port: "3001" });
		assert.deepEqual(listenArgs(["--port=4000", "--hostname", "::1", "--other"]), { hostname: "::1", port: "4000" });
		assert.deepEqual(listenArgs([]), { hostname: undefined, port: undefined });
	});

	it("loads .env files in Next's order, earlier files and the real env winning", async () => {
		const { loadDotEnv } = await import("../src/http/args.ts");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-env-"));
		const keys = ["LH_T_A", "LH_T_B", "LH_T_C", "LH_T_D"];
		try {
			fs.writeFileSync(path.join(dir, ".env.development.local"), "LH_T_A=devlocal\n");
			fs.writeFileSync(path.join(dir, ".env.local"), "LH_T_A=local\nLH_T_B=local\n");
			fs.writeFileSync(path.join(dir, ".env.development"), "LH_T_B=dev\nLH_T_C=dev\n");
			fs.writeFileSync(path.join(dir, ".env"), "LH_T_C=base\nLH_T_D=base\n");
			process.env.LH_T_D = "real";
			loadDotEnv(dir, "development", { NODE_ENV: "development" });
			assert.deepEqual(
				keys.map((key) => process.env[key]),
				["devlocal", "local", "dev", "real"],
			);
		} finally {
			for (const key of keys) delete process.env[key];
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
