/**
 * The web-fetch fallback port for JS-rendered pages that local Readability
 * cannot extract.
 *
 * Pure types only (browser-safe, no node imports): server adapters live in
 * src/server/web-fetch.ts and arrive as injected dependencies so the agent
 * layer never imports server or store code.
 */

export interface WebFetchFallbackResult {
	/** Final URL after redirects (falls back to the requested URL). */
	url: string;
	/** Clean markdown content extracted for the page. */
	markdown: string;
}

export interface WebFetchFallbackProvider {
	id: "tinyfish";
	fetch(url: string, signal?: AbortSignal): Promise<WebFetchFallbackResult>;
}
