// Every tool heals JSON-encoded stand-ins for its schema's shapes before validation; anything else
// is left for validation to reject. Well-formed args pass through as the same reference, and healing is idempotent.

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { healEncodedArguments } from "../../core/argument-heal.ts";

export { healEncodedArguments };

// The tool's own prepareArguments runs first, then the heal against its schema.
export function withArgumentHeal(tool: AgentTool<any>): AgentTool<any> {
	const inner = tool.prepareArguments;
	return {
		...tool,
		prepareArguments: (args: unknown) => healEncodedArguments(inner ? inner(args) : args, tool.parameters),
	};
}

// Apply at every registry-assembly point so no tool ships unwrapped.
export function healToolRecord(tools: Record<string, AgentTool<any>>): Record<string, AgentTool<any>> {
	return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, withArgumentHeal(tool)]));
}
