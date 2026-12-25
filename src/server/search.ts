/**
 * The search engines' server composition (search port + model slots wave,
 * 2026-09-20): search adapters behind the core port
 * (core/search.ts) + the live-engine resolution the settings UI and the
 * agent-layer tool both read.
 *
 * Owner decisions (2026-09-20) baked in:
 *  - NO default engine: an engine is live iff its key is present (auth
 *    store or env — env wins, keyed via server/keys.ts keyValue).
 *  - Setting a key is ALL the user does — auto-detection: explicit
 *    agent.search.engine pins the preference (when several keys are
 *    present the order is Tavily → Brave → Exa → Firecrawl → Ollama → DeepSeek Search);
 *    without a pin, the first keyed engine wins.
 *  - An explicit choice does NOT silently fall back to another engine:
 *    engine pinned but its key missing = honestly unavailable (reason
 *    says so) — no guessing what the user meant.
 *  - OpenAI Search has no key of its own: it runs on the researcher's
 *    OpenAI model (API key or ChatGPT plan) and only when explicitly chosen.
 *
 * The adapters are injected dependencies (fetch-shaped) so the agent-layer
 * tool depends on the PORT only and tests never touch the network.
 */

import { SEARCH_ENGINES, type EngineReadiness, type SearchEngineId, type SearchHit, type SearchProvider, type SearchStatus } from "../core/search.ts";
import { openAIWebSearch } from "../agent/openai-web-search.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { keyValue, providerKeyPresent } from "./keys.ts";
import { effectiveSettings } from "./stores.ts";

/** The wire-callable shape the adapters close over (tests inject a stub). */
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Tavily: POST https://api.tavily.com/search — Bearer auth in the
 *  Authorization header (the current documented scheme; the legacy
 *  api_key-in-body form is retired), query + max_results (0–20) in the
 *  JSON body. VERIFIED against docs.tavily.com's OpenAPI, 2026-09-20:
 *  response {results: [{title, url, content, score, …}]}, errors
 *  {detail: {error}}. */
export function tavilyProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "tavily",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.tavily.com/search", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify({ query, max_results: Math.min(count, 20) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				// Their error body is {detail: {error: "…"}} — surface the
				// message when present, else the raw slice.
				let detail = body.slice(0, 200);
				try {
					const parsed = JSON.parse(body) as { detail?: { error?: string } };
					if (parsed.detail?.error) detail = parsed.detail.error.slice(0, 200);
				} catch {
					/* keep the raw slice */
				}
				throw new Error(`Tavily search API ${resp.status}: ${detail}`);
			}
			const data = (await resp.json()) as {
				results?: Array<{ title?: string; url?: string; content?: string }>;
			};
			return (data.results ?? [])
				.filter((r) => typeof r.url === "string" && r.url)
				.map((r) => ({
					title: r.title ?? r.url ?? "",
					url: r.url ?? "",
					snippet: (r.content ?? "").replace(/\n/g, " ").slice(0, 500),
				}));
		},
	};
}

/** Brave: GET https://api.search.brave.com/res/v1/web/search with the
 *  key in the X-Subscription-Token header. VERIFIED against Brave's
 *  dashboard docs, 2026-09-20: count max 20; response
 *  {web: {results: [{title, url, description, …}]}}. */
export function braveProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "brave",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = new URL("https://api.search.brave.com/res/v1/web/search");
			url.searchParams.set("q", query);
			url.searchParams.set("count", String(Math.min(count, 20)));
			const resp = await fetchFn(url.toString(), {
				headers: {
					accept: "application/json",
					"x-subscription-token": apiKey,
				},
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				throw new Error(`Brave search API ${resp.status}: ${body.slice(0, 200)}`);
			}
			const data = (await resp.json()) as {
				web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
			};
			return (data.web?.results ?? [])
				.filter((r) => typeof r.url === "string" && r.url)
				.map((r) => ({
					title: r.title ?? r.url ?? "",
					url: r.url ?? "",
					snippet: (r.description ?? "").replace(/\n/g, " ").slice(0, 500),
				}));
		},
	};
}

/** Invalid JSON must not echo provider response bodies into tool results. */
async function searchJson(response: Response, label: string): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		throw new Error(`${label} search API returned an invalid response`);
	}
}

/** Exa's Search API returns highlights when requested. Its result snippets
 * are normalized to the same bounded, provider-neutral shape as the other
 * adapters. Do not expose error bodies, which may contain credentials. */
export function exaProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "exa",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.exa.ai/search", {
				method: "POST",
				headers: { "content-type": "application/json", "x-api-key": apiKey },
				body: JSON.stringify({ query, type: "auto", numResults: Math.min(100, Math.max(1, Math.floor(count))), contents: { highlights: true } }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Exa search API ${resp.status}`);
			const data = await searchJson(resp, "Exa");
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("Exa search API returned an invalid response");
			}
			return (data as { results: unknown[] }).results.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; highlights?: unknown; text?: unknown };
				if (typeof row.url !== "string" || !row.url.trim()) return [];
				try {
					const protocol = new URL(row.url).protocol;
					if (protocol !== "http:" && protocol !== "https:") return [];
				} catch { return []; }
				const highlights = Array.isArray(row.highlights) ? row.highlights.filter((v): v is string => typeof v === "string").join(" ") : "";
				const snippet = highlights || (typeof row.text === "string" ? row.text : "");
				return [{ title: typeof row.title === "string" && row.title ? row.title : row.url, url: row.url, snippet: snippet.replace(/\s+/g, " ").trim().slice(0, 500) }];
			});
		},
	};
}

/** Firecrawl's v2 search API: no scrapeOptions, so web_fetch still owns
 *  page bodies. Wire shape checked against the official 2026-11-03 snapshot;
 *  live account access and pricing are not inferred from configuration. */
export function firecrawlProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "firecrawl",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.firecrawl.dev/v2/search", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify({ query, limit: Math.min(100, Math.max(1, Math.floor(count))) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Firecrawl search API ${resp.status}`);
			const data = await searchJson(resp, "Firecrawl");
			if (!data || typeof data !== "object" || (data as { success?: unknown }).success !== true) {
				throw new Error("Firecrawl search API returned an invalid response");
			}
			const payload = (data as { data?: unknown }).data;
			if (!payload || typeof payload !== "object" || !Array.isArray((payload as { web?: unknown }).web)) {
				throw new Error("Firecrawl search API returned an invalid response");
			}
			return (payload as { web: unknown[] }).web.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; description?: unknown };
				return searchHit(row.title, row.url, row.description);
			});
		},
	};
}

/** Hosted search only, adapted from chiranjivsethi's PR #81 (a216fa8).
 *  No local model URL, model registration, or provider-backed page fetch. */
export function ollamaProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "ollama",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://ollama.com/api/web_search", {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
				body: JSON.stringify({ query, max_results: Math.min(10, Math.max(1, Math.floor(count))) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Ollama search API ${resp.status}`);
			const data = await searchJson(resp, "Ollama");
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("Ollama search API returned an invalid response");
			}
			return (data as { results: unknown[] }).results.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; content?: unknown };
				return searchHit(row.title, row.url, row.content);
			});
		},
	};
}

const DEEPSEEK_RESPONSE_BYTES = 1024 * 1024;
const DEEPSEEK_MAX_RESULTS = 50;
const DEEPSEEK_MAX_URL_CHARS = 2048;
const DEEPSEEK_MAX_TITLE_CHARS = 500;

class DeepSeekResponseLimitError extends Error {}

/** Bound the decoded stream before parsing; Content-Length may be absent or
 * refer to compressed bytes. Cancellation also releases a pending read. */
async function readDeepSeekJson(response: Response, signal: AbortSignal): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new SyntaxError("Missing search response body");
	const cancel = () => { void reader.cancel().catch(() => undefined); };
	const decoder = new TextDecoder();
	let bytes = 0;
	let text = "";
	signal.addEventListener("abort", cancel, { once: true });
	try {
		signal.throwIfAborted();
		for (;;) {
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > DEEPSEEK_RESPONSE_BYTES) throw new DeepSeekResponseLimitError();
			text += decoder.decode(value, { stream: true });
		}
		return JSON.parse(text + decoder.decode());
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
}

function deepseekAbortError(signal: AbortSignal): Error {
	const timedOut = signal.reason instanceof DOMException && signal.reason.name === "TimeoutError";
	// The tool guard uses AbortError for both Stop and its outer deadline.
	return new Error(timedOut ? "DeepSeek search API timed out" : "DeepSeek search API request cancelled or timed out");
}

/** Standalone search uses its own credential; no retries or redirects. */
export function deepseekSearchProvider(
	apiKey: string,
	fetchFn: FetchLike = fetch,
	timeoutMs = 30_000,
): SearchProvider {
	return {
		id: "deepseek-search",
		async search(query: string, count: number, toolSignal?: AbortSignal): Promise<SearchHit[]> {
			if (toolSignal?.aborted) throw deepseekAbortError(toolSignal);
			if (typeof query !== "string" || query.length > 20_000 || !query.trim() || [...query].length > 10_000) {
				throw new Error("DeepSeek search query must be 1 to 10000 characters and cannot be blank");
			}
			if (!Number.isFinite(count)) throw new Error("DeepSeek search result count must be finite");
			const limit = Math.min(DEEPSEEK_MAX_RESULTS, Math.max(1, Math.floor(count)));

			const deadline = AbortSignal.timeout(timeoutMs);
			const signal = toolSignal ? AbortSignal.any([toolSignal, deadline]) : deadline;
			let resp: Response;
			try {
				resp = await fetchFn("https://api.deepseek.com/v1/tools/search", {
					method: "POST",
					redirect: "error",
					headers: {
						"content-type": "application/json",
						authorization: `Bearer ${apiKey}`,
					},
					body: JSON.stringify({ query, count: limit, need_content: false }),
					signal,
				});
			} catch {
				if (signal.aborted) throw deepseekAbortError(signal);
				throw new Error("DeepSeek search API request failed");
			}

			if (!resp.ok || signal.aborted) {
				void resp.body?.cancel().catch(() => undefined);
				if (signal.aborted) throw deepseekAbortError(signal);
				throw new Error(`DeepSeek search API ${resp.status}`);
			}

			let data: unknown;
			try {
				data = await readDeepSeekJson(resp, signal);
			} catch (err) {
				if (signal.aborted) throw deepseekAbortError(signal);
				if (err instanceof DeepSeekResponseLimitError) throw new Error("DeepSeek search API response is too large");
				if (err instanceof SyntaxError) throw new Error("DeepSeek search API returned an invalid response");
				throw new Error("DeepSeek search API request failed");
			}
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("DeepSeek search API returned an invalid response");
			}

			const rawResults = (data as { results: unknown[] }).results;
			if (rawResults.length === 0) return [];
			const hits: SearchHit[] = [];
			for (const result of rawResults.slice(0, DEEPSEEK_MAX_RESULTS)) {
				if (!result || typeof result !== "object") continue;
				const row = result as { title?: unknown; url?: unknown; snippet?: unknown; summary?: unknown };
				// Drop an overlong URL rather than presenting a different link to the model.
				if (typeof row.url !== "string" || row.url.length > DEEPSEEK_MAX_URL_CHARS) continue;
				const primary = typeof row.snippet === "string" && row.snippet.trim() ? row.snippet : undefined;
				const fallback = typeof row.summary === "string" && row.summary.trim() ? row.summary : undefined;
				const [hit] = searchHit(row.title, row.url, primary ?? fallback ?? "");
				if (!hit) continue;
				hits.push({ ...hit, title: hit.title.slice(0, DEEPSEEK_MAX_TITLE_CHARS) });
				if (hits.length === limit) break;
			}
			if (hits.length === 0) throw new Error("DeepSeek search API returned an invalid response");
			return hits;
		},
	};
}

/** OpenAI's hosted web search, run as one call on the calling job's model.
 *  Cited pages come first, each with the passage of the answer it supports;
 *  pages the search read but the answer left uncited follow, bare. */
export function openAISearchProvider(run: typeof openAIWebSearch = openAIWebSearch): SearchProvider {
	return {
		id: "openai-search",
		timeoutMs: OPENAI_SEARCH_TIMEOUT_MS,
		async search(query, count, signal, job): Promise<SearchHit[]> {
			const items = (await run(query, count, signal, job)) as (OpenAIOutputItem | null)[];
			const pages: SearchHit[] = [];
			for (const { text = "", annotations = [] } of items.flatMap((item) => item?.content ?? [])) {
				let cited = 0, passage = "";
				for (const { title, url, start_index = cited, end_index = cited } of annotations.filter((a) => a?.type === "url_citation")) {
					// The passage is the citation's own line, so an introduction above
					// it is left out. Citations that follow one another share it.
					passage = text.slice(cited, start_index).trim().split("\n").at(-1)!.trim() || passage;
					cited = end_index;
					pages.push(...openAIHit(title, url, passage));
				}
			}
			for (const source of items.flatMap((item) => item?.action?.sources ?? [])) pages.push(...openAIHit(undefined, source?.url, ""));
			return pages.filter((page, index) => pages.findIndex(({ url }) => url === page.url) === index).slice(0, count);
		},
	};
}

/** One search is a whole model call: queueing, the model and the hosted
 *  search together outlast the shared 30-second tool limit. */
const OPENAI_SEARCH_TIMEOUT_MS = 120_000;
const OPENAI_MAX_URL_CHARS = 2048;
const OPENAI_MAX_TITLE_CHARS = 500;

/** The parts of a Responses output item the adapter reads: a web search
 *  call's sources, or a message's text with its URL citations in order. */
interface OpenAIOutputItem {
	action?: { sources?: { url?: unknown }[] };
	content?: { text?: string; annotations?: { type?: unknown; title?: unknown; url?: unknown; start_index?: number; end_index?: number }[] }[];
}

/** One result row. An overlong URL is dropped, not cut into another link. */
function openAIHit(title: unknown, rawUrl: unknown, passage: string): SearchHit[] {
	const url = pageUrl(rawUrl);
	if (typeof url !== "string" || url.length > OPENAI_MAX_URL_CHARS) return [];
	return searchHit(title, url, passage).map((hit) => ({ ...hit, title: hit.title.slice(0, OPENAI_MAX_TITLE_CHARS) }));
}

/** OpenAI appends its own referral tag to the pages it returns. */
function pageUrl(url: unknown): unknown {
	if (typeof url !== "string" || !URL.canParse(url)) return url;
	const page = new URL(url);
	if (OPENAI_REFERRALS.includes(page.searchParams.get("utm_source") ?? "")) page.searchParams.delete("utm_source");
	return page.href;
}
const OPENAI_REFERRALS = ["openai", "chatgpt.com"];

/** The bounded result contract shared by the Firecrawl, Ollama and OpenAI adapters. */
function searchHit(title: unknown, url: unknown, snippet: unknown): SearchHit[] {
	if (typeof url !== "string" || !url.trim()) return [];
	try {
		const protocol = new URL(url).protocol;
		if (protocol !== "http:" && protocol !== "https:") return [];
	} catch { return []; }
	return [{
		title: typeof title === "string" && title ? title : url,
		url,
		snippet: typeof snippet === "string" ? snippet.replace(/\s+/g, " ").trim().slice(0, 500) : "",
	}];
}

/** The engine's key (env-or-file; env wins) — null when the engine is
 *  not keyed, which by owner decision means NOT LIVE. */
function engineKey(id: SearchEngineId): string | null {
	const envVar = SEARCH_ENGINES.find((e) => e.id === id)?.envVar;
	const value = envVar ? keyValue(envVar) : undefined;
	return value ? value : null;
}

/** Every engine's live key, read fresh (the resolver's input). */
function engineKeys(): Partial<Record<SearchEngineId, string>> {
	const keys: Partial<Record<SearchEngineId, string>> = {};
	for (const { id } of SEARCH_ENGINES) {
		const key = engineKey(id);
		if (key) keys[id] = key;
	}
	return keys;
}

/** A keyless engine as the current settings could run it, with the cause
 *  when they could not. */
export type KeylessState =
	| { readiness: "ready" }
	| { readiness: Exclude<EngineReadiness, "ready">; reason: string };

/** Read fresh from the researcher's resolved model and the two gates a
 *  research job on that model already has to pass: its key or connection,
 *  and, for a ChatGPT plan, background consent. */
function openAISearchState(): KeylessState {
	const spec = effectiveSettings().agent.models.researcher;
	if (spec?.provider !== "openai" && spec?.provider !== "chatgpt") return { readiness: "unsupported", reason: "the researcher model does not use an OpenAI API key or a ChatGPT connection" };
	const chatgpt = spec.provider === "chatgpt";
	if (!providerKeyPresent(spec.provider)) return { readiness: "blocked", reason: chatgpt ? "no ChatGPT account is connected" : "the OpenAI API key is missing" };
	if (!connectionBackgroundAllowed(spec.provider)) return { readiness: "blocked", reason: "ChatGPT background use is off" };
	return { readiness: "ready" };
}

/** The keyless engines: how each reads its state and builds its adapter.
 *  A new one is registered here and nowhere else. */
const KEYLESS: Partial<Record<SearchEngineId, { state(): KeylessState; provider(): SearchProvider }>> = {
	"openai-search": { state: openAISearchState, provider: openAISearchProvider },
};

/** Every keyless engine's state, read fresh (the resolver's input). */
function keylessStates(): Partial<Record<SearchEngineId, KeylessState>> {
	const states: Partial<Record<SearchEngineId, KeylessState>> = {};
	for (const { id } of SEARCH_ENGINES) {
		const state = KEYLESS[id]?.state();
		if (state) states[id] = state;
	}
	return states;
}

/** Resolve the search state PURELY from the given pins (testable): the
 *  explicit engine (if pinned) wins but must be usable; absent pin → first
 *  keyed engine in preference order. Never throws. */
export function resolveSearchEngineFor(
	pinned: SearchEngineId | undefined,
	/** Per-engine live keys (absent engine = absent property is fine). */
	keys: Partial<Record<SearchEngineId, string | undefined>>,
	/** Per-engine keyless states (absent engine = unsupported). */
	keyless: Partial<Record<SearchEngineId, KeylessState>> = {},
): SearchStatus & { key: string | null } {
	const readiness: SearchStatus["keyless"] = {};
	for (const { id, envVar } of SEARCH_ENGINES) {
		if (!envVar) readiness[id] = keyless[id]?.readiness ?? "unsupported";
	}
	const unavailable = (reason: string) => ({ available: false, engine: null, reason, key: null, keyless: readiness });
	const live = (engine: SearchEngineId, how: "chosen" | "auto", key: string | null) =>
		({ available: true, engine, reason: `search engine: ${engine} (${how})`, key, keyless: readiness });
	const pin = SEARCH_ENGINES.find((e) => e.id === pinned);
	if (pin && !pin.envVar) {
		const state = keyless[pin.id] ?? { readiness: "unsupported" as const, reason: "it cannot run with the current settings" };
		return state.readiness === "ready" ? live(pin.id, "chosen", null) : unavailable(`search engine is set to "${pin.id}" but ${state.reason}`);
	}
	if (pin) {
		const key = keys[pin.id];
		return key
			? live(pin.id, "chosen", key)
			: unavailable(`search engine is set to "${pin.id}" but its API key is missing — set the ${pin.envVar} key`);
	}
	for (const { id, envVar } of SEARCH_ENGINES) {
		const key = envVar && keys[id];
		if (key) return live(id, "auto", key);
	}
	const choosable = SEARCH_ENGINES.filter(({ id }) => readiness[id] === "ready").map(({ label }) => label);
	return unavailable(`no search engine configured — set a search API key for Tavily, Brave, Exa, Firecrawl, Ollama, or DeepSeek Search${choosable.length ? `, or choose ${choosable.join(" or ")}` : ""}`);
}

/** The live search state (the honest availability signal): reads the
 *  settings record's pin + the auth store fresh each call, so a key saved
 *  mid-session activates on the next check (no restart). */
export function searchStatus(): SearchStatus {
	const { available, engine, reason, keyless } = resolveSearchEngineFor(
		effectiveSettings().agent.search?.engine,
		engineKeys(),
		keylessStates(),
	);
	return { available, engine, reason, keyless };
}

/** Search status only — research itself remains available without a key. */
export function searchAvailable(): boolean {
	return searchStatus().available;
}

/** The LIVE adapter, or null when unavailable. Composed fresh each call —
 *  the tool layer (Teacher stream) calls this once per search, so key
 *  rotations take effect immediately. */
export function searchProvider(): SearchProvider | null {
	const resolved = resolveSearchEngineFor(effectiveSettings().agent.search?.engine, engineKeys(), keylessStates());
	if (resolved.engine && KEYLESS[resolved.engine]) return KEYLESS[resolved.engine]!.provider();
	if (!resolved.available || !resolved.key) return null;
	switch (resolved.engine) {
		case "tavily":
			return tavilyProvider(resolved.key);
		case "brave":
			return braveProvider(resolved.key);
		case "exa":
			return exaProvider(resolved.key);
		case "firecrawl":
			return firecrawlProvider(resolved.key);
		case "ollama":
			return ollamaProvider(resolved.key);
		case "deepseek-search":
			return deepseekSearchProvider(resolved.key);
		default:
			return null;
	}
}
