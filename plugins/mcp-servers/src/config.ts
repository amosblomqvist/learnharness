/** Server configuration: validation, defaults and `mcpServers` JSON import.
 * Secrets (env values, header values) never live here; see credentials.ts. */

/** Fixed name of the plugin's own sign-in tool. */
export const SIGN_IN_TOOL = "mcp_servers_sign_in";
export const AGENT_KINDS = ["prober", "teacher", "practice", "free"] as const;
export type AgentKind = typeof AGENT_KINDS[number];
export type ToolMode = "read-only" | "all";

export interface StdioTransportConfig {
  type: "stdio";
  command: string;
  args: string[];
  cwd?: string;
  /** Names only; values are stored in credentials.json. */
  envKeys: string[];
}
export interface HttpTransportConfig {
  type: "http";
  url: string;
  /** Names only; values are stored in credentials.json. */
  headerKeys: string[];
}
export type TransportConfig = StdioTransportConfig | HttpTransportConfig;

export interface ServerConfig {
  key: string;
  label: string;
  enabled: boolean;
  prefix: string;
  transport: TransportConfig;
  agents: AgentKind[];
  toolMode: ToolMode;
  /** Per-tool exceptions to toolMode, keyed by the server's own tool name. */
  toolOverrides: Record<string, boolean>;
  /** Add the server's MCP `instructions` to the system prompt. */
  instructions: boolean;
  timeoutMs: number;
}
export interface PluginConfig {
  version: 1;
  servers: ServerConfig[];
}

/** What a learner or an import supplies; secrets travel separately. */
export interface ServerInput {
  key: string;
  label?: string;
  enabled?: boolean;
  prefix?: string;
  transport:
    | { type: "stdio"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
    | { type: "http"; url: string; headers?: Record<string, string> };
  agents?: AgentKind[];
  toolMode?: ToolMode;
  toolOverrides?: Record<string, boolean>;
  instructions?: boolean;
  timeoutMs?: number;
}
export interface ServerSecrets {
  env: Record<string, string>;
  headers: Record<string, string>;
}

export const DEFAULT_AGENTS: AgentKind[] = ["teacher", "practice"];
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 30 * 60_000;
export const EMPTY_CONFIG: PluginConfig = Object.freeze({ version: 1, servers: [] }) as PluginConfig;

const KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const PREFIX = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// RFC 7230 token characters for header names.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const fail = (message: string): never => { throw new Error(message); };

/** Lowercase and replace unsupported characters; used for keys derived from imports. */
export function normalizeKey(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+/, "").slice(0, 32);
  return key || "server";
}
export function defaultPrefix(key: string): string {
  const prefix = key.replace(/-/g, "_").replace(/[^A-Za-z0-9_]/g, "").slice(0, 24);
  return /^[A-Za-z_]/.test(prefix) ? prefix : `_${prefix}`.slice(0, 24);
}

function stringRecord(value: unknown, what: string, name: RegExp): Record<string, string> {
  if (value === undefined) return {};
  if (!object(value)) fail(`${what} must be an object of strings`);
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!name.test(key)) fail(`Invalid ${what} name: ${key}`);
    if (typeof item !== "string") fail(`${what} ${key} must be a string`);
    result[key] = item as string;
  }
  return result;
}
function agentList(value: unknown): AgentKind[] {
  if (value === undefined) return [...DEFAULT_AGENTS];
  if (!Array.isArray(value) || !value.every(item => (AGENT_KINDS as readonly unknown[]).includes(item))) fail("agents must list prober, teacher, practice or free");
  return AGENT_KINDS.filter(kind => (value as unknown[]).includes(kind));
}
function httpUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) fail("A URL is required");
  let url: URL;
  try { url = new URL((raw as string).trim()); } catch { return fail(`Invalid URL: ${raw}`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") fail("The URL must start with http:// or https://");
  if (url.username || url.password) fail("Put credentials in headers, not in the URL");
  return url.href;
}

/** Validate learner/import input into a stored config plus its secrets. */
export function parseServerInput(input: unknown): { server: ServerConfig; secrets: ServerSecrets } {
  if (!object(input)) fail("Server must be an object");
  const value = input as Record<string, unknown>;
  if (typeof value.key !== "string" || !KEY.test(value.key)) fail("Server key must be 1-32 characters: lowercase letters, digits, - or _, starting with a letter or digit");
  const key = value.key as string;
  const label = typeof value.label === "string" && value.label.trim() ? value.label.trim().slice(0, 80) : key;
  const prefix = value.prefix === undefined || value.prefix === "" ? defaultPrefix(key) : value.prefix;
  if (typeof prefix !== "string" || !PREFIX.test(prefix)) fail("Tool prefix must be 1-24 letters, digits or _, not starting with a digit");
  if (!object(value.transport)) fail("Server transport is required");
  const transport = value.transport as Record<string, unknown>;
  let stored: TransportConfig;
  const secrets: ServerSecrets = { env: {}, headers: {} };
  if (transport.type === "stdio") {
    if (typeof transport.command !== "string" || !transport.command.trim()) fail("A command is required");
    const args = transport.args ?? [];
    if (!Array.isArray(args) || !args.every(arg => typeof arg === "string")) fail("args must be a list of strings");
    if (transport.cwd !== undefined && (typeof transport.cwd !== "string")) fail("cwd must be a string");
    secrets.env = stringRecord(transport.env, "Environment variable", ENV_NAME);
    stored = { type: "stdio", command: (transport.command as string).trim(), args: [...args as string[]],
      ...(typeof transport.cwd === "string" && transport.cwd.trim() ? { cwd: transport.cwd.trim() } : {}), envKeys: Object.keys(secrets.env).sort() };
  } else if (transport.type === "http") {
    secrets.headers = stringRecord(transport.headers, "Header", HEADER_NAME);
    stored = { type: "http", url: httpUrl(transport.url), headerKeys: Object.keys(secrets.headers).sort() };
  } else return fail("Transport type must be stdio or http");
  const toolMode = value.toolMode ?? "read-only";
  if (toolMode !== "read-only" && toolMode !== "all") fail("toolMode must be read-only or all");
  const overrides = value.toolOverrides ?? {};
  if (!object(overrides) || !Object.values(overrides).every(item => typeof item === "boolean")) fail("toolOverrides must map tool names to true/false");
  const timeoutMs = value.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) fail(`timeoutMs must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`);
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") fail("enabled must be true or false");
  if (value.instructions !== undefined && typeof value.instructions !== "boolean") fail("instructions must be true or false");
  return {
    server: {
      key, label, enabled: value.enabled !== false, prefix: prefix as string, transport: stored, agents: agentList(value.agents),
      toolMode: toolMode as ToolMode, toolOverrides: { ...overrides as Record<string, boolean> }, instructions: value.instructions !== false, timeoutMs: timeoutMs as number,
    },
    secrets,
  };
}

/** Validate one stored server (secret names only, no values) with the input rules. */
export function parseStoredServer(item: unknown): ServerConfig {
  if (!object(item) || !object(item.transport)) return fail("Invalid server entry");
  const transport = item.transport as Record<string, unknown>;
  const names = (keys: unknown) => Array.isArray(keys) ? Object.fromEntries(keys.map(name => [String(name), ""])) : {};
  return parseServerInput({ ...item, transport: transport.type === "stdio"
    ? { type: "stdio", command: transport.command, args: transport.args, cwd: transport.cwd, env: names(transport.envKeys) }
    : { type: transport.type, url: transport.url, headers: names(transport.headerKeys) } }).server;
}

/** Validate servers.json. A malformed server fails the whole file rather than being dropped. */
export function parseConfig(value: unknown): PluginConfig {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.servers)) fail("servers.json must be {version: 1, servers: [...]}");
  const servers = (value as { servers: unknown[] }).servers.map(parseStoredServer);
  const keys = new Set<string>(), prefixes = new Set<string>();
  for (const server of servers) {
    if (keys.has(server.key)) fail(`Duplicate server key: ${server.key}`);
    if (prefixes.has(server.prefix.toLowerCase())) fail(`Duplicate tool prefix: ${server.prefix}`);
    keys.add(server.key); prefixes.add(server.prefix.toLowerCase());
  }
  return { version: 1, servers };
}

export interface ImportResult { servers: ServerInput[]; skipped: { name: string; reason: string }[] }

/** Accept Claude Desktop / Claude Code style JSON: `{"mcpServers": {...}}` or the bare map.
 * Entries with `url` become http servers; `command` entries become stdio servers. */
export function parseMcpServersJson(text: string, options: { toolMode: ToolMode; existingKeys: readonly string[] }): ImportResult {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (error) { return fail(`Not valid JSON: ${(error as Error).message}`); }
  const map = object(parsed) && object(parsed.mcpServers) ? parsed.mcpServers : parsed;
  if (!object(map) || !Object.keys(map).length) fail("Expected an object of servers, or {\"mcpServers\": {...}}");
  const used = new Set(options.existingKeys);
  const result: ImportResult = { servers: [], skipped: [] };
  for (const [name, raw] of Object.entries(map as Record<string, unknown>)) {
    try {
      if (!object(raw)) fail("entry must be an object");
      const entry = raw as Record<string, unknown>;
      let key = normalizeKey(name);
      for (let n = 2; used.has(key); n++) key = `${normalizeKey(name).slice(0, 28)}-${n}`;
      let transport: ServerInput["transport"];
      if (typeof entry.url === "string") {
        if (entry.type === "sse") fail("the legacy SSE transport is not supported; use the server's streamable HTTP URL");
        if (entry.type !== undefined && entry.type !== "http" && entry.type !== "streamable-http" && entry.type !== "streamableHttp") fail(`unsupported type ${String(entry.type)}`);
        transport = { type: "http", url: entry.url, headers: stringRecord(entry.headers, "Header", HEADER_NAME) };
      } else if (typeof entry.command === "string") {
        if (entry.type !== undefined && entry.type !== "stdio") fail(`unsupported type ${String(entry.type)}`);
        transport = { type: "stdio", command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [],
          ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}), env: stringRecord(entry.env, "Environment variable", ENV_NAME) };
      } else return fail("needs a command or a url");
      const input: ServerInput = { key, label: name, transport, toolMode: options.toolMode };
      parseServerInput(input); // Validate now so the learner sees every problem before saving.
      used.add(key);
      result.servers.push(input);
    } catch (error) {
      result.skipped.push({ name, reason: (error as Error).message });
    }
  }
  return result;
}
