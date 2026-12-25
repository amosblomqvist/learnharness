/**
 * Server-side web-fetch fallback adapter for TinyFish's TinyFetch API.
 *
 * Keeps network/auth wiring out of the agent layer: chat-handler injects
 * `webFetchFallbackProvider` into the researcher runner alongside
 * `searchProvider`. When `TINYFISH_API_KEY` is unset, `null` is returned so
 * `web_fetch` keeps its existing keyless Jina Reader fallback.
 */

import type { WebFetchFallbackProvider, WebFetchFallbackResult } from "../core/web-fetch.ts";
import { keyValue } from "./keys.ts";

const TINYFISH_FETCH_URL = "https://api.fetch.tinyfish.ai";
const FETCH_TIMEOUT_MS = 30_000;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

interface TinyFishResultItem {
	url?: string;
	final_url?: string;
	text?: string;
	format?: string;
}

interface TinyFishErrorItem {
	url?: string;
	error?: string;
	message?: string;
	status?: number;
}

interface TinyFishResponse {
	results?: TinyFishResultItem[];
	errors?: Array<TinyFishErrorItem | string>;
}

async function parseJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		throw new Error("TinyFish fetch API returned an invalid response");
	}
}

function errorMessageFrom(item: TinyFishErrorItem | string): string {
	if (typeof item === "string") return item.slice(0, 200);
	const detail = typeof item.error === "string" && item.error
		? item.error
		: typeof item.message === "string" && item.message
			? item.message
			: typeof item.status === "number"
				? `HTTP ${item.status}`
				: "fetch failed";
	return detail.slice(0, 200);
}

/** TinyFetch: POST https://api.fetch.tinyfish.ai with X-API-Key header
 *  and JSON body { urls: [url], format: "markdown" }. */
export function tinyfishFetchProvider(apiKey: string, fetchFn: FetchLike = fetch): WebFetchFallbackProvider {
	return {
		id: "tinyfish",
		async fetch(url: string, toolSignal?: AbortSignal): Promise<WebFetchFallbackResult> {
			const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
			const signal = toolSignal ? AbortSignal.any([toolSignal, timeout]) : timeout;
			const resp = await fetchFn(TINYFISH_FETCH_URL, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-api-key": apiKey,
				},
				body: JSON.stringify({ urls: [url], format: "markdown" }),
				signal,
			});
			if (!resp.ok) {
				let detail = "";
				try {
					const body = await resp.json() as { error?: unknown; message?: unknown; detail?: unknown };
					const raw = typeof body.error === "string"
						? body.error
						: typeof body.message === "string"
							? body.message
							: typeof body.detail === "string"
								? body.detail
								: "";
					if (raw) detail = `: ${raw.slice(0, 200)}`;
				} catch {
					/* never echo raw error bodies */
				}
				throw new Error(`TinyFish fetch API ${resp.status}${detail}`);
			}
			const data = (await parseJson(resp)) as TinyFishResponse;
			const first = Array.isArray(data?.results) ? data.results[0] : undefined;
			const markdown = typeof first?.text === "string" ? first.text.trim() : "";
			if (markdown) {
				const finalUrl = typeof first?.final_url === "string" && first.final_url
					? first.final_url
					: typeof first?.url === "string" && first.url
						? first.url
						: url;
				return { url: finalUrl, markdown };
			}
			const firstError = Array.isArray(data?.errors) ? data.errors[0] : undefined;
			if (firstError !== undefined) {
				throw new Error(`TinyFish fetch failed: ${errorMessageFrom(firstError)}`);
			}
			throw new Error("TinyFish fetch returned no readable content");
		},
	};
}

/** Resolve the live web-fetch fallback provider per call so key updates
 *  take effect immediately without a restart. */
export function webFetchFallbackProvider(): WebFetchFallbackProvider | null {
	const apiKey = keyValue("TINYFISH_API_KEY")?.trim();
	if (!apiKey) return null;
	return tinyfishFetchProvider(apiKey);
}
