import type { PluginFrontendContext, PluginSettingsRow, PluginToolRenderProps } from "learnharness-plugin-api";
import type { ServerView, StateView } from "./backend.ts";
import type { AgentKind, ServerConfig, ToolMode } from "./config.ts";
import { SIGN_IN_TOOL } from "./config.ts";

type Ctx = PluginFrontendContext;
type Child = Node | string | false | null | undefined;

const AGENT_LABELS: Record<AgentKind, string> = { teacher: "Teacher", practice: "Practice", prober: "Prober (assessment)", free: "Free" };
const AGENT_DESCRIPTIONS: Partial<Record<AgentKind, string>> = {
  prober: "Off by default: outside lookups during assessment could reveal answers.",
  free: "Off by default: lets free-form sessions use this server's tools.",
};
const STATUS: Record<ServerView["status"], { text: string; color?: string }> = {
  ready: { text: "Connected", color: "#16a34a" },
  connecting: { text: "Connecting" },
  idle: { text: "Not connected" },
  error: { text: "Error", color: "#dc2626" },
  "auth-required": { text: "Sign-in needed", color: "#d97706" },
  disabled: { text: "Off" },
};
export const TRUST_NOTE = "An MCP server receives whatever the agent sends it, which can include lesson content and your messages. "
  + "Local servers run as programs on this computer with your user permissions. Add only servers you trust.";

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  const { class: className, ...rest } = props;
  if (className) element.className = className;
  Object.assign(element, rest);
  for (const child of children) if (child) element.append(child);
  return element;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
/** Parse `NAME=value` (env) or `Name: value` (headers) lines. */
function pairs(text: string, separator: "=" | ":"): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of lines(text)) {
    const index = line.indexOf(separator);
    if (index < 1) throw new Error(`Expected NAME${separator}value, got: ${line}`);
    result[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return result;
}

function openSignIn(url: string | null, note: HTMLElement): void {
  note.replaceChildren();
  if (!url) { note.textContent = "Signed in."; return; }
  window.open(url, "_blank", "noopener");
  note.append("A sign-in page should have opened in your browser. If not, ", h("a", { href: url, target: "_blank", rel: "noopener" }, "open it here"), ".");
}

function settings(ctx: Ctx) {
  return (container: HTMLElement, signal: AbortSignal) => {
    const root = h("div", { class: "mcp-servers" });
    container.append(root);
    let renderScope: AbortController | undefined;
    let generation = 0;

    const call = async <T>(operation: string, input?: unknown): Promise<T> => {
      const result = await ctx.call<T>(operation, input);
      void reload();
      return result;
    };
    const reload = async () => {
      const mine = ++generation;
      try {
        const state = await ctx.call<StateView>("state");
        if (mine === generation && !signal.aborted) render(state);
      } catch (error) {
        if (mine === generation && !signal.aborted) root.replaceChildren(h("p", { class: "mcp-error" }, errorText(error)));
      }
    };

    function render(state: StateView) {
      renderScope?.abort();
      renderScope = new AbortController();
      const scope = AbortSignal.any([signal, renderScope.signal]);
      const actions = h("div", { class: "mcp-actions" });
      ctx.ui.mountButton(actions, { label: "Add server", onClick: () => editDialog(undefined) }, { signal: scope });
      ctx.ui.mountButton(actions, { label: "Import JSON", variant: "outline", onClick: () => importDialog() }, { signal: scope });
      root.replaceChildren(
        h("p", { class: "mcp-muted" }, "Give the teacher and practice agents tools from MCP servers: local commands or web URLs."),
        h("p", { class: "mcp-trust" }, TRUST_NOTE),
        ...(state.configError ? [h("p", { class: "mcp-error" }, state.configError)] : []),
        actions,
        ...state.servers.map(server => card(server, scope)),
        h("p", { class: "mcp-muted" }, `Settings and secrets are stored in ${state.dataDirectory}.`),
      );
    }

    function card(server: ServerView, scope: AbortSignal): HTMLElement {
      const { config } = server;
      const badge = h("span");
      ctx.ui.mountBadge(badge, STATUS[server.status], { signal: scope });
      const where = config.transport.type === "stdio" ? [config.transport.command, ...config.transport.args].join(" ") : config.transport.url;
      const note = h("p", { class: "mcp-muted" });
      const buttons = h("div", { class: "mcp-actions" });
      if (config.transport.type === "http" && config.enabled) {
        if (!server.signedIn || server.status === "auth-required") {
          ctx.ui.mountButton(buttons, { label: "Sign in", size: "sm", onClick: async () => openSignIn((await call<{ url: string | null }>("sign-in", { key: config.key })).url, note) }, { signal: scope });
        } else ctx.ui.mountButton(buttons, { label: "Sign out", size: "sm", variant: "outline", onClick: () => call("sign-out", { key: config.key }) }, { signal: scope });
      }
      if (config.enabled) ctx.ui.mountButton(buttons, { label: "Reconnect", size: "sm", variant: "outline", onClick: () => call("reconnect", { key: config.key }) }, { signal: scope });
      ctx.ui.mountButton(buttons, { label: "Edit", size: "sm", variant: "outline", onClick: () => editDialog(config) }, { signal: scope });
      ctx.ui.mountButton(buttons, { label: "Remove", size: "sm", variant: "destructive", onClick: async () => {
        if (window.confirm(`Remove ${config.label}? Its saved secrets and sign-in are deleted too.`)) await call("remove-server", { key: config.key });
      } }, { signal: scope });

      const rows = h("div");
      const patch = async (value: Partial<ServerConfig>) => { await call("update-server", { key: config.key, patch: value }); };
      const settingsRows: PluginSettingsRow[] = [
        { key: "enabled", type: "toggle", label: "On", value: config.enabled, onChange: enabled => patch({ enabled }) },
        ...(["teacher", "practice", "prober", "free"] as const).map(agent => ({
          key: `agent-${agent}`, type: "toggle" as const, label: AGENT_LABELS[agent], value: config.agents.includes(agent),
          ...(AGENT_DESCRIPTIONS[agent] ? { description: AGENT_DESCRIPTIONS[agent] } : {}),
          onChange: (on: boolean) => patch({ agents: on ? [...config.agents, agent] : config.agents.filter(item => item !== agent) }),
        })),
        { key: "toolMode", type: "dropdown", label: "Tools", value: config.toolMode,
          options: [{ value: "read-only", label: "Read-only tools" }, { value: "all", label: "All tools" }],
          description: "Read-only means tools the server marks as not changing anything. You can switch single tools below.",
          onChange: toolMode => patch({ toolMode: toolMode as ToolMode, toolOverrides: {} }) },
        { key: "instructions", type: "toggle", label: "Add the server's instructions to the prompt", value: config.instructions, onChange: instructions => patch({ instructions }) },
      ];
      ctx.ui.mountSettingsRows(rows, { rows: settingsRows }, { signal: scope });

      const offered = server.tools.filter(tool => tool.name).length;
      const tools = h("details", { class: "mcp-tools" }, h("summary", {}, `${offered} of ${server.tools.length} tools offered to agents`),
        ...server.tools.map(tool => {
          const box = h("input", { type: "checkbox", checked: tool.enabled });
          box.addEventListener("change", () => {
            const fallback = config.toolMode === "all" || tool.readOnly;
            const overrides = { ...config.toolOverrides };
            if (box.checked === fallback) delete overrides[tool.mcpName]; else overrides[tool.mcpName] = box.checked;
            void patch({ toolOverrides: overrides });
          });
          return h("label", { class: "mcp-tool" }, box, h("span", {}, tool.name ?? tool.mcpName),
            h("span", { class: "mcp-muted" }, tool.readOnly ? " read-only" : " can change data"),
            tool.skipped && h("span", { class: "mcp-error" }, ` Not offered: ${tool.skipped}`));
        }));

      return h("section", { class: "mcp-card" },
        h("div", { class: "mcp-card-head" }, h("strong", {}, config.label), badge),
        h("p", { class: "mcp-muted mcp-where" }, where),
        server.error && h("pre", { class: "mcp-error" }, server.error),
        buttons, note, rows, tools);
    }

    /** Add (no config) or edit a server. Secret values are never sent to the page:
     * edit shows their names, and a blank value keeps the saved one. */
    function editDialog(config: ServerConfig | undefined) {
      const editing = !!config;
      const t = config?.transport;
      const field = (label: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, hint?: string) =>
        h("label", { class: "mcp-field" }, h("span", {}, label), input, hint && h("small", { class: "mcp-muted" }, hint));
      const key = h("input", { value: config?.key ?? "", disabled: editing, placeholder: "my-server" });
      const label = h("input", { value: config?.label ?? "" });
      const type = h("select", {}, h("option", { value: "stdio", textContent: "Local command (stdio)" }), h("option", { value: "http", textContent: "Web URL (streamable HTTP)" }));
      type.value = t?.type ?? "stdio";
      const command = h("input", { value: t?.type === "stdio" ? t.command : "" });
      const args = h("textarea", { rows: 3, value: t?.type === "stdio" ? t.args.join("\n") : "" });
      const cwd = h("input", { value: t?.type === "stdio" ? t.cwd ?? "" : "" });
      const env = h("textarea", { rows: 3, value: t?.type === "stdio" ? t.envKeys.map(name => `${name}=`).join("\n") : "" });
      const url = h("input", { value: t?.type === "http" ? t.url : "", placeholder: "https://example.com/mcp" });
      const headers = h("textarea", { rows: 2, value: t?.type === "http" ? t.headerKeys.map(name => `${name}: `).join("\n") : "" });
      const mode = h("select", {}, h("option", { value: "read-only", textContent: "Read-only tools" }), h("option", { value: "all", textContent: "All tools" }));
      const trust = h("input", { type: "checkbox" });
      const stdio = h("div", {}, field("Command", command), field("Arguments, one per line", args), field("Working directory (optional)", cwd),
        field("Environment variables, NAME=value per line", env, editing ? "Leave a value blank to keep the saved one." : "Stored in credentials.json, never in servers.json."));
      const http = h("div", {}, field("URL", url), field("Headers, Name: value per line (optional)", headers, "Most servers use sign-in instead of headers."));
      const sync = () => { stdio.hidden = type.value !== "stdio"; http.hidden = type.value !== "http"; };
      type.addEventListener("change", sync); sync();
      const error = h("p", { class: "mcp-error" });
      const buttons = h("div", { class: "mcp-actions" });
      const form = h("div", { class: "mcp-form" },
        h("h2", {}, editing ? `Edit ${config.label}` : "Add an MCP server"),
        field("Key", key, "Lowercase letters, digits, - or _. Tools are named <key>_<tool>."), field("Name", label),
        field("Connection", type), stdio, http,
        !editing && field("Tools to offer", mode, "You can change this and single tools later."),
        !editing && h("label", { class: "mcp-check" }, trust, h("span", {}, TRUST_NOTE)),
        error, buttons);
      const dialog = ctx.ui.openDialog({ title: editing ? "Edit MCP server" : "Add MCP server", content: form }, { signal });
      ctx.ui.mountButton(buttons, { label: editing ? "Save" : "Add", onClick: async () => {
        error.textContent = "";
        try {
          const transport = type.value === "stdio"
            ? { type: "stdio", command: command.value, args: lines(args.value), ...(cwd.value.trim() ? { cwd: cwd.value } : {}), env: pairs(env.value, "=") }
            : { type: "http", url: url.value, headers: pairs(headers.value, ":") };
          const server = { key: key.value.trim(), label: label.value, transport, ...(editing ? {
            agents: config.agents, toolMode: config.toolMode, instructions: config.instructions, enabled: config.enabled, prefix: config.prefix, timeoutMs: config.timeoutMs,
          } : { toolMode: mode.value }) };
          if (editing) await call("edit-server", { key: config.key, server });
          else await call("add-server", { server, acknowledged: trust.checked });
          dialog.dispose();
        } catch (failure) { error.textContent = errorText(failure); }
      } }, { signal });
      ctx.ui.mountButton(buttons, { label: "Cancel", variant: "outline", onClick: () => dialog.dispose() }, { signal });
    }

    function importDialog() {
      const json = h("textarea", { rows: 10, placeholder: "{\n  \"mcpServers\": {\n    \"name\": { \"command\": \"npx\", \"args\": [\"...\"] }\n  }\n}" });
      const mode = h("select", {}, h("option", { value: "read-only", textContent: "Read-only tools" }), h("option", { value: "all", textContent: "All tools" }));
      const trust = h("input", { type: "checkbox" });
      const result = h("div");
      const buttons = h("div", { class: "mcp-actions" });
      const form = h("div", { class: "mcp-form" },
        h("h2", {}, "Import MCP servers"),
        h("p", { class: "mcp-muted" }, "Paste an mcpServers block in the format Claude Desktop and Claude Code use."),
        json, h("label", { class: "mcp-field" }, h("span", {}, "Tools to offer"), mode),
        h("label", { class: "mcp-check" }, trust, h("span", {}, TRUST_NOTE)), result, buttons);
      const dialog = ctx.ui.openDialog({ title: "Import MCP servers", content: form }, { signal });
      ctx.ui.mountButton(buttons, { label: "Import", onClick: async () => {
        result.replaceChildren();
        try {
          const outcome = await call<{ imported: string[]; skipped: { name: string; reason: string }[] }>("import", { json: json.value, toolMode: mode.value, acknowledged: trust.checked });
          result.append(h("p", {}, outcome.imported.length ? `Imported: ${outcome.imported.join(", ")}.` : "Nothing was imported."),
            ...outcome.skipped.map(item => h("p", { class: "mcp-error" }, `${item.name}: ${item.reason}`)));
          if (!outcome.skipped.length) dialog.dispose();
        } catch (failure) { result.append(h("p", { class: "mcp-error" }, errorText(failure))); }
      } }, { signal });
      ctx.ui.mountButton(buttons, { label: "Close", variant: "outline", onClick: () => dialog.dispose() }, { signal });
    }

    const unsubscribe = [ctx.onNotification(event => { if (event.topic === "state") void reload(); }), ctx.onResync(() => void reload())];
    void reload();
    return () => { renderScope?.abort(); unsubscribe.forEach(dispose => dispose()); root.remove(); };
  };
}

/** The in-chat card for the sign-in tool: a button while the tool waits, then the outcome. */
function signInCard(ctx: Ctx) {
  return (container: HTMLElement, tool: PluginToolRenderProps) => {
    const input = tool.input as { server?: unknown } | undefined;
    const key = typeof input?.server === "string" ? input.server : "";
    const details = tool.output as { label?: string } | undefined;
    const name = details?.label ?? key;
    const card = h("div", { class: "mcp-signin" });
    container.append(card);
    if (tool.state === "output-available") card.append(`Signed in to ${name}.`);
    else if (tool.state === "output-error") card.append(h("span", { class: "mcp-error" }, tool.errorText ?? "Sign-in did not finish."));
    else if (tool.state === "input-streaming" || !key) card.append("Preparing sign-in…");
    else {
      const note = h("p", { class: "mcp-muted" });
      const button = h("span");
      card.append(h("p", {}, `${name} needs you to sign in before the agent can use it.`), button, note);
      ctx.ui.mountButton(button, { label: `Sign in to ${name}`, onClick: async () => {
        try { openSignIn((await ctx.call<{ url: string | null }>("sign-in", { key })).url, note); }
        catch (error) { note.textContent = errorText(error); }
      } }, { signal: tool.signal });
    }
    return () => card.remove();
  };
}

export function activate(ctx: Ctx) {
  ctx.registerSettings(settings(ctx));
  ctx.registerToolRenderer({ toolName: SIGN_IN_TOOL, mount: signInCard(ctx) });
}
