/**
 * Standalone Context7 documentation search (2026-12-20): the server adapter
 * (wire shape per context7.com/api/v3/search docs, verified 2026-12-20), the
 * researcher's dedicated context7_docs tool, and its researcher-only
 * composition/prompt.
 *
 * No network: every adapter test injects a stub fetch; the researcher loop
 * uses a faux engine.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { context7Provider } from "../src/server/context7.ts";
import { createContext7Tools } from "../src/agent/tools/context7.ts";
import { jobTools } from "../src/agent/tools/jobs.ts";
import { effectivePromptSegments } from "../src/agent/prompt-segments.ts";
import { runResearcherAgent } from "../src/agent/subagents/researcher.ts";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { Context7Hit, Context7Provider } from "../src/core/context7.ts";

function stubFetch(canned: unknown, expect: (url: string, init: RequestInit) => void) {
	return async (url: string, init: RequestInit): Promise<Response> => {
		expect(url, init);
		return new Response(JSON.stringify(canned), { status: 200 });
	};
}

describe("context7Provider (wire shape per context7.com/api/v3/search docs)", () => {
	it("GETs with query + type=json, Bearer auth when keyed, and maps ranked code/info snippets", async () => {
		const provider = context7Provider("ctx7sk-fake-key-123456", stubFetch({
			codeSnippets: [
				{ codeTitle: "useState", pageTitle: "useState Hook", codeId: "https://react.dev/reference/react/useState", codeDescription: "State hook\r\n  docs", rank: 3 },
				{ codeTitle: "bad", codeId: "javascript:alert(1)", codeDescription: "drop", rank: 1 },
			],
			infoSnippets: [
				{ pageId: "https://react.dev/learn", breadcrumb: "Learn > State", content: "Info snippet", rank: 2 },
				{ libraryId: "/websites/react_dev_ref", pageId: "https://react.dev/reference/react", content: "x".repeat(600), rank: 0 },
			],
		}, (url, init) => {
			const parsed = new URL(url);
			assert.equal(parsed.origin + parsed.pathname, "https://context7.com/api/v3/search");
			assert.equal(parsed.searchParams.get("query"), "test query");
			assert.equal(parsed.searchParams.get("type"), "json");
			assert.equal(init.method ?? "GET", "GET");
			const headers = init.headers as Record<string, string>;
			assert.equal(headers.authorization, "Bearer ctx7sk-fake-key-123456");
			assert.equal(headers.accept, "application/json");
			assert.ok(init.signal);
		}));
		assert.deepEqual(await provider.search("test query", 10), [
			{ title: "/websites/react_dev_ref", url: "https://react.dev/reference/react", snippet: "x".repeat(500) },
			{ title: "Learn > State", url: "https://react.dev/learn", snippet: "Info snippet" },
			{ title: "useState", url: "https://react.dev/reference/react/useState", snippet: "State hook docs" },
		]);
	});

	it("omits authorization keylessly and bounds hits by the requested count", async () => {
		const rows = Array.from({ length: 4 }, (_, i) => ({ pageId: `https://example.org/${i}`, breadcrumb: `T${i}`, content: `C${i}`, rank: i + 1 }));
		const provider = context7Provider(null, stubFetch({ infoSnippets: rows }, (_url, init) => {
			const headers = init.headers as Record<string, string>;
			assert.equal(headers.authorization, undefined);
			assert.equal(headers.accept, "application/json");
		}));
		assert.deepEqual((await provider.search("q", 2)).map((hit) => hit.url), ["https://example.org/0", "https://example.org/1"]);
	});

	it("clamps result counts to 1..20 (non-finite uses the 5-hit default)", async () => {
		const rows = Array.from({ length: 30 }, (_, i) => ({ pageId: `https://example.org/${i}`, breadcrumb: `T${i}`, content: "", rank: i }));
		const provider = context7Provider(undefined, stubFetch({ infoSnippets: rows }, () => {}));
		for (const [count, expected] of [[0, 1], [200, 20], [2.8, 2], [NaN, 5]] as const) {
			assert.equal((await provider.search("q", count)).length, expected);
		}
	});

	it("treats 404 no_documentation_found as an empty result", async () => {
		let calls = 0;
		const provider = context7Provider(undefined, async () => {
			calls++;
			return new Response(JSON.stringify({ error: "no_documentation_found", message: "No docs" }), { status: 404 });
		});
		assert.deepEqual(await provider.search("q", 5), []);
		assert.equal(calls, 1);
	});

	it("only treats no_documentation_found as empty (other 404 errors surface)", async () => {
		const provider = context7Provider(null, async () => new Response(
			JSON.stringify({ error: "invalid_library_id", message: "Unknown library" }), { status: 404 },
		));
		await assert.rejects(provider.search("q", 5), /Context7 search API 404: Unknown library/);
	});

	it("surfaces API error messages without retrying", async () => {
		for (const [status, body, pattern] of [
			[429, { error: "rate_limit_exceeded", message: "Rate limit exceeded; retry later." }, /Context7 search API 429: Rate limit exceeded/],
			[503, { error: "search_failed", message: "Search failed" }, /Context7 search API 503: Search failed/],
			[401, { error: "invalid_api_key", message: "Bad key" }, /Context7 search API 401: Bad key/],
		] as const) {
			let calls = 0;
			const provider = context7Provider("ctx7sk-fake-key-123456", async () => {
				calls++;
				return new Response(JSON.stringify(body), { status });
			});
			await assert.rejects(provider.search("q", 5), pattern);
			assert.equal(calls, 1);
		}
	});

	it("rejects malformed JSON and envelopes without echoing bodies", async () => {
		for (const invalid of ["invalid fake-secret-123456", "null", "[]", "{}", "{\"codeSnippets\":null,\"infoSnippets\":\"x\"}"]) {
			const provider = context7Provider("fake-secret-123456", async () => new Response(invalid));
			await assert.rejects(provider.search("q", 5), { message: "Context7 search API returned an invalid response" });
		}
	});
});

describe("context7_docs tool (researcher-only standalone docs tool)", () => {
	it("null provider returns the honest unavailable string, never throws", async () => {
		const { context7_docs } = createContext7Tools(() => null);
		assert.ok(context7_docs, "context7_docs is exposed without a provider");
		const out = await context7_docs!.execute!("c1", { query: "React docs" });
		const missing = "context7_docs is not available: no Context7 provider is configured. " +
			"Continue with web_search and web_fetch, and note the missing documentation lookup if it matters.";
		assert.equal(out.details, missing);
		assert.deepEqual(out.content, [{ type: "text", text: missing }]);
		assert.notEqual(out.isError, true, "missing docs provider remains recoverable text");
	});

	it("returns provider hits and passes query + count (default 5)", async () => {
		const seen: Array<{ query: string; count: number }> = [];
		const hits: Context7Hit[] = [{ title: "useState", url: "https://react.dev/reference/react/useState", snippet: "State hook" }];
		const provider: Context7Provider = {
			async search(query, count) {
				seen.push({ query, count });
				return hits;
			},
		};
		const { context7_docs } = createContext7Tools(() => provider);
		const first = await context7_docs!.execute!("c1", { query: "React useState" });
		assert.deepEqual(seen, [{ query: "React useState", count: 5 }]);
		assert.deepEqual(first.details, hits);
		if (first.isError) assert.fail("successful docs search should not be an error");
		const second = await context7_docs!.execute!("c2", { query: "React useEffect", count: 2 });
		assert.deepEqual(seen[1], { query: "React useEffect", count: 2 });
		assert.deepEqual(second.details, hits);
	});

	it("provider errors surface as recoverable error strings, never thrown", async () => {
		const provider: Context7Provider = {
			async search() {
				throw new Error("Context7 search API 429: Rate limit exceeded");
			},
		};
		const { context7_docs } = createContext7Tools(() => provider);
		const out = await context7_docs!.execute!("c1", { query: "q" });
		assert.match(String(out.details), /context7_docs failed: Context7 search API 429: Rate limit exceeded/);
		if (out.isError) assert.fail("recoverable tool failure should not be a native error");
	});

	it("the resolution is fresh per call and the schema advertises query/count bounds", async () => {
		let provider: Context7Provider | null = null;
		const { context7_docs } = createContext7Tools(() => provider);
		const missing = await context7_docs!.execute!("c1", { query: "q" });
		assert.match(String(missing.details), /not available/);
		provider = { async search() { return []; } };
		const live = await context7_docs!.execute!("c2", { query: "q" });
		assert.deepEqual(live.details, []);
		const schema = context7_docs!.parameters as { properties?: Record<string, { minimum?: number; maximum?: number }> };
		assert.equal(schema.properties?.count?.minimum, 1);
		assert.equal(schema.properties?.count?.maximum, 10);
	});
});

describe("researcher-only composition and prompt guidance", () => {
	it("gives the researcher context7_docs alongside web_search/web_fetch and guides docs lookups", async () => {
		const faux = createFauxCore({});
		faux.setResponses([(context) => {
			const system = context.messages.find((m) => m.role === "system");
			assert.ok(system && system.role === "system");
			assert.equal(typeof system.content, "string");
			const prompt = system.content as string;
			assert.match(prompt, /context7_docs/);
			assert.ok(system.toolsAdded?.some((t) => t.name === "context7_docs"));
			assert.ok(system.toolsAdded?.some((t) => t.name === "web_search"));
			assert.ok(system.toolsAdded?.some((t) => t.name === "web_fetch"));
			return fauxAssistantMessage([fauxText("Tools verified; no model behavior inferred.")]);
		}]);
		assert.equal(await runResearcherAgent("Check the tools only", {
			engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		}), "Tools verified; no model behavior inferred.");
	});
});

describe("teacher source-grounded research guidance", () => {
	it("tells the teacher to ground teaching in real sources and route Context7 requests through research", () => {
		const jobs = effectivePromptSegments("teacher", {}).find((segment) => segment.path === "teacher/40-jobs.md");
		assert.ok(jobs, "teacher 40-jobs.md prompt segment exists");
		assert.match(jobs.sourceText, /ground your teaching in real sources/i);
		assert.match(jobs.sourceText, /Context7 official documentation search/i);
		assert.match(jobs.sourceText, /dispatch research naming the library\/tool and topic/i);
		assert.match(jobs.sourceText, /do not reply that you lack a Context7 tool/i);
		assert.match(jobs.sourceText, /Cite the brief's sources/i);
	});

	it("advertises Context7 official docs search and tool/topic guidance in the research tool description", () => {
		const tools = jobTools({ chatId: "c1", jobStore: {} as never, spawn: () => {} });
		const description = String(tools.research?.description ?? "");
		assert.match(description, /Context7 official documentation search/i);
		assert.match(description, /library\/tool name and the topic/i);
	});
});
