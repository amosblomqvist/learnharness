import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { createApp } from "../src/http/app.ts";
import { compareSpecificity, extractParams, toHonoPath } from "../src/http/params.ts";
import { routes, type RouteEntry } from "../src/http/routes.ts";

const root = path.resolve(import.meta.dirname, "..");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function routeFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? routeFiles(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : [],
	);
}
const patternOf = (file: string) => "/" + path.relative(path.join(root, "app"), path.dirname(file)).split(path.sep).join("/");

test("route table mounts every app/api route file exactly once", () => {
	const files = routeFiles(path.join(root, "app", "api"))
		.map(patternOf)
		.sort();
	const table = routes.map((r) => r.pattern).sort();
	assert.equal(files.length, 49);
	assert.deepEqual(table, files, "a route.ts exists without a table entry (or the reverse)");
	assert.equal(new Set(table).size, table.length);
});

test("each table entry loads its own file and exports only HTTP methods", async () => {
	for (const file of routeFiles(path.join(root, "app", "api"))) {
		const entry = routes.find((r) => r.pattern === patternOf(file));
		assert(entry, file);
		const mod = await import(pathToFileURL(file).href);
		assert.equal(await entry.load(), mod, `${entry.pattern} loads a different module`);
		const methods = METHODS.filter((m) => typeof mod[m] === "function");
		assert(methods.length > 0, `${file} exports no HTTP method`);
		for (const key of Object.keys(mod)) {
			if (/^[A-Z]+$/.test(key)) assert(METHODS.includes(key), `${file} exports unmounted method ${key}`);
		}
	}
});

test("every exported method of every route file is dispatched with its params", async () => {
	for (const file of routeFiles(path.join(root, "app", "api"))) {
		const pattern = patternOf(file);
		const real = await import(pathToFileURL(file).href);
		const methods = METHODS.filter((m) => typeof real[m] === "function");
		const calls: string[] = [];
		const stub: Record<string, unknown> = {};
		for (const m of methods) {
			stub[m] = async (_req: Request, ctx: { params: Promise<unknown> }) => {
				calls.push(`${m} ${JSON.stringify(await ctx.params)}`);
				return new Response("ok");
			};
		}
		const entry: RouteEntry = { pattern, load: async () => stub };
		const app = createApp({ routes: [entry], env: () => ({}) });
		const concrete = pattern.replace(/\[\.\.\.(\w+)\]/g, "a/b%20c").replace(/\[(\w+)\]/g, "x1");
		for (const m of methods) {
			const res = await app.request(`http://127.0.0.1${concrete}`, { method: m });
			assert.equal(res.status, 200, `${m} ${pattern}`);
		}
		assert.equal(calls.length, methods.length, pattern);
		const expected = /\[\.\.\.(\w+)\]/.exec(pattern);
		if (expected) assert(calls[0]!.includes('["a","b c"]'), calls[0]);
	}
});

test("methods a route does not export follow Next: HEAD via GET, OPTIONS 204, else 405", async () => {
	const entry: RouteEntry = {
		pattern: "/api/probe",
		load: async () => ({ GET: () => Response.json({ a: 1 }, { headers: { "x-t": "1" } }) }),
	};
	const app = createApp({ routes: [entry], env: () => ({}) });
	const head = await app.request("http://127.0.0.1/api/probe", { method: "HEAD" });
	assert.equal(head.status, 200);
	assert.equal(head.headers.get("x-t"), "1");
	assert.equal(await head.text(), "");
	const options = await app.request("http://127.0.0.1/api/probe", { method: "OPTIONS" });
	assert.equal(options.status, 204);
	assert.equal(options.headers.get("allow"), "GET, HEAD, OPTIONS");
	const post = await app.request("http://127.0.0.1/api/probe", { method: "POST" });
	assert.equal(post.status, 405);
	assert.equal((await app.request("http://127.0.0.1/nope")).status, 404);
});

test("a static route lacking a method does not fall through to its dynamic sibling", async () => {
	const staticEntry: RouteEntry = { pattern: "/api/s/prompts", load: async () => ({ GET: () => new Response("static") }) };
	const dynamic: RouteEntry = {
		pattern: "/api/s/[section]",
		load: async () => ({ GET: () => new Response("dyn"), PUT: () => new Response("dyn-put") }),
	};
	for (const order of [
		[staticEntry, dynamic],
		[dynamic, staticEntry],
	]) {
		const app = createApp({ routes: order, env: () => ({}) });
		assert.equal(await (await app.request("http://127.0.0.1/api/s/prompts")).text(), "static");
		assert.equal((await app.request("http://127.0.0.1/api/s/prompts", { method: "PUT" })).status, 405);
		assert.equal(await (await app.request("http://127.0.0.1/api/s/other", { method: "PUT" })).text(), "dyn-put");
	}
});

test("params adapter: single, catch-all, decoding and rejection", () => {
	assert.equal(toHonoPath("/api/plugins/[id]/assets/[...file]"), "/api/plugins/:id/assets/:file{.+}");
	assert.deepEqual(extractParams("/api/chats/[id]", "/api/chats/abc"), { id: "abc" });
	assert.deepEqual(extractParams("/api/chats/[id]", "/api/chats/a%2Fb"), { id: "a/b" });
	assert.deepEqual(extractParams("/api/plugins/[id]/assets/[...file]", "/api/plugins/p/assets/dist/a%20b.js"), {
		id: "p",
		file: ["dist", "a b.js"],
	});
	assert.deepEqual(extractParams("/api/graph", "/api/graph"), {});
	assert.equal(extractParams("/api/chats/[id]", "/api/chats/"), undefined);
	assert.equal(extractParams("/api/chats/[id]", "/api/chats/a/b"), undefined);
	assert.equal(extractParams("/api/x/[...f]", "/api/x"), undefined);
	assert.equal(extractParams("/api/chats/[id]", "/api/chats/%E0%A4%A"), undefined);
	assert(compareSpecificity("/api/settings/prompts", "/api/settings/[section]") < 0);
	assert(compareSpecificity("/api/p/[id]", "/api/p/[...rest]") < 0);
});

test("a malformed percent-escape in a dynamic segment is a 400, not a handler call", async () => {
	let called = false;
	const entry: RouteEntry = {
		pattern: "/api/c/[id]",
		load: async () => ({
			GET: () => {
				called = true;
				return new Response("x");
			},
		}),
	};
	const res = await createApp({ routes: [entry], env: () => ({}) }).request("http://127.0.0.1/api/c/%E0%A4%A");
	assert.equal(res.status, 400);
	assert.equal(called, false);
});
