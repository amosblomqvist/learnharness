# Connect an agent to LearnHarness

The MCP server gives external agents read-only access to your sessions, graded question/practice results, imported sources, and knowledge graph. You can run it automatically over loopback HTTP while LearnHarness is open, or spawn it via stdio while the app is closed. It does not call a model or modify learning data.

## Start with the app (loopback HTTP)

Open **Settings → Integrations** and turn on **Start MCP server when LearnHarness opens** (off by default).

- **Works everywhere:** The loopback Streamable HTTP listener runs inside the LearnHarness server process, so it works in `npm run dev`, `npm start`, and the packaged desktop app without a source checkout or `scripts/lh-mcp.mjs`.
- **Port and lifecycle:** Defaults to port `3333` (`1024–65535`) on `127.0.0.1` (`http://127.0.0.1:<port>/mcp`). It closes when LearnHarness exits, and startup port conflicts or credential errors appear in **Settings → Integrations** without blocking app startup.
- **Token storage:** On first enable, LearnHarness generates a random 64-character hex bearer token and stores it in `mcp-credentials.json` inside the active data folder (`0600`). It is never written to `settings.json` and never readable through MCP tools. Use **Copy token**, **Reveal token**, and **Regenerate** in **Settings → Integrations**.

## Start the server (standalone stdio)

Use a source checkout with its Node dependencies installed. Run the entry script with Node 22 or newer:

```sh
node /absolute/path/to/learnharness/scripts/lh-mcp.mjs
```

Only MCP messages go to stdout; startup information and errors go to stderr. You can also run `npm run --silent mcp -- --data-dir /absolute/path/to/data` from the repository (in client configs, point directly to `scripts/lh-mcp.mjs` so npm's banner does not interfere with stdio JSON-RPC).

The server selects the data directory in this order:

1. `--data-dir PATH`
2. `LH_DATA_DIR`
3. The desktop app's default data folder, used only when it exists:
   - macOS: `~/Library/Application Support/LearnHarness/data`
   - Linux: `~/.config/LearnHarness/data`
   - Windows: `%APPDATA%/LearnHarness/data`
4. `<repository>/data`

To run the standalone Streamable HTTP listener directly:

```sh
LH_MCP_TOKEN="$(openssl rand -hex 32)" node /absolute/path/to/learnharness/scripts/lh-mcp.mjs --http --port 3333
```

HTTP binds strictly to `127.0.0.1`, refuses requests with an `Origin` header (`403`), and requires `Authorization: Bearer <token>`.

## Tools and resources

- `list_sessions`, `search_sessions`: filter sessions by kind (`teach` | `practice`), UTC creation date, or text; reports unreadable files in `skipped`.
- `get_session`, `get_session_results`: read learner-visible session Markdown or structured question/confidence/practice outcomes.
- `list_sources`, `read_source`: list imported sources and read registered UTF-8 text sources (symlinks, sensitive paths, binaries, and files >5 MiB are refused).
- `graph_search`, `get_graph_node`: search merged knowledge graph nodes and inspect reasoning chains.
- Resource template: `learnharness://session/{id}`.

All outputs strip embedded base64 images and paginate by character cursor (`nextCursor`).
