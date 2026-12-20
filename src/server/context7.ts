/**
 * Context7 documentation search — server adapter for the researcher's
 * standalone context7_docs tool (standalone docs tool wave, 2026-12-20).
 *
 * GET https://context7.com/api/v3/search?query=…&type=json — documentation
 * search. A saved CONTEXT7_API_KEY rides as Bearer auth; keyless works without
 * an Authorization header (lower rate limits). Results are globally ranked
 * codeSnippets + infoSnippets; 404 no_documentation_found means no docs
 * matched. Errors surface their message without retries.
 */

import type { Context7Hit, Context7Provider } from "../core/context7.ts";
import { keyValue } from "./keys.ts";

/** The wire-callable shape the adapter closes over (tests inject a stub). */
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

async function searchJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		throw new Error("Context7 search API returned an invalid response");
	}
}

/** Validate and normalize one hit row (http/https URL required). */
function context7Hit(title: unknown, url: unknown, snippet: unknown): Context7Hit[] {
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

export function context7Provider(
	apiKey: string | null | undefined,
	fetchFn: FetchLike = fetch,
): Context7Provider {
	return {
		async search(query: string, count: number): Promise<Context7Hit[]> {
			const url = new URL("https://context7.com/api/v3/search");
			url.searchParams.set("query", query);
			url.searchParams.set("type", "json");
			const resp = await fetchFn(url.toString(), {
				headers: apiKey
					? { accept: "application/json", authorization: `Bearer ${apiKey}` }
					: { accept: "application/json" },
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				let detail = body.slice(0, 200);
				let errorCode: string | undefined;
				try {
					const parsed = JSON.parse(body) as { error?: string; message?: string };
					if (typeof parsed.error === "string") errorCode = parsed.error;
					if (typeof parsed.message === "string" && parsed.message) detail = parsed.message.slice(0, 200);
					else if (errorCode) detail = errorCode.slice(0, 200);
				} catch {
					/* keep the raw slice */
				}
				if (resp.status === 404 && errorCode === "no_documentation_found") return [];
				throw new Error(`Context7 search API ${resp.status}: ${detail}`);
			}
			const data = await searchJson(resp);
			if (!data || typeof data !== "object") {
				throw new Error("Context7 search API returned an invalid response");
			}
			const envelope = data as { codeSnippets?: unknown; infoSnippets?: unknown };
			if (!Array.isArray(envelope.codeSnippets) && !Array.isArray(envelope.infoSnippets)) {
				throw new Error("Context7 search API returned an invalid response");
			}
			const rows: Array<{ rank: number; title: unknown; url: unknown; snippet: unknown }> = [];
			const addRows = (
				items: unknown,
				pick: (row: Record<string, unknown>) => { title: unknown; url: unknown; snippet: unknown },
			) => {
				if (!Array.isArray(items)) return;
				for (const item of items) {
					if (!item || typeof item !== "object") continue;
					const row = item as Record<string, unknown>;
					const picked = pick(row);
					const rank = typeof row.rank === "number" && Number.isFinite(row.rank) ? row.rank : Number.POSITIVE_INFINITY;
					rows.push({ rank, ...picked });
				}
			};
			addRows(envelope.codeSnippets, (row) => ({
				title: row.codeTitle || row.pageTitle,
				url: row.codeId,
				snippet: row.codeDescription,
			}));
			addRows(envelope.infoSnippets, (row) => ({
				title: row.breadcrumb || row.libraryId,
				url: row.pageId,
				snippet: row.content,
			}));
			rows.sort((a, b) => a.rank - b.rank);
			const limit = Number.isFinite(count) ? Math.min(20, Math.max(1, Math.floor(count))) : 5;
			const hits: Context7Hit[] = [];
			for (const row of rows) {
				const [hit] = context7Hit(row.title, row.url, row.snippet);
				if (!hit) continue;
				hits.push(hit);
				if (hits.length === limit) break;
			}
			return hits;
		},
	};
}

/** Live composition: reads CONTEXT7_API_KEY fresh each call (env-or-file);
 *  absent = keyless. Always returns a provider. */
export function liveContext7Provider(): Context7Provider {
	return context7Provider(keyValue("CONTEXT7_API_KEY"));
}
