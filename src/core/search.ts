/**
 * The search-provider port (search port + model slots wave, 2026-09-20).
 *
 * Search engines are pluggable behind ONE seam: the settings record names a
 * preferred engine (agent.search.engine — optional), keys live in the auth
 * store (the curated key catalog), and the server composes the live adapter.
 *
 * Owner decisions baked here:
 *  - With a key, an engine auto-activates (the user never chooses an engine
 *    to make search work — setting the key is enough); agent.search.engine
 *    is only an explicit preference.
 *  - With no key and no preference, free search runs: Exa unless
 *    agent.search.free picks Tavily or turns it off.
 *  - Nothing silently falls back: a preferred engine without its key, or a
 *    free service at its limit, never switches to another service. Research
 *    remains available through web_fetch for known URLs.
 *
 * Pure types, the engine table + protocol docs only (browser-safe, no node
 * imports): the adapters are server-side (src/server/search.ts) and arrive
 * as injected dependencies — the agent-layer tool depends on THIS port only.
 */

/** One search result row — the shape every adapter must produce (the
 *  researcher's tool contract; same fields the old Google adapter emitted). */
export interface SearchHit {
	title: string;
	url: string;
	snippet: string;
}

/** Search engines in automatic preference order. Keep existing preferences
 * stable when adding an engine: an explicit pin always wins. */
export const SEARCH_ENGINES = [
	{ id: "tavily", label: "Tavily", envVar: "TAVILY_API_KEY" },
	{ id: "brave", label: "Brave", envVar: "BRAVE_API_KEY" },
	{ id: "exa", label: "Exa", envVar: "EXA_API_KEY" },
	{ id: "firecrawl", label: "Firecrawl", envVar: "FIRECRAWL_API_KEY" },
	{ id: "ollama", label: "Ollama", envVar: "OLLAMA_API_KEY" },
	{ id: "deepseek-search", label: "DeepSeek Search", envVar: "DEEPSEEK_SEARCH_API_KEY" },
] as const;

export type SearchEngineId = (typeof SEARCH_ENGINES)[number]["id"];

/** The read/write guards' membership check (settings record + PUT body). */
export function isSearchEngineId(value: unknown): value is SearchEngineId {
	return SEARCH_ENGINES.some((engine) => engine.id === value);
}

/** Services that search without a key, default first. */
export const FREE_SEARCH_ENGINES = [
	{ id: "exa", label: "Exa", disclosure: "may use your searches to train its models." },
	{ id: "tavily", label: "Tavily", disclosure: "may share your searches with providers such as Google. You must be 18 or older." },
] as const satisfies readonly { id: SearchEngineId; label: string; disclosure: string }[];

export type FreeSearchEngineId = (typeof FREE_SEARCH_ENGINES)[number]["id"];
export type FreeSearchSetting = FreeSearchEngineId | "off";

export function isFreeSearchSetting(value: unknown): value is FreeSearchSetting {
	return value === "off" || FREE_SEARCH_ENGINES.some((engine) => engine.id === value);
}

/** The stored search preference. An absent `free` means the default free
 *  engine, not yet acknowledged by the learner. */
export interface SearchSettings {
	engine?: SearchEngineId;
	free?: FreeSearchSetting;
}

/** A free service refused a search because its limit was reached. */
export class FreeSearchLimitError extends Error {
	constructor(label: string) {
		super(
			`Free ${label} search hit its limit. Do not call web_search again for this research. ` +
			"Keep reading pages you already have links to, and say in your brief that search was cut short.",
		);
	}
}

/** A live search engine: an id (for status/labels) + one operation. The
 *  adapters own their wire protocol (fetch, timeouts, error mapping) —
 *  callers see only this. Adapters can use the tool's signal to cancel
 *  transport work. `search` throws on failure; the tool catches and reports. */
export interface SearchProvider {
	id: SearchEngineId;
	/** Set when the search runs without a key. */
	free?: FreeSearchEngineId;
	search(query: string, count: number, signal?: AbortSignal): Promise<SearchHit[]>;
}

/** Why search is (un)available — the honest status the UI and the tool
 *  layer explain from. `engine` is the ACTIVE engine when live. */
export interface SearchStatus {
	available: boolean;
	/** The active engine (null when unavailable). */
	engine: SearchEngineId | null;
	/** The one-line reason for the state (status text for the UI). */
	reason: string;
	/** Present when the active engine runs without a key. `chosen` is false
	 *  until the learner picks or acknowledges it. */
	free?: { chosen: boolean };
}
