import path from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext } from "learnharness-plugin-api";
import {
  AGENT_KINDS, defaultPrefix, parseConfig, parseMcpServersJson, parseServerInput, parseStoredServer,
  type AgentKind, type PluginConfig, type ServerConfig, type ServerInput, type ToolMode,
} from "./config.ts";
import { Connection, type Cached } from "./connection.ts";
import { CredentialStore } from "./credentials.ts";
import { SIGN_IN_TOOL } from "./naming.ts";
import { readJson, writeJsonAtomic } from "./storage.ts";
import { createTools, instructionsFor, planTools, type ToolEntry } from "./tools.ts";

export const SIGN_IN_WAIT_MS = 5 * 60_000;

export interface ServerView {
  config: ServerConfig;
  status: Connection["status"];
  error?: string;
  signedIn: boolean;
  pendingSignIn: boolean;
  tools: ToolEntry[];
}
export interface StateView { servers: ServerView[]; dataDirectory: string; configError?: string }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const requireKey = (input: unknown): string => {
  if (!object(input) || typeof input.key !== "string") throw new Error("A server key is required.");
  return input.key;
};

export function activate(ctx: PluginBackendContext): () => Promise<void> {
  const configFile = path.join(ctx.dataDirectory, "servers.json");
  const cacheFile = path.join(ctx.dataDirectory, "cache.json");
  const store = new CredentialStore(ctx.dataDirectory);
  let config: PluginConfig = { version: 1, servers: [] };
  let configError: string | undefined;
  try {
    const raw = readJson(configFile);
    if (raw !== undefined) config = parseConfig(raw);
  } catch (error) {
    // Never overwrite a file the learner may want to fix by hand.
    configError = `servers.json could not be read, so no servers are loaded: ${(error as Error).message}`;
  }
  let cache: Record<string, Cached> = {};
  try {
    const raw = readJson(cacheFile);
    if (object(raw) && object(raw.servers)) for (const [key, entry] of Object.entries(raw.servers)) {
      if (!object(entry) || !Array.isArray(entry.tools)) continue;
      const tools = entry.tools.filter(tool => object(tool) && typeof tool.name === "string" && object(tool.inputSchema)) as Cached["tools"];
      cache[key] = { tools, ...(typeof entry.instructions === "string" ? { instructions: entry.instructions } : {}) };
    }
  } catch { /* A broken cache only costs tools until servers connect. */ }

  const connections = new Map<string, Connection>();
  let plan = planTools([]);
  let disposed = false;
  let scheduled: NodeJS.Timeout | undefined;
  const instructionText = new Map<AgentKind, string>();
  const instructionDisposers = new Map<AgentKind, () => void>();

  const refresh = () => {
    scheduled = undefined;
    if (disposed) return;
    plan = planTools([...connections.values()]);
    for (const agent of AGENT_KINDS) {
      const text = instructionsFor([...connections.values()], plan.offered, agent);
      if (instructionText.get(agent) === text) continue;
      instructionDisposers.get(agent)?.();
      instructionDisposers.delete(agent);
      instructionText.set(agent, text);
      if (text) instructionDisposers.set(agent, ctx.registerInstructions({ agents: [agent], text }));
    }
    const servers: Record<string, Cached> = {};
    for (const [key, connection] of connections) servers[key] = { tools: connection.tools, ...(connection.instructions ? { instructions: connection.instructions } : {}) };
    try { writeJsonAtomic(cacheFile, { version: 1, servers }); } catch { /* The cache is an optimisation. */ }
    ctx.events.emit("state", null);
  };
  const changed = () => { if (!disposed && !scheduled) scheduled = setTimeout(refresh, 50); };
  /** Settings operations apply before they return, so the next turn never sees the old tools. */
  const refreshNow = () => { if (scheduled) clearTimeout(scheduled); refresh(); };

  const open = (server: ServerConfig) => {
    const connection = new Connection(server, { store, clientVersion: ctx.manifest.version, onChange: changed }, cache[server.key]);
    connections.set(server.key, connection);
    void connection.connect();
    changed();
    return connection;
  };
  const get = (key: string) => {
    const connection = connections.get(key);
    if (!connection) throw new Error(`Unknown server: ${key}`);
    return connection;
  };
  const save = (servers: ServerConfig[]) => {
    if (configError) throw new Error("Fix or remove servers.json before changing servers.");
    const next = parseConfig({ version: 1, servers });
    writeJsonAtomic(configFile, next);
    config = next;
  };
  const assertActive = () => { if (ctx.signal.aborted) throw new Error("MCP servers is disabled."); };

  for (const server of config.servers) open(server);
  refresh();

  ctx.registerTools({
    agents: [...AGENT_KINDS],
    create: turn => [...createTools(plan.offered, turn.agent), ...signInTool(turn.agent)],
  });

  function signInTool(agent: AgentKind): AgentTool<any>[] {
    const servers = [...connections.values()].filter(c => c.oauth && c.config.enabled && c.config.agents.includes(agent));
    if (!servers.length) return [];
    return [{
      name: SIGN_IN_TOOL,
      label: "Sign in to an MCP server",
      description: "Show the learner a sign-in button for an MCP server whose tool reported that it needs sign-in, and wait up to 5 minutes for the learner to finish. Retry the original tool afterwards.",
      parameters: {
        type: "object", additionalProperties: false, required: ["server"],
        properties: { server: { type: "string", enum: servers.map(c => c.config.key), description: "The server key from the tool error." } },
      },
      async execute(_toolCallId: string, input: { server: string }, signal?: AbortSignal) {
        const connection = get(input.server);
        const label = connection.config.label;
        if (connection.status === "ready" && connection.signedIn) {
          return { content: [{ type: "text" as const, text: `Already signed in to ${label}. Retry the tool.` }], details: { server: connection.config.key, label, status: "signed-in" } };
        }
        const url = await connection.signIn();
        if (url) await connection.waitUntilReady(signal ?? ctx.signal, SIGN_IN_WAIT_MS);
        return { content: [{ type: "text" as const, text: `Signed in to ${label}. Retry the tool.` }], details: { server: connection.config.key, label, status: "signed-in" } };
      },
    }];
  }

  const state = (): StateView => ({
    dataDirectory: ctx.dataDirectory,
    ...(configError ? { configError } : {}),
    servers: config.servers.map(server => {
      const connection = connections.get(server.key)!;
      return {
        config: server, status: connection.status, ...(connection.error ? { error: connection.error } : {}),
        signedIn: connection.signedIn, pendingSignIn: connection.pendingSignIn,
        tools: plan.entries.filter(entry => entry.server === server.key),
      };
    }),
  });

  /** Add servers. Secrets go to credentials.json; imports get a unique prefix. */
  const add = (inputs: ServerInput[], uniquePrefix: boolean) => {
    const added = inputs.map(input => parseServerInput(input));
    const servers = [...config.servers];
    for (const { server } of added) {
      if (servers.some(existing => existing.key === server.key)) throw new Error(`A server with key ${server.key} already exists.`);
      const taken = (prefix: string) => servers.some(existing => existing.prefix.toLowerCase() === prefix.toLowerCase());
      if (taken(server.prefix)) {
        if (!uniquePrefix) throw new Error(`Another server already uses the tool prefix ${server.prefix}.`);
        for (let n = 2; taken(server.prefix); n++) server.prefix = `${defaultPrefix(server.key).slice(0, 20)}_${n}`;
      }
      servers.push(server);
    }
    // servers.json is written last, so a failure leaves nothing half-added and the add can be retried.
    store.updateMany(Object.fromEntries(added.map(({ server, secrets }) =>
      [server.key, current => ({ ...current, env: secrets.env, headers: secrets.headers })])));
    try { save(servers); } catch (error) {
      try { store.remove(...added.map(({ server }) => server.key)); } catch { /* Unused secrets are overwritten on the next add. */ }
      throw error;
    }
    for (const { server } of added) open(server);
    refreshNow();
  };
  const requireAcknowledged = (input: Record<string, unknown>) => {
    if (input.acknowledged !== true) throw new Error("Confirm that you trust this server before adding it.");
  };

  const handlers: Record<string, (input: unknown) => unknown> = {
    state: () => state(),
    "add-server": input => {
      if (!object(input)) throw new Error("Invalid input.");
      requireAcknowledged(input);
      add([input.server as ServerInput], false);
      return state();
    },
    /** Replace a server's connection settings. Blank secret values keep the saved value. */
    "edit-server": async input => {
      if (!object(input) || !object(input.server)) throw new Error("Invalid input.");
      const key = requireKey(input);
      const current = get(key).config;
      const { server, secrets } = parseServerInput({ ...input.server, key });
      const saved = store.get(key);
      const keep = (next: Record<string, string>, old: Record<string, string>) =>
        Object.fromEntries(Object.entries(next).map(([name, value]) => [name, value === "" && name in old ? old[name]! : value]));
      const next: ServerConfig = { ...server, toolOverrides: current.toolOverrides };
      save(config.servers.map(item => item.key === key ? next : item));
      store.update(key, credentials => ({ ...credentials, env: keep(secrets.env, saved.env), headers: keep(secrets.headers, saved.headers),
        // A different URL is a different authorisation server: start sign-in afresh.
        ...(current.transport.type === "http" && next.transport.type === "http" && current.transport.url === next.transport.url ? {} : { oauth: undefined }) }));
      const old = get(key);
      const closing = old.retire();
      open(next);
      refreshNow();
      await closing;
      return state();
    },
    "update-server": async input => {
      if (!object(input) || !object(input.patch)) throw new Error("Invalid input.");
      const key = requireKey(input);
      const current = get(key).config;
      const patch = input.patch;
      const allowed = ["enabled", "agents", "toolMode", "toolOverrides", "instructions"];
      for (const name of Object.keys(patch)) if (!allowed.includes(name)) throw new Error(`Cannot change ${name} here.`);
      const server = parseStoredServer({ ...current, ...patch });
      save(config.servers.map(item => item.key === key ? server : item));
      await get(key).reconfigure(server);
      refreshNow();
      return state();
    },
    "remove-server": async input => {
      const key = requireKey(input);
      const connection = get(key);
      save(config.servers.filter(item => item.key !== key));
      connections.delete(key);
      const closing = connection.retire();
      refreshNow();
      await closing;
      store.remove(key);
      return state();
    },
    import: input => {
      if (!object(input) || typeof input.json !== "string") throw new Error("Paste the JSON to import.");
      requireAcknowledged(input);
      const toolMode: ToolMode = input.toolMode === "all" ? "all" : "read-only";
      const result = parseMcpServersJson(input.json, { toolMode, existingKeys: config.servers.map(server => server.key) });
      if (result.servers.length) add(result.servers, true);
      return { state: state(), imported: result.servers.map(server => server.label ?? server.key), skipped: result.skipped };
    },
    reconnect: async input => { await get(requireKey(input)).reconnect(); return state(); },
    "sign-in": async input => ({ url: await get(requireKey(input)).signIn() }),
    "sign-out": async input => { await get(requireKey(input)).signOut(); return state(); },
  };
  const unregister = Object.entries(handlers).map(([name, handler]) => ctx.handle(name, async input => { assertActive(); return handler(input); }));

  return async () => {
    if (disposed) return;
    disposed = true;
    if (scheduled) clearTimeout(scheduled);
    unregister.forEach(dispose => dispose());
    for (const dispose of instructionDisposers.values()) dispose();
    await Promise.all([...connections.values()].map(connection => connection.close()));
  };
}
