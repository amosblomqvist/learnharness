# Activities workspace storage and lifecycle

This document records what the Activities catalog shows, the host storage contract, plugin mode architecture, and lifecycle rules for Activities workspaces (Phases 1–7).

## What the catalog shows

The Activities page (`/activities`) lists two kinds of cards.

**Modes.** Each mode a plugin registers with `ctx.registerMode()` gets a card. Launching it creates a workspace. The rest of this document covers modes and workspaces.

**Plugin entry points.** A community plugin that places a sidebar action can show that action as a card here instead of as a sidebar button. A plugin is eligible when all three hold:

- its origin is `community`, since core plugins always stay in the sidebar,
- it is active,
- it has at least one `placeAction({ location: "sidebar" })` placement.

Each eligible plugin gets an "Entry point" row on its detail page in Settings → Plugins, with two options, Sidebar and Activities. The default is Activities. The setting is stored as `general.sidebarPlugins`, the list of plugin IDs the user keeps in the sidebar. An eligible plugin whose ID is absent from the list goes to Activities. The logic lives in `src/core/plugin-entry-points.ts`.

When a plugin is in Activities, the host hides its sidebar buttons and shows each of its sidebar placements as one card. The card shows the action's `name` and `icon`, the plugin's manifest `name` and `description`, and a "Plugin" badge. Readme opens the plugin's `README.md` in a dialog. Without one, the dialog shows the manifest name and description. Open, on the card or in that dialog, runs the same action the sidebar button would run, with the same context, `{ placement: "sidebar", surface: "sidebar" }`. The action's `disabled` predicate is evaluated with that context, and a busy action disables its card.

Plugin cards sit in the catalog's Topic filter under "Plugins". Picking that topic shows only plugin cards. Plugin cards have no difficulty, so picking any difficulty other than "all" hides them. Search matches the action name, plugin name and description.

When Activities is turned off in Settings → General, every plugin returns to the sidebar regardless of `general.sidebarPlugins`. The Entry point selector stays visible but disabled, with a note to turn Activities on.

## Plugin page entries

A plugin card can add one entry for its plugin to the sidebar list, next to chats and workspaces. The host adds it when the user opens the card and the action calls `app.openView` while its run is still pending. `app.openView` only opens pages of the calling plugin, so the entry always belongs to the plugin whose card was opened.

Each plugin gets at most one entry, and every page of the plugin opens inside it. The entry stores the last page opened, as a view ID. Clicking the entry goes to `/plugins/<pluginId>/<viewId>` and does not run the action again. The row stays highlighted on any page of that plugin. Opening another page of the plugin updates the stored view ID, but only when an entry already exists.

A new entry goes at the root of the list, like a new workspace. Its title is the plugin's manifest `name`, and its icon is the plugin's sidebar action icon, or a puzzle icon when that action is not loaded. The row behaves like a workspace row: rename, move into folders, drag to reorder, archive and restore (from the Archive page too), and delete. Delete removes the list entry only. The plugin and its data stay, and the host calls no plugin code.

Opening the card again restores an archived entry, recreates a deleted one, and keeps the existing title. The host adds no entry in these cases:

- the user opens the plugin from its sidebar button,
- the action opens no page,
- the action calls `app.openView` after its returned promise has resolved.

Moving the plugin back to Sidebar, or turning Activities off, leaves the entry in place, and it still works. When the plugin is disabled or uninstalled, the entry shows as unavailable with the same `plugin-disabled` and `plugin-missing` states as workspaces.

Storage and API:

- Records live in one file, `PATHS.data/plugin-pages/pages.json`, parsed by `src/core/plugin-pages.ts` and written atomically by `src/store/plugin-pages.ts`. Sync includes the `plugin-pages` directory. IDs have the `plugin_page_` prefix and a UUID. The file holds at most one record per plugin.
- The organization key is `plugin-page:<id>`, and the directory lists entries with kind `plugin-page`.
- `POST /api/plugin-pages` with `{ pluginId, viewId, title? }` creates the plugin's entry or updates its view ID, un-archives it, and returns `{ entry }`. `PATCH /api/plugin-pages/[id]` takes `{ title?, viewId? }`. `DELETE /api/plugin-pages/[id]` removes the record and its organization entry. Each change emits `workspaces-changed`.
- In the browser, the catalog passes a run-scoped `PluginActionLaunch` (`components/plugin-manager.ts`) to `runAction`. Its `onOpenView` calls `ensurePluginPage` in `components/plugin-pages-client.ts`. `components/plugin-view.tsx` calls `syncPluginPageView` to keep the stored view ID current, and `components/plugin-page-row.tsx` renders the row.

## Renamed from Study Hub

Activities was called Study Hub. Old links still work:

- `next.config.ts` redirects `/study-hub` to `/activities` with a permanent redirect.
- The settings loader reads a stored `general.studyHub` boolean as `general.activities`. When both keys are present, `activities` wins.
- A keymap override stored under the old `toggle-study-hub` action ID is read as `toggle-activities` (default `Mod+Shift+H`). When both IDs are stored, the new one wins.

## Keep workspace data separate

The host stores workspace metadata under `PATHS.data/workspaces/`. Each workspace has one JSON record named `<workspace-id>.json`. `index.json` stores the schema version and the ordered list of workspace IDs. It does not copy titles, plugin IDs, mode IDs, or timestamps.

The workspace record owns the host metadata: its ID, plugin ID, mode ID, title, creation time, and update time. The record has its own schema version. A plugin owns its domain state. The host does not interpret or rewrite that state.

Plugin-owned state is stored under the owning plugin's writable data directory:
`<learning data>/plugin-data/<plugin-id>/workspaces/<workspace-id>/<key>.json`
Each value is limited to 1 MiB and must be valid JSON.

Workspace records never use chat IDs, chat files, or chat transcripts. Workspaces and chats are peers in the mixed sidebar organization tree (`OrganizationV2`), but their underlying storage engines remain strictly separated.

## Keep IDs safe and stable

The host generates IDs with the `workspace_` prefix and a UUID (`parseWorkspaceId`). Plugin IDs use the standard lowercase hyphen pattern. Mode IDs use 1 to 128 ASCII letters, digits, periods, underscores, or hyphens, starting with a letter or digit.

Workspace titles are trimmed and limited to 200 characters. Timestamps use normalized ISO format. The parser rejects unknown fields and unsupported schema versions. A write never replaces a record or index that this app cannot parse.

## Write one file at a time

The store uses `writeFileAtomicSync` for each record and for `index.json`. Workspace creation writes the record first, then adds its ID to the index. If the index write fails, the record remains an orphan. A normal list does not include it.

The index controls normal directory membership. Each record controls its own metadata. The two files cannot be committed as one filesystem transaction, so the store reports inconsistencies instead of repairing them during a read.

- `list()` returns valid indexed workspaces and per-record issues. A missing, invalid, or unreadable record does not prevent other workspaces from loading. An invalid or newer index stops the operation because its membership list cannot be trusted.
- `inspect()` reports orphan IDs, missing IDs, invalid orphan IDs, invalid record IDs, and unreadable record IDs. It does not write files.
- `recoverOrphan(id)` adds a valid orphan to the index after an explicit request.
- `removeMissingReference(id)` removes an indexed ID only when its record is confirmed missing.

Deleting a listed workspace follows a phased resilient process:
1. State is deleted from disk.
2. The workspace ID is removed from `index.json`.
3. The metadata record is unlinked from disk.
If any step fails, an idempotent deletion journal records the progress so restart recovery can resume and complete the operation cleanly.

## Multi-Mode Plugin Registration

A single plugin backend can register multiple distinct modes using `ctx.registerMode(definition)`:
- Each mode must provide a stable, distinct `id`, `name`, `description`, `category`, and `initializeWorkspace` hook.
- Optional fields: `icon` (one of the host's supported Lucide identifiers: `BookOpen`, `Brain`, `Calculator`, `Code`, `FlaskConical`, `GraduationCap`, `Lightbulb`, `Network`, `Puzzle`, `Target`), `tags`, `difficulty`, `activityType`, `capabilities`.
- Duplicate mode IDs within the same plugin are rejected.
- Different plugins may use the same mode ID because mode identity is composed of `(pluginId, modeId)`.
- When `registerMode()` is invoked, it returns an idempotent unregister callback.

Frontend renderers are registered explicitly with `ctx.registerModeRenderer(pluginId, modeId, renderer)`:
- `renderer.mount(container, { workspace, storage, signal, setTitle })` mounts the workspace UI.
- The returned cleanup function or `signal` abort releases all DOM nodes, listeners, and pending timers on unmount.

## Instance Independence

Launching a mode multiple times creates distinct workspaces:
- Each launch receives a fresh, unique host `workspace_` ID.
- Storage operations through `context.storage` (`get`, `set`, `delete`) are strictly scoped to that workspace ID.
- Changes made in one workspace instance do not mutate or collide with other instances of the same or different modes.

## Lifecycle: Disabling, Uninstalling, and Re-enabling

1. **Plugin Disable**:
   - Disabling a plugin removes its modes from the active catalog (`host.modes()`).
   - Existing workspaces remain in the directory and sidebar.
   - On-disk workspace records and plugin-owned data are preserved.
   - Opening an existing workspace while its plugin is disabled displays an informative, accessible unavailable message explaining that enabling the plugin in Settings restores access.
   - Re-enabling the plugin restores catalog availability, resolves the workspace as `available`, and loads original data intact.

2. **Plugin Missing / Uninstalled**:
   - If a plugin is uninstalled or absent from disk, its workspaces remain in the directory with availability `plugin-missing`.
   - Host metadata and plugin data files are preserved.
   - The host does not perform automatic substitution or fallback to other modes.
   - Reinstalling the plugin restores access.

3. **Async Lifecycle Safety**:
   - Stale async registrations attempting to register modes after plugin deactivation or revocation are rejected.
   - Repeated cleanup calls are safe no-ops.

## Migration Notes

- **Plugin API v1 Compatibility**: Existing plugins that do not call `registerMode` or `registerModeRenderer` continue to load and function identically. `registerView()`, `placeAction()`, custom views, question/problem renderers, and plugin storage are completely unaffected.
- **Organization V2**: Workspaces and chats share the mixed directory structure. Workspaces are never stored in chat transcripts or chat JSON files.
- **Forward Compatibility & Versioning**: If a workspace record with an unknown newer version (e.g., version 2 or higher) is encountered on disk, the host store reports it as an invalid record issue and refuses destructive writes or renames, ensuring newer data formats are never corrupted by an older host.
