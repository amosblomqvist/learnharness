import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, it } from "node:test";
import { SEARCH_ENGINES, type SearchEngineId } from "../src/core/search.ts";

// Real settings/auth composition with fake keys and an injected transport only.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-search-expansion-"));
process.env.LH_DATA_DIR = path.join(dir, "data");
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
delete process.env.DEEPSEEK_API_KEY;
delete process.env.ZAI_API_KEY;
for (const { envVar } of SEARCH_ENGINES) delete process.env[envVar];
const { saveKey, deleteKey, keyStatuses } = await import("../src/server/keys.ts");
const { writeSettings, readSettings } = await import("../src/store/settings.ts");
const { searchStatus, searchProvider } = await import("../src/server/search.ts");
const realFetch = globalThis.fetch;

beforeEach(() => {
	globalThis.fetch = async () => { throw new Error("unexpected external request"); };
	deleteKey("DEEPSEEK_API_KEY");
	deleteKey("ZAI_API_KEY");
	for (const { envVar } of SEARCH_ENGINES) deleteKey(envVar);
	writeSettings({ version: 1 });
});
after(() => {
	globalThis.fetch = realFetch;
	delete process.env.DEEPSEEK_API_KEY;
	delete process.env.ZAI_API_KEY;
	for (const { envVar } of SEARCH_ENGINES) delete process.env[envVar];
	fs.rmSync(dir, { recursive: true, force: true });
});

const engines = [
	{ id: "exa", envVar: "EXA_API_KEY", url: "https://api.exa.ai/search", header: "x-api-key", prefix: "", payload: { results: [] } },
	{ id: "firecrawl", envVar: "FIRECRAWL_API_KEY", url: "https://api.firecrawl.dev/v2/search", header: "authorization", prefix: "Bearer ", payload: { success: true, data: { web: [] } } },
	{ id: "ollama", envVar: "OLLAMA_API_KEY", url: "https://ollama.com/api/web_search", header: "authorization", prefix: "Bearer ", payload: { results: [] } },
	{ id: "deepseek-search", envVar: "DEEPSEEK_SEARCH_API_KEY", url: "https://api.deepseek.com/v1/tools/search", header: "authorization", prefix: "Bearer ", payload: { results: [] } },
	{ id: "zai-search", envVar: "ZAI_SEARCH_API_KEY", url: "https://api.z.ai/api/paas/v4/web_search", header: "authorization", prefix: "Bearer ", payload: { search_result: [] } },
] as const;

for (const { id, envVar, url, header, prefix, payload } of engines) {
	it(`${id}: saving, rotating, env override, pinning and deleting use the live shared composition`, async () => {
		const fake = id === "firecrawl" ? "fc-fake-key-1234567890" : `${id}-fake-key-1234567890`;
		assert.equal(searchStatus().available, false);
		assert.equal(saveKey(envVar, fake).ok, true);
		assert.equal(keyStatuses().find((row) => row.id === envVar)?.present, true);
		assert.equal(searchStatus().engine, id, "key alone activates Automatic search");
		let expectedKey = fake;
		let calls = 0;
		globalThis.fetch = async (input, init) => {
			calls++;
			assert.equal(String(input), url);
			assert.equal((init?.headers as Record<string, string>)[header], `${prefix}${expectedKey}`);
			return Response.json(payload);
		};
		const search = async () => {
			assert.equal(searchProvider()?.id, id);
			assert.deepEqual(await searchProvider()!.search("evidence", 1), []);
			assert.ok(!JSON.stringify(searchStatus()).includes(fake), "status never carries key material");
		};
		await search();
		expectedKey = `${fake}-rotated`;
		assert.equal(saveKey(envVar, expectedKey).ok, true);
		await search();
		process.env[envVar] = expectedKey = `${fake}-environment`;
		await search();
		delete process.env[envVar];
		expectedKey = `${fake}-rotated`;
		await search();
		writeSettings({ version: 1, agent: { search: { engine: id } } });
		assert.equal(readSettings()?.agent?.search?.engine, id);
		assert.match(searchStatus().reason, /chosen/);
		assert.equal(saveKey("TAVILY_API_KEY", "tvly-fake-key-1234567890").ok, true);
		await search();
		deleteKey(envVar);
		assert.equal(searchStatus().available, false, "a missing explicit pin never falls back to keyed Tavily");
		assert.equal(searchProvider(), null);
		assert.ok(searchStatus().reason.includes(envVar));
		assert.equal(keyStatuses().find((row) => row.id === envVar)?.present, false);
		writeSettings({ version: 1 });
		assert.equal(searchStatus().engine, "tavily", "clearing the pin restores Automatic selection");
		assert.equal(calls, 5);
	});
}

it("all seven saved keys follow the approved Automatic order as keys are removed", () => {
	for (const { id, envVar } of SEARCH_ENGINES) {
		const fake = id === "tavily" ? "tvly-fake-key-1234567890" : id === "firecrawl" ? "fc-fake-key-1234567890" : `${id}-fake-key-1234567890`;
		assert.equal(saveKey(envVar, fake).ok, true);
	}
	for (const { id, envVar } of SEARCH_ENGINES) {
		assert.equal(searchStatus().engine, id);
		assert.equal(searchProvider()?.id, id);
		deleteKey(envVar);
	}
	assert.equal(searchStatus().available, false);
	assert.equal(searchProvider(), null);
});

it("a configured later engine does not become a network-error fallback", async () => {
	assert.equal(saveKey("EXA_API_KEY", "exa-fake-key-1234567890").ok, true);
	assert.equal(saveKey("OLLAMA_API_KEY", "ollama-fake-key-1234567890").ok, true);
	const urls: string[] = [];
	globalThis.fetch = async (input) => { urls.push(String(input)); return new Response("quota", { status: 429 }); };
	assert.equal(searchStatus().engine, "exa" satisfies SearchEngineId);
	await assert.rejects(searchProvider()!.search("q", 5), /Exa search API 429/);
	assert.deepEqual(urls, ["https://api.exa.ai/search"]);
});

it("DeepSeek model credentials never activate search or reach the search service", async () => {
	const { createWebTools } = await import("../src/agent/tools/web.ts");
	const { GET } = await import("../app/api/search/route.ts");
	const { keyValue } = await import("../src/server/keys.ts");
	const model = "DEEPSEEK_API_KEY";
	const search = "DEEPSEEK_SEARCH_API_KEY";
	assert.ok(saveKey(model, "fake-model-credential").ok);
	assert.equal(searchStatus().available, false);
	assert.equal(searchProvider(), null);
	assert.ok(saveKey(search, "fake-search-credential").ok);
	writeSettings({ version: 1, agent: { search: { engine: "deepseek-search" } } });
	assert.deepEqual(await (await GET()).json(), {
		available: true, engine: "deepseek-search", reason: "search engine: deepseek-search (chosen)",
	});
	const hit = { title: "Example", url: "https://example.org/", snippet: "Result" };
	let calls = 0;
	globalThis.fetch = async (url, init) => {
		calls++;
		assert.equal(String(url), "https://api.deepseek.com/v1/tools/search");
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fake-search-credential");
		return Response.json({ results: [hit] });
	};
	const out = await createWebTools(searchProvider).web_search!.execute!("call", { query: "example" });
	assert.deepEqual(out.details, [hit]);
	assert.equal(calls, 1);
	deleteKey(search);
	assert.equal(keyValue(model), "fake-model-credential");
	assert.equal(searchProvider(), null);
	assert.ok(saveKey(search, "fake-search-credential").ok);
	deleteKey(model);
	assert.equal(searchProvider()?.id, "deepseek-search");
});

it("the dedicated environment key opts into search without a saved key", async () => {
	process.env.DEEPSEEK_API_KEY = "fake-env-model-key";
	try {
		assert.equal(searchProvider(), null);
		process.env.DEEPSEEK_SEARCH_API_KEY = "fake-env-search-key";
		globalThis.fetch = async (url, init) => {
			assert.equal(String(url), "https://api.deepseek.com/v1/tools/search");
			assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fake-env-search-key");
			return Response.json({ results: [] });
		};
		assert.equal(searchStatus().engine, "deepseek-search");
		assert.deepEqual(await searchProvider()!.search("example", 1), []);
		delete process.env.DEEPSEEK_SEARCH_API_KEY;
		assert.equal(searchProvider(), null, "search did not copy either key into storage");
	} finally {
		delete process.env.DEEPSEEK_SEARCH_API_KEY;
		delete process.env.DEEPSEEK_API_KEY;
	}
});

it("Z.AI model credentials never activate search or reach the search service", async () => {
	const { createWebTools } = await import("../src/agent/tools/web.ts");
	const { keyValue } = await import("../src/server/keys.ts");
	const model = "ZAI_API_KEY";
	const search = "ZAI_SEARCH_API_KEY";
	assert.ok(saveKey(model, "fake-model-credential").ok);
	assert.equal(searchStatus().available, false);
	assert.equal(searchProvider(), null);
	assert.ok(saveKey(search, "fake-search-credential").ok);
	assert.equal(searchStatus().engine, "zai-search");
	const hit = { title: "Example", url: "https://example.org/", snippet: "Result" };
	let calls = 0;
	globalThis.fetch = async (url, init) => {
		calls++;
		assert.equal(String(url), "https://api.z.ai/api/paas/v4/web_search");
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fake-search-credential");
		return Response.json({ search_result: [{ title: hit.title, link: hit.url, content: hit.snippet }] });
	};
	const out = await createWebTools(searchProvider).web_search!.execute!("call", { query: "example" });
	assert.deepEqual(out.details, [hit]);
	assert.equal(calls, 1);
	deleteKey(search);
	assert.equal(keyValue(model), "fake-model-credential");
	assert.equal(searchProvider(), null);
});

for (const guard of ["Stop", "tool deadline"] as const) {
	it(`web_search releases a stalled response on ${guard}`, { timeout: 1_000 }, async () => {
		const { createWebTools } = await import("../src/agent/tools/web.ts");
		const { toolTimeoutMs } = await import("../src/agent/tool-execute.ts");
		assert.ok(saveKey("DEEPSEEK_SEARCH_API_KEY", "fake-search-credential").ok);
		const { web_search } = createWebTools(searchProvider);
		const secret = "fake-cancellation-reason";
		const expected = "web_search failed: DeepSeek search API request cancelled or timed out";
		let calls = 0;
		let cancelled = false;
		const reading = Promise.withResolvers<void>();
		globalThis.fetch = async (_url, init) => {
			calls++;
			const signal = init?.signal;
			assert.ok(signal && !signal.aborted);
			return new Response(new ReadableStream({
				pull() { reading.resolve(); },
				cancel() {
					assert.ok(signal.aborted);
					cancelled = true;
				},
			}, { highWaterMark: 0 }));
		};
		const previousTimeout = toolTimeoutMs.current;
		try {
			if (guard === "tool deadline") toolTimeoutMs.current = 50;
			const stopped = AbortSignal.abort(new Error(secret));
			assert.equal((await web_search!.execute!("stopped", { query: "example" }, stopped)).details, expected);
			assert.equal(calls, 0, "an already-stopped search never dispatches");
			const stop = new AbortController();
			const result = web_search!.execute!("pending", { query: "example" }, stop.signal);
			if (guard === "Stop") {
				await reading.promise;
				stop.abort(new Error(secret));
			}
			assert.equal((await result).details, expected);
			assert.equal(calls, 1);
			assert.equal(cancelled, true);
		} finally {
			toolTimeoutMs.current = previousTimeout;
		}
	});
}
