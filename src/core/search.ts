// An engine is live when its key is present; agent.search.engine is only a preference.
// No silent fallback: with no live engine, search reports itself unavailable.

export interface SearchHit {
	title: string;
	url: string;
	snippet: string;
}

// Automatic preference order. Keep existing order stable when adding one; an explicit pin wins.
export const SEARCH_ENGINES = [
	{ id: "tavily", label: "Tavily", envVar: "TAVILY_API_KEY" },
	{ id: "brave", label: "Brave", envVar: "BRAVE_API_KEY" },
	{ id: "exa", label: "Exa", envVar: "EXA_API_KEY" },
	{ id: "firecrawl", label: "Firecrawl", envVar: "FIRECRAWL_API_KEY" },
	{ id: "ollama", label: "Ollama", envVar: "OLLAMA_API_KEY" },
] as const;

export type SearchEngineId = (typeof SEARCH_ENGINES)[number]["id"];

export function isSearchEngineId(value: unknown): value is SearchEngineId {
	return SEARCH_ENGINES.some((engine) => engine.id === value);
}

/** `search` throws on failure with a clear message; the tool layer reports it. */
export interface SearchProvider {
	id: SearchEngineId;
	search(query: string, count: number): Promise<SearchHit[]>;
}

export interface SearchStatus {
	available: boolean;
	/** Null when unavailable. */
	engine: SearchEngineId | null;
	/** One line, shown in the UI. */
	reason: string;
}
