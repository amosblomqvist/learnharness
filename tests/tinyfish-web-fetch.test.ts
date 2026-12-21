import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createWebTools } from "../src/agent/tools/web.ts";
import { BlockedAddressError, safeFetchOverride } from "../src/agent/tools/safe-fetch.ts";
import { tinyfishFetchProvider } from "../src/server/web-fetch.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
	safeFetchOverride.current = undefined;
	globalThis.fetch = originalFetch;
});

function toolText(result: unknown): string {
	const r = result as { content?: Array<{ type: string; text?: string }> };
	return r.content?.map((c) => c.text ?? "").join("") ?? String(result);
}

const LONG_ARTICLE = `<!doctype html><html><head><title>Sample Article</title></head><body><article><h1>Sample Article</h1><p>${"Readable static HTML content explaining a concept clearly. ".repeat(8)}</p></article></body></html>`;
const JS_SHELL = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
const LONG_MARKDOWN = `# Rendered Page\n\n${"Clean markdown extracted from a JavaScript-rendered page. ".repeat(8).trim()}`;

describe("tinyfishFetchProvider", () => {
	it("posts { urls, format: 'markdown' } with X-API-Key and returns final_url + text", async () => {
		let seenUrl = "";
		let seenMethod = "";
		let seenHeaders: Record<string, string> = {};
		let seenBody = "";
		const provider = tinyfishFetchProvider("tf-test-key-123456", async (input, init) => {
			seenUrl = input;
			seenMethod = init.method ?? "";
			seenHeaders = Object.fromEntries(new Headers(init.headers).entries());
			seenBody = String(init.body ?? "");
			return Response.json({
				results: [{
					url: "https://example.com/start",
					final_url: "https://example.com/final",
					text: LONG_MARKDOWN,
					format: "markdown",
				}],
				errors: [],
			});
		});

		const out = await provider.fetch("https://example.com/start");
		assert.equal(provider.id, "tinyfish");
		assert.equal(seenUrl, "https://api.fetch.tinyfish.ai");
		assert.equal(seenMethod, "POST");
		assert.equal(seenHeaders["x-api-key"], "tf-test-key-123456");
		assert.equal(seenHeaders["content-type"], "application/json");
		assert.deepEqual(JSON.parse(seenBody), { urls: ["https://example.com/start"], format: "markdown" });
		assert.deepEqual(out, { url: "https://example.com/final", markdown: LONG_MARKDOWN });
	});

	it("falls back to item.url or requested url when final_url is absent", async () => {
		const provider = tinyfishFetchProvider("tf-test-key-123456", async () =>
			Response.json({ results: [{ text: "Short markdown body" }], errors: [] }),
		);
		const out = await provider.fetch("https://example.com/page");
		assert.equal(out.url, "https://example.com/page");
		assert.equal(out.markdown, "Short markdown body");
	});

	it("surfaces item-level errors from errors[]", async () => {
		const provider = tinyfishFetchProvider("tf-test-key-123456", async () =>
			Response.json({ results: [], errors: [{ url: "https://example.com", error: "blocked by target" }] }),
		);
		await assert.rejects(() => provider.fetch("https://example.com"), /TinyFish fetch failed: blocked by target/);
	});

	it("throws clean errors on non-2xx responses without echoing raw non-JSON bodies", async () => {
		const jsonErr = tinyfishFetchProvider("tf-test-key-123456", async () =>
			Response.json({ error: "invalid api key" }, { status: 401 }),
		);
		await assert.rejects(() => jsonErr.fetch("https://example.com"), /TinyFish fetch API 401: invalid api key/);

		const htmlErr = tinyfishFetchProvider("tf-test-key-123456", async () =>
			new Response("<html>secret upstream trace</html>", { status: 502, headers: { "content-type": "text/html" } }),
		);
		await assert.rejects(
			() => htmlErr.fetch("https://example.com"),
			(err: Error) => {
				assert.match(err.message, /TinyFish fetch API 502/);
				assert.doesNotMatch(err.message, /secret upstream trace/);
				return true;
			},
		);
	});

	it("throws on invalid JSON and empty results", async () => {
		const badJson = tinyfishFetchProvider("tf-test-key-123456", async () =>
			new Response("not-json", { status: 200 }),
		);
		await assert.rejects(() => badJson.fetch("https://example.com"), /invalid response/);

		const empty = tinyfishFetchProvider("tf-test-key-123456", async () =>
			Response.json({ results: [{ url: "https://example.com", text: "   " }], errors: [] }),
		);
		await assert.rejects(() => empty.fetch("https://example.com"), /no readable content/);
	});
});

describe("web_fetch fallback behavior", () => {
	it("uses Readability for static HTML and never calls TinyFish or Jina", async () => {
		let fallbackCalls = 0;
		let jinaCalls = 0;
		safeFetchOverride.current = async () =>
			new Response(LONG_ARTICLE, { status: 200, headers: { "content-type": "text/html" } });
		globalThis.fetch = async (url) => {
			if (String(url).includes("r.jina.ai")) jinaCalls++;
			throw new Error(`unexpected fetch: ${String(url)}`);
		};
		const tools = createWebTools(() => null, () => ({
			id: "tinyfish",
			fetch: async () => {
				fallbackCalls++;
				return { url: "https://example.com", markdown: LONG_MARKDOWN };
			},
		}));
		const out = toolText(await tools.web_fetch!.execute("call-1", { url: "https://example.com/article" }));
		assert.match(out, /Readable static HTML content/);
		assert.equal(fallbackCalls, 0);
		assert.equal(jinaCalls, 0);
	});

	it("uses TinyFish instead of Jina when Readability fails and TinyFish is configured", async () => {
		let jinaCalls = 0;
		let tinyfishCalls = 0;
		safeFetchOverride.current = async () =>
			new Response(JS_SHELL, { status: 200, headers: { "content-type": "text/html" } });
		globalThis.fetch = async (url) => {
			if (String(url).includes("r.jina.ai")) jinaCalls++;
			throw new Error(`unexpected fetch: ${String(url)}`);
		};
		const tools = createWebTools(() => null, () => ({
			id: "tinyfish",
			fetch: async (target) => {
				tinyfishCalls++;
				assert.equal(target, "https://example.com/app");
				return { url: "https://example.com/app-final", markdown: LONG_MARKDOWN };
			},
		}));
		const out = toolText(await tools.web_fetch!.execute("call-2", { url: "https://example.com/app" }));
		assert.equal(tinyfishCalls, 1);
		assert.equal(jinaCalls, 0);
		assert.match(out, /^Source: https:\/\/example\.com\/app-final \(TinyFish\)/);
		assert.match(out, /Clean markdown extracted/);
	});

	it("does NOT fall back to Jina when TinyFish fails", async () => {
		let jinaCalls = 0;
		safeFetchOverride.current = async () =>
			new Response(JS_SHELL, { status: 200, headers: { "content-type": "text/html" } });
		globalThis.fetch = async (url) => {
			if (String(url).includes("r.jina.ai")) jinaCalls++;
			return new Response(`Markdown Content:\n${LONG_MARKDOWN}`, { status: 200 });
		};
		const tools = createWebTools(() => null, () => ({
			id: "tinyfish",
			fetch: async () => {
				throw new Error("TinyFish fetch API 429: rate limit");
			},
		}));
		const out = toolText(await tools.web_fetch!.execute("call-3", { url: "https://example.com/app" }));
		assert.equal(jinaCalls, 0);
		assert.match(out, /web_fetch failed for https:\/\/example\.com\/app: TinyFish fetch API 429: rate limit/);
	});

	it("keeps the keyless Jina Reader fallback when no fallback provider is configured", async () => {
		let jinaCalls = 0;
		safeFetchOverride.current = async () =>
			new Response(JS_SHELL, { status: 200, headers: { "content-type": "text/html" } });
		globalThis.fetch = async (url) => {
			assert.equal(String(url), "https://r.jina.ai/https://example.com/app");
			jinaCalls++;
			return new Response(`Markdown Content:\n${LONG_MARKDOWN}`, { status: 200 });
		};
		const tools = createWebTools(() => null, () => null);
		const out = toolText(await tools.web_fetch!.execute("call-4", { url: "https://example.com/app" }));
		assert.equal(jinaCalls, 1);
		assert.match(out, /Clean markdown extracted/);
	});

	it("never calls TinyFish or Jina when safeFetch blocks a private/loopback address", async () => {
		let tinyfishCalls = 0;
		let jinaCalls = 0;
		safeFetchOverride.current = async () => {
			throw new BlockedAddressError("refusing to connect to a private or local address (127.0.0.1)");
		};
		globalThis.fetch = async (url) => {
			if (String(url).includes("r.jina.ai")) jinaCalls++;
			throw new Error(`unexpected fetch: ${String(url)}`);
		};
		const tools = createWebTools(() => null, () => ({
			id: "tinyfish",
			fetch: async () => {
				tinyfishCalls++;
				return { url: "http://127.0.0.1/", markdown: LONG_MARKDOWN };
			},
		}));
		const out = toolText(await tools.web_fetch!.execute("call-5", { url: "http://127.0.0.1:9999/secret" }));
		assert.equal(tinyfishCalls, 0);
		assert.equal(jinaCalls, 0);
		assert.match(out, /private or local address/i);
	});
});
