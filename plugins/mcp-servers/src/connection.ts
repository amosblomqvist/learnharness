import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ServerConfig } from "./config.ts";
import type { CredentialStore } from "./credentials.ts";
import { listenForCallback, ServerOAuthProvider } from "./oauth.ts";

export type Status = "disabled" | "idle" | "connecting" | "ready" | "error" | "auth-required";
export interface Cached { tools: Tool[]; instructions?: string }

export const CONNECT_TIMEOUT_MS = 45_000;
export const SIGN_IN_WINDOW_MS = 10 * 60_000;

export class AuthRequiredError extends Error {}

interface Deps {
  store: CredentialStore;
  clientVersion: string;
  /** Status, tools or instructions changed. */
  onChange(): void;
}

/** One MCP server: an SDK Client over stdio or streamable HTTP. Tools and instructions
 * start from the cache, so agents keep them while the server is down; a call
 * reconnects lazily. */
export class Connection {
  status: Status;
  error: string | undefined;
  tools: Tool[];
  instructions: string | undefined;
  readonly oauth: ServerOAuthProvider | undefined;
  private client: Client | undefined;
  private transport: StdioClientTransport | StreamableHTTPClientTransport | undefined;
  private connecting: Promise<void> | undefined;
  private callback: { close(): void } | undefined;
  private callbackTimer: NodeJS.Timeout | undefined;
  private stderr = "";
  private readyWaiters = new Set<() => void>();
  private retired = false;

  private current: ServerConfig;

  constructor(config: ServerConfig, private readonly deps: Deps, cached?: Cached) {
    this.current = config;
    this.status = config.enabled ? "idle" : "disabled";
    this.tools = cached?.tools ?? [];
    this.instructions = cached?.instructions;
    this.oauth = config.transport.type === "http"
      ? new ServerOAuthProvider(config.key, deps.store, () => this.setStatus("auth-required"))
      : undefined;
  }

  get config(): ServerConfig { return this.current; }

  /** Apply settings that do not change the transport (agents, tools, on/off). */
  async reconfigure(next: ServerConfig): Promise<void> {
    if (next.key !== this.current.key || JSON.stringify(next.transport) !== JSON.stringify(this.current.transport)) {
      throw new Error("Transport changes need a new connection.");
    }
    const wasEnabled = this.current.enabled;
    this.current = next;
    if (wasEnabled && !next.enabled) await this.disable();
    else if (!wasEnabled && next.enabled) void this.connect();
    else this.deps.onChange();
  }

  get signedIn(): boolean { return !!this.oauth?.tokens(); }
  get pendingSignIn(): boolean { return !!this.callback; }

  connect(): Promise<void> {
    if (this.retired || !this.config.enabled) return Promise.resolve();
    return this.connecting ??= this.open().finally(() => { this.connecting = undefined; });
  }

  async reconnect(): Promise<void> {
    await this.closeClient();
    await this.connect();
  }

  private async open(): Promise<void> {
    await this.closeClient();
    if (this.retired) return;
    this.setStatus("connecting");
    const secrets = this.deps.store.get(this.config.key);
    const transport = this.config.transport.type === "stdio"
      ? new StdioClientTransport({
        command: this.config.transport.command, args: this.config.transport.args,
        ...(this.config.transport.cwd ? { cwd: this.config.transport.cwd } : {}),
        // The SDK adds only a safe default set (PATH, HOME, TEMP...) to this env.
        env: secrets.env, stderr: "pipe",
      })
      : new StreamableHTTPClientTransport(new URL(this.config.transport.url), {
        authProvider: this.oauth, requestInit: { headers: secrets.headers },
      });
    this.stderr = "";
    if (transport instanceof StdioClientTransport) transport.stderr?.on("data", chunk => { this.stderr = (this.stderr + String(chunk)).slice(-2000); });
    const client = new Client({ name: "learnharness-mcp-servers", version: this.deps.clientVersion }, {
      listChanged: { tools: { autoRefresh: false, onChanged: () => { void this.refreshTools(client).catch(() => {}); } } },
    });
    client.onclose = () => {
      if (this.client !== client) return;
      this.client = undefined;
      if (this.status === "ready") this.setStatus("idle");
    };
    this.client = client;
    this.transport = transport;
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
      this.instructions = client.getInstructions();
      await this.refreshTools(client);
      this.setStatus("ready");
    } catch (error) {
      if (this.client === client) this.client = undefined;
      await client.close().catch(() => {});
      if (error instanceof UnauthorizedError) this.setStatus("auth-required");
      else this.setStatus("error", this.describe(error));
    }
  }

  private async refreshTools(client: Client): Promise<void> {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    if (this.client !== client) return;
    this.tools = tools;
    this.deps.onChange();
  }

  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    if (this.retired) throw new Error(`${this.config.label} was removed or changed in MCP servers settings. Its current tools arrive with the next message.`);
    if (!this.config.enabled) throw new Error(`${this.config.label} is turned off in MCP servers settings.`);
    if (!this.client) await this.connect();
    if (!this.client) throw this.status === "auth-required" ? this.authError() : new Error(`${this.config.label} is unavailable: ${this.error ?? "it is not connected"}.`);
    try {
      // On a 401 the SDK refreshes or re-authorises by itself; a failure surfaces as UnauthorizedError.
      const result = await this.client.callTool({ name, arguments: args }, undefined, { signal, timeout: this.config.timeoutMs, resetTimeoutOnProgress: true });
      if (this.status !== "ready") this.setStatus("ready");
      return result;
    } catch (error) {
      if (error instanceof UnauthorizedError) { this.setStatus("auth-required"); throw this.authError(); }
      throw error;
    }
  }

  private authError(): AuthRequiredError {
    return new AuthRequiredError(`${this.config.label} needs sign-in. Call mcp_servers_sign_in with server "${this.config.key}", wait for it to finish, then retry this call.`);
  }

  /** Start browser sign-in: returns the authorisation URL to open, or null when the
   * SDK could authorise silently (for example with a refreshed token). */
  async signIn(): Promise<string | null> {
    const oauth = this.oauth;
    if (!oauth) throw new Error(`${this.config.label} is not an HTTP server.`);
    if (this.retired || !this.config.enabled) throw new Error(`${this.config.label} is turned off.`);
    // The code must be exchanged on the transport that produced the URL; start over without it.
    if (!oauth.pendingUrl || !(this.transport instanceof StreamableHTTPClientTransport)) {
      oauth.pendingUrl = undefined;
      await this.connect();
      if (this.status === "ready") return null;
      if (!oauth.pendingUrl) throw new Error(this.error ?? `${this.config.label} did not offer a sign-in page.`);
    }
    const transport = this.transport;
    if (!(transport instanceof StreamableHTTPClientTransport)) throw new Error("No sign-in is in progress.");
    if (!this.callback) {
      this.callback = await listenForCallback(oauth, async code => {
        await transport.finishAuth(code);
        oauth.pendingUrl = undefined;
        // The listener replies to the browser and closes itself; just forget it here.
        if (this.callbackTimer) clearTimeout(this.callbackTimer);
        this.callback = this.callbackTimer = undefined;
        void this.reconnect();
      });
      this.callbackTimer = setTimeout(() => { this.stopCallback(); this.deps.onChange(); }, SIGN_IN_WINDOW_MS);
      this.callbackTimer.unref();
      this.deps.onChange();
    }
    return oauth.pendingUrl!.href;
  }

  async signOut(): Promise<void> {
    this.stopCallback();
    this.oauth?.signOut();
    await this.closeClient();
    this.setStatus(this.config.enabled ? "idle" : "disabled");
  }

  /** Resolve when the server is ready, or reject on abort or timeout. */
  waitUntilReady(signal: AbortSignal, timeoutMs: number): Promise<void> {
    if (this.status === "ready") return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); this.readyWaiters.delete(ready); };
      const ready = () => { done(); resolve(); };
      const abort = () => { done(); reject(signal.reason ?? new Error("Cancelled")); };
      const timer = setTimeout(() => { done(); reject(new Error(`Sign-in to ${this.config.label} was not completed in time.`)); }, timeoutMs);
      this.readyWaiters.add(ready);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  /** Turned off in settings: disconnect, keep tokens and cached tools. */
  async disable(): Promise<void> {
    await this.close();
    this.setStatus("disabled");
  }

  /** Removed or replaced in settings: never connect again, so a tool a turn still
   * holds fails instead of reopening the server. */
  retire(): Promise<void> {
    this.retired = true;
    return this.close();
  }

  async close(): Promise<void> {
    this.stopCallback();
    await this.closeClient();
  }

  private stopCallback(): void {
    if (this.callbackTimer) clearTimeout(this.callbackTimer);
    this.callback?.close();
    this.callback = undefined;
    this.callbackTimer = undefined;
  }

  private async closeClient(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.transport = undefined;
    if (client) await client.close().catch(() => {});
  }

  private setStatus(status: Status, error?: string): void {
    this.status = status;
    this.error = error;
    if (status === "ready") for (const resolve of [...this.readyWaiters]) resolve();
    this.deps.onChange();
  }

  private describe(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    const stderr = this.stderr.trim();
    return stderr ? `${message}\n${stderr}` : message;
  }
}
