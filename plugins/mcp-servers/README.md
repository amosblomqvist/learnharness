# MCP servers

Connect your own [MCP](https://modelcontextprotocol.io) servers to LearnHarness and give
their tools to the teacher and practice agents. A server can be a local command (stdio)
or a web URL (streamable HTTP), including servers that need OAuth sign-in.

**Add only servers you trust.** A server receives whatever the agent sends it, which can
include lesson content and your messages. Local servers run as programs on this computer
with your user permissions; they are not sandboxed.

## Core plugin

Enable MCP servers in **Settings → Core plugins**, then open its settings page. Its code
ships and updates with the app. `mcp-servers` is a reserved Core ID: do not install this
source as a Community copy.

## Adding servers

- **Add server:** a local command with arguments, working directory and environment
  variables, or a URL with optional headers.
- **Import JSON:** paste an `mcpServers` block in the format Claude Desktop and Claude
  Code use. Entries with `command` become local servers and entries with `url` become
  web servers. The legacy SSE transport is not supported.

When you add a server you choose **Read-only tools** (preselected: tools the server marks
with `readOnlyHint`) or **All tools**. You can switch single tools on or off later.

A new server is offered to the **teacher** and **practice** agents. The **prober** and
**free** agents are off by default: outside lookups during assessment could reveal
answers, and free-form sessions do not follow a lesson plan. Each server has its own
agent switches.

Tools are named `<prefix>_<tool>`, where the prefix defaults to the server key. A tool
whose name collides with another is not offered, and the reason is shown on the server
card. If a switched-on tool has an input schema the app rejects, the app drops all MCP
tools for that message and shows a plugin warning; switch that tool off to fix it.

## Sign-in

Web servers that need OAuth use the MCP SDK's flow: discovery, dynamic client
registration and PKCE, with a callback on `127.0.0.1`. Start sign-in with **Sign in** on
the server card. Nothing opens a browser by itself.

Tokens refresh automatically when the server reports them expired. A temporary refresh
failure keeps your sign-in; you are asked to sign in again only when the server rejects
the refresh token. If a tool needs sign-in during a lesson, the agent shows a **Sign in**
button in the chat and continues once you have signed in.

## What agents receive

- The tools you have switched on, with the server's descriptions.
- A short note about external tools and, unless switched off per server, the server's own
  MCP `instructions` in the system prompt.
- Results up to 100 KB of text and 5 MB of images per call; anything beyond is cut off
  with a visible marker.

Tools from a server that is down stay listed; a call reconnects, and fails with a clear
message if the server is still unavailable. Changes apply from the next agent turn.

MCP resources, prompts and sampling are not supported.

## Files

In `<learning data>/core-plugin-data/mcp-servers/`:

| File | Contents |
| --- | --- |
| `servers.json` | Server settings, without secret values. |
| `credentials.json` | Environment variable and header values, and OAuth tokens. Plain text with owner-only permissions. |
| `cache.json` | The last known tools and instructions of each server. |

Local servers get only a minimal environment (such as `PATH`, home and temporary
directories) plus the variables you set for them, never the app's own environment.

## Development

```sh
npm run sdk && npm ci   # or: npm run plugins:setup from the repository root
npm run typecheck
npm test                # unit tests and fake stdio / HTTP + OAuth servers
npm run build
```
