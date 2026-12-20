import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { Context7Hit, Context7Provider } from "../../core/context7.ts";

/**
 * The standalone Context7 docs tool for the researcher sub-agent: search
 * official library/framework/package/API documentation through the injected
 * Context7 port (core/context7.ts). The live adapter (server/context7.ts)
 * arrives as a dependency; this tool depends on the port only.
 *
 * Tool contract: NEVER throw into the agent loop — missing provider and every
 * failure path return a clear error STRING as the tool output, so the
 * researcher can adapt (or report) instead of crashing.
 */

const context7DocsInput = Type.Object({
	query: Type.String({
		description: "The documentation search query (library/tool name and topic, phrases included)",
	}),
	count: Type.Optional(
		Type.Integer({ minimum: 1, maximum: 10, description: "Number of results (default 5, max 10)" }),
	),
});

export function createContext7Tools(context7: () => Context7Provider | null): Record<string, AgentTool<any>> {
	return {
		context7_docs: {
			name: "context7_docs",
			label: "context7_docs",
			description:
				"Search official library, framework, package, and API documentation via Context7. " +
				"Use this for documentation lookups (one call per docs lookup); use web_search for general web research. " +
				"Returns an array of results with title, url, and snippet.",
			parameters: context7DocsInput,
			execute: serverExecute("context7_docs", context7DocsInput, async ({ query, count }, { signal }): Promise<Context7Hit[] | string> => {
				const provider = context7();
				if (!provider) {
					return (
						"context7_docs is not available: no Context7 provider is configured. " +
						"Continue with web_search and web_fetch, and note the missing documentation lookup if it matters."
					);
				}
				try {
					return await provider.search(query, count ?? 5, signal);
				} catch (err) {
					return `context7_docs failed: ${err instanceof Error ? err.message : String(err)}`;
				}
			}),
		},
	};
}

/** The provider-less backstop (tests pin the shape with it; the runner
 *  always injects the real seam — an absent seam reads as unavailable). */
export const context7Tools = createContext7Tools(() => null);
