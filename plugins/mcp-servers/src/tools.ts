import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AgentKind } from "./config.ts";
import type { Connection } from "./connection.ts";
import { disambiguatedToolName, NATIVE_TOOL_NAME, SIGN_IN_TOOL, toolName } from "./naming.ts";
import { toNativeResult } from "./results.ts";

export interface ToolEntry {
  server: string;
  mcpName: string;
  title: string;
  readOnly: boolean;
  /** Whether the learner's settings expose it (before validation). */
  enabled: boolean;
  /** Native name when offered to agents. */
  name?: string;
  /** Why an enabled tool is not offered. */
  skipped?: string;
}
interface Offered { connection: Connection; tool: Tool; name: string }

export const isReadOnly = (tool: Tool) => tool.annotations?.readOnlyHint === true;

/** Decide every tool's native name and whether it is offered. Deterministic order
 * (server key, then tool name) keeps names stable between turns. */
export function planTools(connections: readonly Connection[]): { entries: ToolEntry[]; offered: Offered[] } {
  const entries: ToolEntry[] = [];
  const offered: Offered[] = [];
  const names = new Set<string>([SIGN_IN_TOOL]);
  for (const connection of [...connections].sort((a, b) => a.config.key.localeCompare(b.config.key))) {
    const { config } = connection;
    for (const tool of [...connection.tools].sort((a, b) => a.name.localeCompare(b.name))) {
      const readOnly = isReadOnly(tool);
      const enabled = Object.hasOwn(config.toolOverrides, tool.name) ? config.toolOverrides[tool.name]! : config.toolMode === "all" || readOnly;
      const entry: ToolEntry = { server: config.key, mcpName: tool.name, title: tool.title ?? tool.annotations?.title ?? tool.name, readOnly, enabled };
      entries.push(entry);
      if (!enabled) continue;
      let name = toolName(config.prefix, tool.name);
      if (names.has(name)) name = disambiguatedToolName(config.prefix, tool.name);
      if (names.has(name) || !NATIVE_TOOL_NAME.test(name)) { entry.skipped = "Its name collides with another tool."; continue; }
      names.add(name);
      entry.name = name;
      offered.push({ connection, tool, name });
    }
  }
  return { entries, offered };
}

const describe = (connection: Connection, tool: Tool) =>
  `[${connection.config.label} MCP] ${(tool.description ?? tool.title ?? tool.name).trim()}`.slice(0, 4000);

export function createTools(offered: readonly Offered[], agent: AgentKind): AgentTool<any>[] {
  return offered.filter(item => item.connection.config.enabled && item.connection.config.agents.includes(agent)).map(({ connection, tool, name }) => ({
    name,
    label: `${connection.config.label}: ${tool.title ?? tool.annotations?.title ?? tool.name}`,
    description: describe(connection, tool),
    parameters: tool.inputSchema,
    async execute(_toolCallId: string, input: Record<string, unknown>, signal?: AbortSignal) {
      const result = await connection.callTool(tool.name, input, signal ?? new AbortController().signal);
      return toNativeResult(result, { server: connection.config.key, tool: tool.name });
    },
  }));
}

export const GENERIC_NOTE = [
  "# External MCP tools",
  "The learner has connected MCP servers. Their tools are listed with your other tools and are prefixed per server, as shown below. Use them when they help the learner. They run outside LearnHarness: change data in an external system only when the learner asks for it.",
  `If a tool reports that its server needs sign-in, call ${SIGN_IN_TOOL} for that server, wait for it to finish, then retry the tool.`,
].join("\n");

/** System-prompt text for one agent kind, or "" when no server serves that agent. */
export function instructionsFor(connections: readonly Connection[], offered: readonly Offered[], agent: AgentKind): string {
  const servers = [...connections]
    .filter(connection => connection.config.enabled && connection.config.agents.includes(agent) && offered.some(item => item.connection === connection))
    .sort((a, b) => a.config.key.localeCompare(b.config.key));
  if (!servers.length) return "";
  const sections = servers.map(({ config, instructions }) => {
    const heading = `## ${config.label} (tools prefixed \`${config.prefix}_\`)`;
    return config.instructions && instructions?.trim() ? `${heading}\n${instructions.trim()}` : heading;
  });
  return [GENERIC_NOTE, ...sections].join("\n\n");
}
