/**
 * The Context7 documentation-search port (standalone docs tool wave,
 * 2026-12-20). Pure types only (browser-safe, no node imports): the live
 * adapter is server-side (src/server/context7.ts) and arrives as an injected
 * dependency — the researcher's context7_docs tool depends on THIS port only.
 */

/** One documentation search result row. */
export interface Context7Hit {
	title: string;
	url: string;
	snippet: string;
}

/** A live Context7 docs provider: one search operation. `search` throws on
 *  failure; the tool catches and reports. Keyed or keyless is the adapter's
 *  concern — callers see only this. */
export interface Context7Provider {
	search(query: string, count: number, signal?: AbortSignal): Promise<Context7Hit[]>;
}
