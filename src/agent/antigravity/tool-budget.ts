import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ANTIGRAVITY_MCP_TOOL_BUDGET_BYTES, type AntigravityToolBudget } from "../../core/contracts/antigravity.ts";

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Measure the serialized MCP `tools/list` size of an agent's active tools
 *  using the same wire shape `mcp-server.ts` advertises to Antigravity CLI. */
export function measureAntigravityToolBudget(
	tools: readonly Pick<AgentTool<any, any>, "name" | "description" | "parameters" | "outputSchema">[],
	limitBytes = ANTIGRAVITY_MCP_TOOL_BUDGET_BYTES,
): AntigravityToolBudget {
	const entries = tools.map((tool) => {
		const wire = {
			name: tool.name,
			description: tool.description,
			inputSchema: tool.parameters,
			...(isObject(tool.outputSchema) && tool.outputSchema.type === "object"
				? { outputSchema: tool.outputSchema }
				: {}),
		};
		return { name: tool.name, bytes: Buffer.byteLength(JSON.stringify(wire), "utf8") };
	});
	const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
	const largestTools = [...entries]
		.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
		.slice(0, 3);
	return {
		bytes,
		limitBytes,
		toolCount: entries.length,
		exceeded: bytes > limitBytes,
		largestTools,
	};
}
