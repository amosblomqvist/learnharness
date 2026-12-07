# Build a LearnHarness plugin

Plugins are **trusted local code**, not sandboxed extensions. Backend modules run in
LearnHarness's Node server with filesystem/network access; frontends run in the app
page. Install only code you trust. The API does not expose provider credentials or
relax Electron renderer isolation.

This guide describes the matching source/build's API v1. API v1 can gain capabilities
without changing its API number. Use documentation/types matching the target app, and
set `minAppVersion` to a version that actually supplies every capability you use.
The downloaded skill's `bundle.json` identifies its producing app, API and SDK versions;
these are separate numbers, not interchangeable compatibility guarantees.

## Documentation map

| Need | Read |
| --- | --- |
| First plugin and installation | [Quick start](#quick-start), then [package layout](#package-and-installation) |
| Every public signature, property and supporting type | [Complete API reference](plugin-api/README.md) |
| Real projects and source reading routes | [Examples](plugin-examples.md) |
| Teaching questions and grading | [Question contract](plugin-question-contract.md) |
| Practice problems and processing | [Problem contract](plugin-problem-contract.md) |
| Submission interception, images and surfaces | [Session extensions](plugin-session-extension-contract.md) |
| Current session snapshots and drafts | [View context](plugin-view-context.md) |
| Controlled trees | [Tree contract](plugin-tree-contract.md) |
| Modal, menu, focus and Escape rules | [Interaction contract](dialog-overlay-contract.md) |
| Host ownership and implementation boundaries | [Architecture](plugin-architecture.md) |

The API reference is generated from the same public contracts as the portable SDK.
It indexes every public type and declared member, including overloads and referenced
local data/event types. Guides explain behavior and recovery; reference signatures
explain the exact shapes. Neither requires importing private app runtime modules.

## Quick start

The primary source-development workflow is to **clone into the app's plugins directory
and build there**. No LearnHarness repository clone is required.

1. Open **Settings → Community plugins**, exit Restricted mode, and use the folder button next to **Installed plugins** in the desktop app. In browser mode, find `plugins/` inside your LearnHarness data folder.
2. Clone the plugin's repository into `<plugins-directory>/<plugin-id>`. The folder
   name must match `id` in its manifest, which may differ from the repository name.
3. Follow the project's dependency setup, then run `npm run build` in that folder.
   The build writes directly to its `dist/`; no additional installation step is needed.
4. Refresh the list and enable the plugin. Restart LearnHarness after changing
   already-loaded code; Refresh discovers packages, not hot-reloaded JavaScript.

For a project that provides a lockfile and build script:

```sh
git clone <repository-url> "<plugins-directory>/my-plugin"
cd "<plugins-directory>/my-plugin"
npm ci
npm run build
```

Only build code you trust: dependency installation and build scripts execute local code.
LearnHarness itself runs no npm commands. Builds must preserve sibling `data/`.

For a new plugin, download and extract **Download authoring skill**, then give the whole
`learnharness-plugins/` folder to your coding agent and ask it to read `SKILL.md`. Its README
explains agent setup. The included SDK works without a LearnHarness checkout; plugin
build tools/dependencies are installed separately.

Start with **Hello** for the smallest plugin. Then use [the example reading routes](plugin-examples.md)
to explore **UI Showcase**, **Drawing Pad**, **Coding Questions**, **Flashcards** and
**Rich Code Blocks**. The skill includes their actual source projects, not parallel
example implementations. Managed Agent and Teaching Extension are focused recipes for
capabilities the larger projects do not demonstrate as directly.

Hello and the two focused recipes include no-build distributions that can be
[installed directly](#install-a-prebuilt-package); their exported manifests require the
producing app version in `bundle.json`. Official source-reference manifests remain
unchanged. Five official projects are Core plugins with reserved IDs: read their code,
not instructions to install unchanged Community copies. UI Showcase is a Community
developer gallery. Model-using recipes may incur cost when explicitly run. Nothing is
installed automatically; keep the skill together and never install the entire skill as
a plugin.

## Choose the extension point

| Goal | API / reference |
| --- | --- |
| Own screen and controls | `registerView`, actions, `ctx.ui` below |
| Act on selected tutor text | `registerSelectionAction` below |
| Dedicated plugin settings | `registerSettings` below |
| Inspect the current session, including unsent input | Session top-bar `context.view`; [view context](plugin-view-context.md) |
| Add instructions or tools to existing agents | `registerInstructions`, `registerTools` below |
| Add a checked argument to the host question and problem tools | `registerToolFields`; [plugin fields](#plugin-fields-on-the-host-question-tools) below |
| A new kind of teaching or practice session, or a record sessions extract into | Backend `registerSessionKind`, `registerRecordKind`; frontend `registerRecordView` below |
| Custom teaching question and editor | `registerQuestionType` + `registerQuestionRenderer`; [question contract](plugin-question-contract.md) |
| Custom practice problem and editor | `registerProblemType` + `registerProblemRenderer`; [problem contract](plugin-problem-contract.md) |
| Transform learner input or attach images | `registerSubmissionInterceptor`; [session extensions](plugin-session-extension-contract.md) |
| Cover the current page body | `ctx.ui.openSurface`; [surface contract](plugin-session-extension-contract.md#8-public-surface-contract) |
| Render code fences or tool results | `registerCodeBlock`, `registerToolRenderer` below |
| Display a controlled hierarchy | `ctx.ui.mountTree`; [tree contract](plugin-tree-contract.md) |
| Convert an uploaded PDF/text file | Frontend `ctx.documents.toMarkdown` below |
| Read saved learning records | Backend `ctx.learning` below |
| Call models, run conversations or result tasks | Backend `ctx.inference`, `ctx.agents`, `ctx.workers` below |

Feature contracts define lifecycle and acceptance rules; this guide is the entry point.
Browse the [complete API reference](plugin-api/README.md) for exact signatures and
cross-linked types. The canonical public contracts are in `src/core/plugins.ts`, `plugin-ui.ts`, `plugin-agents.ts`,
`plugin-workers.ts`, `plugin-questions.ts`, `plugin-problems.ts`, `plugin-submissions.ts`,
`plugin-view-context.ts` and `plugin-tree.ts` (all under `src/core/`). Use **type-only**
imports, never runtime imports of private host modules. The portable type-only SDK is
emitted by `node scripts/build-plugin-types.mjs`. Repository TypeScript plugins use a
local `.sdk/` and `npm run sdk`; outside a checkout, copy the extracted skill's
`types/` into `.sdk/` before dependency installation. For example,
use `"learnharness-plugin-api": "file:./.sdk"` in your development dependencies and
`import type { PluginFrontendContext } from "learnharness-plugin-api"` in TypeScript.
Supply the SDK package's declared peers when typechecking; do not import it at runtime.
Building the SDK requires a checkout; using the downloaded SDK does not. Pi native types
are intentionally part of API v1 and follow the app's pinned SDK, not arbitrary Pi versions.

## Package and installation

Community packages use this writable installation layout:

```text
<learning data>/plugins/my-plugin/
  package.json       # optional authoring configuration
  src/               # optional source; never a runtime fallback
  dist/              # required fixed runtime root
    manifest.json
    main.js          # optional browser ES module
    backend.cjs      # optional Node CommonJS module
    styles.css       # optional; requires a frontend entry
    assets/          # public distributable assets/modules
  data/              # persistent sibling; never distribute or serve it
```

A manifest has `apiVersion: 1`, lowercase-hyphen `id` matching the workspace folder,
`name`, numeric `x.y.z` `version` and `minAppVersion`; optional fields are `description`,
`author`, `main`, `backend` and `styles`. At least one of `main` or `backend` is required.
Entry filenames name files at the root of `dist/` with their required extensions, not
paths into source or data. Malformed/incompatible packages are reported without evaluation.

- Build directly into the project's `dist/`, not `dist/<id>/`. Bundle JavaScript
  dependencies; leave Node built-ins external in the CommonJS backend. The host does
  not install dependencies or rebuild native modules.
- Distribute built `dist/` **contents**, installing them into `<id>/dist/`, not `<id>/`.
  The no-build examples already contain this layout and can be copied as whole folders.
- Preserve `<id>/data/` when updating code. Build cleanup must remove only generated
  `dist/`, never the workspace or data. Refuse symlinked `dist/` and any misplaced
  `dist/data/` entry, including symlinks, before deleting/building.
- The plugin owns data schema/migrations; refuse to rewrite a newer format you do not
  understand. Reserve `data/agents/`, `data/tasks/` and `data/usage.jsonl` for host services.
- Newly discovered plugins default to disabled. Disabling does not delete data.
  Source-only projects and root-only manifests are not installable. There is no separate
  development registration, legacy-layout fallback, or hot code replacement.

Core and community plugins use the same APIs, but have separate code/data locations.
The app ships Flashcards, Coding Questions, Drawing Pad, Rich Code Blocks and Language
Learning as flat built packages in app `core-plugins/<id>/`, loaded directly without a user-data code
copy. Their writable settings/records live in `<learning data>/core-plugin-data/<id>/`.
Always use `ctx.directory` for code and `ctx.dataDirectory` for writable records; do not
infer one from the other. Core plugins update with the app and are managed in
**Settings → Core plugins**; all five start disabled, existing explicit choices survive
updates, and disabling never deletes data. Their IDs (`flashcards`, `coding-questions`,
`drawing-pad`, `rich-code-blocks`, `language-learning`) are reserved even if a core package is broken/missing.
Conflicting community folders are skipped with a diagnostic and are not modified.

Repository source stays in `plugins/`. `npm run plugins:build-core` builds the selected
catalog in `core-plugins.json` and stages generated packages. UI Showcase remains a
source/developer example, not a shipped core package. This build command never installs
or enables a package in a learning-data directory.

### Install a prebuilt package

For catalog distribution, upload a built ZIP asset to a stable public GitHub Release.
Use a version tag matching the manifest version (with optional `v` prefix); do not use
GitHub-generated source archives. The archive must contain built files at its root or
inside the exact `<plugin-id>/dist/` prefix. Only built root files and the `assets/`
tree are installed, not package wrappers, plugin data or nested documentation. Use
portable slash-separated paths and ordinary stored/deflated ZIP files (no links,
encryption, ZIP64 or conflicting names). Compressed downloads are capped at 16 MiB;
expanded entries at 48 MiB total and 16 MiB per file. No npm install or source build
runs on the user's machine. The manifest must match the listing's ID, version,
minimum app version and plugin API version. The website owns the community catalog;
listing requires a verified package and does not enable the plugin or endorse its code.

For manual installation, copy/extract the plugin so its built files occupy
`<plugins-directory>/<plugin-id>/dist/manifest.json` and sibling bundles/assets. The
included no-build examples already have the `<plugin-id>/dist/` layout: copy an example's
whole folder, refresh the list and enable it. No Node/npm setup is required for those
examples. Do not add an extra nested `dist/<plugin-id>/` layer.

When updating an existing plugin, replace only its `dist/` and preserve sibling `data/`.
Restart LearnHarness to load updates to already-loaded code.

### Develop outside the plugins directory

Keep the same project layout and build locally. Either copy the completed `dist/` into
`<plugins-directory>/<plugin-id>/dist/`, or use the portable local installer.

1. Copy `tools/install-plugin-local.mjs` from the extracted authoring skill into your
   project's `scripts/install-plugin-local.mjs`. In a LearnHarness checkout the same
   helper lives at `scripts/install-plugin-local.mjs`.
2. Add this script to the plugin's `package.json`, alongside its existing `build` script:

   ```json
   {
     "scripts": {
       "install:local": "npm run build && node scripts/install-plugin-local.mjs"
     }
   }
   ```

3. From the plugin project, supply the directory shown in Settings:

   ```sh
   npm run install:local -- "<plugins-directory>"
   ```

The command builds first. If the build fails, installation does not run. The helper uses
only Node built-ins, checks the built manifest/entry files, and installs under the
manifest's plugin ID. The supplied plugins directory must already exist. It does not
infer a profile or save configuration. The host still decides app compatibility and
reserved-ID admission when you refresh.

For updates, the helper stages a complete replacement before moving the previous `dist/`
aside; stale assets are removed rather than merged. If replacement fails, it restores the
previous package. If rollback itself fails, the error reports the preserved backup path.
Sibling `data/`, source files and enablement choices are untouched. Symlinked roots,
package entries or target paths and misplaced `dist/data/` are refused. Non-distributable
`data/`, `node_modules/`, `.git/` and credential files do not belong in `dist/`.

If source and installed `dist/` are already the same directory, the helper reports an
in-place build without copying. For that workflow, prefer plain `npm run build`.
Refresh/enable a new plugin afterwards; restart LearnHarness for already-loaded code.
The command does not automatically enable plugins or restart the app.

## Frontend lifecycle and navigation

```js
export function activate(ctx) {
  ctx.registerView({
    id: "library",
    name: "My library",
    mount(container, signal) {
      const button = ctx.ui.mountButton(container, {
        label: "Plugin settings", onClick: () => ctx.app.openSettings()
      }, { signal });
      return () => button.dispose();
    }
  });
  ctx.registerAction({
    id: "open-library", name: "Open my library",
    run: () => ctx.app.openView("library")
  });
  ctx.placeAction({ id: "library-sidebar", actionId: "open-library", location: "sidebar" });
}
```

Activation is once per enabled plugin **per window**. Returned cleanup and
`ctx.cleanup(fn)` run on disable. Register views/actions/settings during activation;
do not start side effects at module top level, because native modules remain cached.
View/action IDs are 1–128 ASCII letters, digits, dots, underscores or hyphens, starting
with a letter or digit. Display names are ordinary text.

A view mounts only the feature body. The host owns its top bar, title, placed actions,
overflow and settings gear. `mount(container, signal)` may return cleanup asynchronously;
departure/replacement/disable aborts its signal. Pass that **per-mount** signal to widgets,
not only the longer activation signal. Unmount React roots and release events/timers.
Use scoped CSS/theme variables (`--foreground`, `--background`, `--border`) and safe text
insertion; shared-page CSS is not sandboxed.

The view body scrolls in a bounded, full-width host viewport **below the top bar**,
with its scrollbar flush to the main pane's right edge. Long content must not move
the document, top bar or sidebar. Plugins may still provide their own bounded
scrollers; content that fits does not create a second host scrollbar. Page-body
surfaces are separate overlay siblings, not children of the background scroll viewport.

`ctx.app` exposes `pathname()`, `openSession(id)`, `openHome()`, `openView(id)` and
`openSettings()`; the latter two target this plugin. It exposes no private React context
or graph-selection internals.

### Actions

Register an action **before** placing it. An action has `id`, `name`, optional trusted
SVG `icon`, optional declarative `shortcut`, optional `disabled` boolean/context predicate, and `run(context)` (sync or
async). The host supplies button/tooltip, busy/repeat prevention and error reporting.
Use `ctx.refreshActions()` when plugin state changes a dynamic predicate.

Placements have independent IDs/unregister handles: `{ id, actionId, location }`.
`sidebar` shares the core action area; `graph` uses the graph action strip. `top-bar`
requires explicit `sessions: ["teaching", "practice"]` (either subset) and/or `views`
(this plugin's view IDs). Registration alone creates no navigation chrome.

| Context `placement` / `surface` | Additional fields |
| --- | --- |
| `top-bar` / `session` | `sessionId`, `kind`, opaque `surfaceTarget`, readonly `view` |
| `top-bar` / `plugin-view` | `pluginId`, `viewId` |
| `sidebar` / `sidebar` | None |
| `graph` / `graph` | None |
| `keyboard` / `session` | Same session fields, including a fresh readonly `view` |
| `keyboard` / `plugin-view` | `pluginId`, `viewId` |
| `keyboard` / `app` | Current `pathname` (other app pages) |

Session `context.view` is a fresh detached/frozen snapshot: full browser-native
`messages`, host-projected `transcript`, metadata/status, queued steers, retained
composer text and host-selected native/custom input, including displayed option order
and published unsent drafts. It stays bound to its original session/occurrence across
awaits. Reads never reveal input, flush dictation, save, process or submit. Disabled
predicates receive the same read-only shape; clicks capture anew. Respect supplied
reveal/availability flags when choosing learner-facing references: full history is
inspectable, not sanitized to currently painted prose. See the [view-context contract](plugin-view-context.md).

### Action shortcuts

Opt an existing action into Keyboard Settings and the shortcut cheat sheet:

```ts
ctx.registerAction({
  id: "open-board", name: "Open board",
  shortcut: {
    scope: { sessions: ["teaching", "practice"], views: ["board"] },
    defaultBinding: "mod+shift+d", // illustrative; omit to start unbound
  },
  run(context) {
    if (context.surface === "session") {
      // Keyboard and top-bar invocations both receive context.view.
    }
  },
});
```

`scope: "app"` explicitly enables an action across pages. Otherwise provide a nonempty
`sessions` and/or `views` scope; view IDs always belong to this plugin. Registration
captures a detached/frozen scope/default. Unregister/re-register to change them;
`refreshActions()` remains for dynamic enabled state, not shortcut metadata changes.
A shortcut requires no button placement, and actions without `shortcut` are unchanged.
Existing actions opting in must accept `placement: "keyboard"`, not assume `top-bar`.
App-wide actions still receive actual session/plugin-view context on those pages.

Bindings use the existing canonical `mod`, `alt`, `shift`, key order: `mod+shift+d`,
`alt+x`, `f8`, etc. `mod` accepts Ctrl or Cmd. Only single Mod/Alt chords and function
keys F1–F24 are supported. Escape/Tab/Enter combinations, bare typing/navigation keys,
sequences and OS-wide hotkeys are not supported. Existing typing-surface guards apply;
leaf editors get first refusal. Repeats, handled events and composition do not invoke
plugin actions. Invocation uses the existing disabled/busy/error-handled action runner.

App-wide means across pages, not through blocking UI. Dialogs, menus, native expanded
viewers and another plugin's foreground surface block shortcuts. An action remains
eligible over its own plugin's page-body surface, allowing a toggle to close it. Scope
still refers to the underlying active page. Navigation/retention never invokes an old
page's reader; session snapshots detach before the action runs and remain immutable
across awaits. One physical key cannot fall through a foreground closed by that key.

Settings lists registered shortcuts under plugin names, including unbound/conflicting
entries. Rebind assigns one chord; Clear saves unbound; Reset restores the optional
plugin default. Overrides share `lh:keymap` under `plugin:<pluginId>:<actionId>` and
survive disable/re-enable or temporary absence. Reset all also removes these overrides.
Only enabled/active registrations participate in dispatch/conflicts.

Core effective bindings always take precedence. Scope-overlapping competing plugin
defaults remain inactive with no load-order winner. Explicit plugin assignments beat
plugin defaults; Settings refuses core collisions and collisions with other explicit
plugin assignments without changing saved bindings. Conflicts use declared scope overlap,
not transient disabled/busy/focus state. Nonoverlapping scopes may share a chord. If
saved assignments conflict after scope changes or manual storage edits, affected
bindings fail closed and Settings explains the conflict. Clickable actions still work.

### Selection actions

When the learner selects tutor text in a teaching or practice session, the selection
toolbar shows **Cite** and **Ask**. A plugin can add its own buttons after them:

```ts
ctx.registerSelectionAction({
  id: "look-up", label: "Look up",
  ariaLabel: "Look up the selected words", // defaults to label
  icon: "<svg viewBox=\"0 0 24 24\">…</svg>", // trusted SVG; defaults to a puzzle icon
  disabledLabel: selection => (selection.text.length > 200 ? "Shorten selection" : null),
  async run(selection) {
    await ctx.call("look-up", { text: selection.text, sessionId: selection.sessionId });
  },
});
```

The toolbar shows only over the main session transcript, where Cite and Ask show. Plugin
buttons follow Cite and Ask in plugin order, then each plugin's registration order, and
the toolbar wraps onto more rows when they don't fit. Registration returns unregister;
invalid or duplicate IDs throw.

Each callback receives a frozen `PluginSelection`: the selected `text`, its `source`
(`{ kind: "message", messageId }` today; more kinds may be added), the text `selector`
(`start`, `end`, `prefix`, `suffix`), `sessionId` and `kind` (`"teaching"` or
`"practice"`). It contains no page nodes.

- `visible` and `disabledLabel` are optional and synchronous; the host calls them often
  (on every selection change and render), so keep them cheap. A nonempty string from `disabledLabel` replaces the label and
  disables the button. If either one throws, the button is hidden and the error is logged.
- A click closes the toolbar at once, like Cite and Ask. Return exactly `false` from
  `run` to keep it open. A returned promise closes it too, and `run` keeps going.
- A throw or rejection from `run` becomes the plugin's error, shown on its settings and
  view pages, not in the chat. Use `disabledLabel` for failures you can predict.
- The host sets no length limit on the selected text. There are no keyboard shortcuts
  for selection actions.
- Set the manifest's `minAppVersion` to an app version that has this API.

### Controlled host UI

All 15 `ctx.ui` methods take final `{ signal }` options and return a handle with
shallow `update(partialProps)` and idempotent `dispose()`. Replace whole nested props
when updating them. Abort/plugin disable disposes associated mounts/overlays. The
plugin owns values and persistence; feed accepted values back through `update`.

| Method | Main props |
| --- | --- |
| `mountModelPicker` | `value: {provider,id} \| undefined`, `onChange`, optional `disabled` |
| `mountThinkingPicker` | `model`, `value: ThinkingLevel \| undefined`, `onChange`, optional `disabled` |
| `mountKnowledgePicker` | `value: readonly string[]`, `onChange`, optional `disabled` |
| `mountComposer` | `value`, `onChange`, `onSend`; optional `busy`, `onStop`, `canSend`, `placeholder`, `autoFocus` |
| `mountDictation` | `onTranscript`, optional `disabled`; extra handle methods `toggle`, `finish`, `cancel` |
| `mountStandardComposer` | `{composer,model,thinking,dictation}` using independent control props |
| `mountButton` | `label`, `onClick`; optional `icon`, `iconOnly`, `disabled`, `variant`, `colors`, `size`, `title` |
| `mountBadge` | `text`, optional `color` |
| `mountSettingsRows` | `{rows}` as described below |
| `mountWorkerResult` | `label`, terminal `status`, `text`; optional `content`, `presentation` |
| `mountMarkdown` | `text` (complete static Markdown) |
| `mountTree` | Accessible `label`, controlled `rows`; optional `header`, trailing `columns` |
| `openMenu` | `items: [{key,label,onSelect,disabled?}]`; optional `label`, `preferredSide`, `onClose` |
| `openDialog` | Accessible `title`, `content`, optional `onClose` |
| `openSurface` | Accessible `title`, `content`; optional `background`, `onClose`; optional explicit native-view target |

Mount methods take a container before props; `openMenu` takes an anchor. See the types
for complete signatures. Callbacks may be async; errors surface rather than count as success.

Calling `openMenu` again from the same UI owner with the exact same anchor element
closes the existing menu instead of stacking another one, even before it renders.
The existing menu's latest `onClose` runs once; the closing call returns an inert
handle and does not use its incoming props or callback. Other UI owners and anchors
remain independent. Outside clicks (including other buttons), menu actions and Escape
keep their existing dismissal rules; only Escape restores anchor focus. Explicit
handle disposal and caller/plugin/surface expiry remain disposal, without `onClose`.

**Writing controls.** Model/thinking pickers use the host catalog without changing core
defaults or choosing fallback models. Their compact typography is self-contained. The
standalone composer is a bare input; the standard preset frames only text entry, with
controls below. It excludes usage meters, practice controls, attachments and default
file/drop behavior. The preset finishes dictation before send; independent controls
must coordinate it themselves.

Dictation has one recording owner per window. A competing start reports
`Dictation is active elsewhere`. Speech goes only to the supplied `onTranscript`, not a
hidden native composer. Focused controls own matching shortcuts; one Escape must not
also cancel another layer's recording. `finish()` awaits delivery; `cancel()` cancels.

**Buttons.** `icon` is trusted SVG markup, not a sanitizer/DOM/custom-renderer slot.
It precedes the required label. `iconOnly: true` hides text and uses `label` as the
accessible name; both icon and label must be nonblank. `size` controls geometry only;
`title` does not appear automatically. Invalid live updates reject atomically; removing
an icon also requires clearing `iconOnly`.

`variant: "custom"` allows colors without overriding geometry/activation. Optional
`colors` slots are normal `background`, `text`, `border`; `hover`, `active`, `disabled`
objects with the same slots; and `focusVisible` with those slots plus `ring`.
Overrides cascade per property: disabled > active > focus-visible > hover > normal.
Normal fallbacks are native primary colors with a reserved transparent 1px border.
Native focus ring geometry, pointer blocking and disabled 50% opacity remain.

Colors must be nonblank browser-supported CSS colors (variables/expressions allowed).
Unknown slots/shapes/syntax reject atomically; variable resolution/contrast remain the
plugin's responsibility. Colors validate on every variant but apply only to `custom`.
Set `colors: undefined` to restore fallbacks; updating `colors` replaces the whole palette.
There are no arbitrary CSS, geometry or keyboard overrides.

**Badges.** `text` is plain text, not a grade enum or Markdown. Optional `color` sets
text and a `color-mix(in oklab, color 15%, transparent)` background; omission is neutral.
Invalid types/color syntax (including CSS-wide keywords) reject atomically. No scoring,
persistence, click behavior or live announcement is implied.

**Markdown.** `mountMarkdown` uses the actual shared host pipeline for math, highlighted
code, tables, callouts, Mermaid, images and typography, with built-ins only: registered
plugin fence renderers do not run. It omits auxiliary copy/download/retry/expand/zoom/
disclosure controls. Links retain native new-tab behavior with `noopener noreferrer`;
invalid Mermaid shows its error/source directly. Do not fabricate a worker result just
to obtain Markdown styling or import a private renderer.

**Trees.** `mountTree` is controlled presentation, not a file/deck controller. Own the
hierarchy, selection, actions, storage and scroll container. Use globally unique row
occurrence keys, stable content-mount identities and a sufficient width budget; columns
plus indentation/controls can overflow and diverge if underconstrained. Collapse unmounts
descendant content, so keep drafts in plugin state. See the [tree contract](plugin-tree-contract.md)
for row/cell slots, arrow/Space behavior and an example.

**Knowledge selection.** `mountKnowledgePicker` reuses the native Pick nodes/count/Clear
bubble and Chains picker. Selection changes immediately; reflect `onChange(ids)` with
`update({value: ids})`. Done/X/Escape close without discarding controlled selection.
The host captures origin: page/surface origins open a main-pane view, while dialog/Settings
origins open a full-viewport modal with their parent painted but inert. Origin/widget
lifetime, focus restoration and stale-load protection are host-owned, not plugin props.
Only one selector is active. The existing user-driven source rename/folder/drag operations
remain available; management Delete does not. This is not a backend graph-write API.

**Dialogs and surfaces.** `content` is an HTMLElement or signal-scoped mount with sync/
async cleanup. Both require accessible titles but render no host title row; plugins own
visible headings/actions. A quiet X floats above scrolling content. Surfaces cover only
the page body, not top bars/sidebar, and stack while keeping covered content mounted.
Use targetless `openSurface(props, {signal})` to capture the current boundary once, or
pass the exact native `surfaceTarget`. Leaving the page expires it; never reconstruct or
persist targets. `background` is `dimmed` (default tint/blur) or `opaque`.

A surface can mark a synchronously mounted, visible focusable region with
`data-plugin-initial-focus`. Existing eligible focus takes precedence, then the marker,
then fields/headings/frame. No async autofocus retry or focus-on-update is promised.
Shared modal/menu/Escape/focus ownership follows the [interaction contract](dialog-overlay-contract.md);
Tab/Shift+Tab do not become browser focus navigation. See the [surface contract](plugin-session-extension-contract.md#8-public-surface-contract)
for lifetime, stacking, close and return-focus rules.

### Dedicated settings

Every enabled plugin has a Settings page, including backend-only/no-settings plugins.
Settings → Core plugins / Community plugins manages packages; `ctx.app.openSettings()` and the view gear open
this plugin's page. Without a registration it shows `No settings available`.

`registerSettings({rows})` returns an update/dispose widget handle. Alternatively,
`registerSettings({mount(container, signal) {...}})` returns an unregister function;
the custom mount runs lazily and may use `mountSettingsRows` itself.

Rows have unique nonempty `key`, `label`, controlled `value`, `onChange`; optional
`description`, `disabled`, synchronous `validate(value): string | undefined`. Types:
`toggle` (boolean), `text` (string), `dropdown` (string with `{value,label}` options),
`number`/`slider` (finite number with optional `min`, `max`, `step`). Invalid schemas
reject; validation/range failures show inline without calling persistence. An actual
pending Promise disables its row; synchronous slider changes do not interrupt dragging.
Thrown/rejected saves show errors. Validate backend inputs too.

The host does not load/save plugin settings. Publish accepted rows through the handle
only after successful persistence; mutating a schema does not create a reactive store.

## Uploaded documents

Frontend `ctx.documents.toMarkdown(file, {signal}?)` takes a browser `File` and resolves
`{name, markdown, notices}`. Activation cancellation is automatic; an optional caller
signal adds a shorter lifetime. Failures reject with `Error`; caller cancellation
preserves `AbortSignal.reason`. There is no backend documents member, public error-code
DTO, path/URL/token input, or file-picker API. Use a native input and this helper, not
`ctx.call` (which is JSON-only) or a private multipart route.

- A `%PDF-` signature **or** `.pdf` suffix selects the native deterministic PDF engine
  and page markers. Invalid PDFs do not fall back to text. Mixed image-only pages are
  skipped with notices; all-image PDFs are refused distinctly from blank PDFs. No OCR.
- Everything else is strict UTF-8, irrespective of extension/MIME. Binary, empty input
  and controls other than Tab/LF/CR are refused (other C0, DEL and C1). HTML/DOCX are
  not converted into semantic Markdown.
- Caps: **25 MiB file**, **26 MiB actual multipart body**, **1,000 PDF pages** checked
  after opening, **2 MiB final UTF-8 Markdown** including markers. Refuse, never truncate.
- **One global conversion** across plugins; competing requests fail fast as busy, no
  queue. Admission precedes buffering and lasts through work/destruction settlement,
  including after cancellation.

Cancellation is cooperative, not a deadline/CPU/peak-memory/process-isolation guarantee.
PDF fake-worker parsing can execute synchronously. Conversion performs no persistence,
model requests or learning-data changes; the plugin may later save returned text itself.

## Backend and data

CommonJS backends export `activate(ctx)`. Activation is once per server; return cleanup
or register it with `ctx.cleanup`. Host resources honor `ctx.signal`; custom tasks must
cooperate and recheck cancellation after awaits before side effects. There is no
per-plugin process or forced termination of uncooperative code.

Register JSON-compatible operations with `ctx.handle(name, handler)` and call them
from the frontend with `await ctx.call(name, input)`. This routes only to that plugin,
not arbitrary HTTP endpoints. Validate inputs, expose genuine errors, and use atomic
writes for important plugin-owned state under `ctx.dataDirectory`. Keep secrets such as
API keys in `credentials.json` directly in `ctx.dataDirectory`: agent file tools refuse
that file and its `.credentials.json-<uuid>.tmp` temp, while other plugin data stays
readable to them.

`ctx.learning` is read-only:

| Member | Meaning |
| --- | --- |
| `directory` | Learning-data path, not a credential path |
| `listSessions()`, `getSession(id)` | Summaries and complete native records |
| `graph()` | Current graph projection |
| `readGraphFile(name)` | Host-interpreted ledgers, sources, positions, format/render metadata; sources are a record array |

Read transcripts for learner answers/thinking/mistakes: the graph is extracted from
teacher prose, not a complete learner-response record. Cross-file reads are not
transactional. Write derived feature data to plugin state, never core learning files.

## Existing agents and content renderers

`registerInstructions({agents, text})` and `registerTools({agents, create(context)})`
are additive contributions targeting `prober`, `teacher` and/or `practice`. They do not
replace host prompts, model settings or built-in tools. Each matching turn gets one
fresh native Pi loadout with frozen `{chatId, agent, sessionKindId}`; the host saves
calls/results. Instruction text composes into the system prompt, not separate transcript
messages. An optional `sessionKinds` list (`"teach"`, `"practice"` or full plugin kind
ids) narrows instructions, tools and question types to those session kinds; absent
means every session kind whose agents match.

Use distinctive native tool names: 1–64 provider-safe letters/digits/underscores/hyphens,
starting with a letter or underscore. Core names stay reserved even when disabled.
Sorted plugin-ID admission never overwrites collisions; a definition/factory error
omits the package's whole contribution for that turn, reports a package warning, and
leaves independent views/backend available. Later success clears the warning. Native
schema compilation is not a guarantee every provider accepts a schema.

Unregister affects future turns; disable aborts cooperative executions and fences
captured tools/results without rewriting a running prompt. Honor signals before side
effects; external effects cannot be undone.

Frontend `registerCodeBlock({language, mount})` receives source/meta/incomplete state;
`registerToolRenderer({toolName, mount})` receives native input/state/details as `output`,
optional result content and `background` on a later worker card. Mount into the supplied
HTMLElement and return cleanup; replacement/unregister/disable aborts its signal.
Async cleanup is supported. Errors/missing renderers fall back to readable source/results.

Fence hooks participate in shared extensible Markdown, but not `mountMarkdown`.
Built-in Mermaid/dedicated/hidden tool claims stay reserved; collisions report errors.
Producer identity is metadata, not a sandbox preventing cross-plugin tool presentation.
Use safe text/trusted assets, never unsanitized model HTML. A renderer does not create
pending learner input: use the dedicated question/problem APIs for that.

### Plugin fields on the host question tools

`registerToolFields({agents, create(context)})` adds one argument to the host tools that
pose a question or a problem: `quiz` and `explain` for the teacher, `probe` and `recall`
for the prober, `problem` for practice. It does not reach `ask_user_question` or
question and problem types that plugins register.

`create` runs once per turn with frozen `{chatId, agent, sessionKindId}`. Return nothing for a chat the
plugin doesn't care about: its tools stay exactly as the host built them. Otherwise
return `{name, schema, validate?, replace?}`:

- `name`: a lowercase letter, then up to 31 letters, digits or underscores.
- `schema`: the value's schema. It needs a nonempty `description`, which is what the
  model reads. The field is always required, so don't wrap it in `Type.Optional`. It
  leads the tool's argument order.
- `validate(value, {chatId, agent, sessionKindId, tool})`: runs when the model calls the tool, before
  the host poses anything. Return a list of problems to refuse the call. The model sees
  them as an invalid-input result and can call again in the same turn. Return `[]` to
  accept. If `validate` throws, the question is posed anyway and the package gets a
  warning. The host's own checks run after yours, so a call wrong in both ways takes
  two retries.
- `replace: true`: take the place of a host argument with the same name (today only
  `target` on `problem`). The host then never sees the value and skips its own handling
  of that argument. Without `replace`, a name the tool already has is a collision.

A collision, a name another package took this turn, or an invalid field omits the
package's whole contribution for that turn, with a package warning, as for tools.
The value is saved with the call in the chat record and sent to the browser.

## Session kinds and records

A backend registers a **session kind** with `ctx.registerSessionKind(definition)` and a
**record kind** with `ctx.registerRecordKind(definition)`. Local ids are lowercase words
joined by hyphens; the full id is `<pluginId>:<localId>`, and bare names stay reserved for
the native kinds. Both calls return an idempotent unregister; invalid or duplicate
definitions throw. Active registrations appear on the plugin's `sessionKinds` /
`recordKinds` summaries.

A session kind has a `shape`. The default, `"teaching"`, runs a prober phase that ends
with `probe_done`, then a teacher phase; set `prompts.prober` and `prompts.teacher`.
`shape: "practice"` runs the practice agent from the first turn, like native Practice
sessions; set `prompts.practice`. A prompt or tool delta for a phase the shape does not
run fails registration. Each phase prompt takes one of two forms:

- A **string** replaces the native phase fragments between the shared base prompt and
  the shared appendix. Practice has no shared base: its string is followed by the
  practice appendix only.
- A **nonempty ordered list** defines the entire phase prompt. Each `{ text: "…" }`
  inserts plugin text; each `{ segment: "shared/15-accuracy.md" }` inserts that shipped
  host segment, honoring its enabled learner override. Use the same paths shown in the
  agent prompt settings, including `system-prompt.md` for the shared base. Unknown
  paths fail registration. No base, phase, or shared fragments are added implicitly.

Neither form makes plugin text user-overridable. Matching plugin instructions and
model-specific delivery rules still apply separately. See the [Takeaway Notebook
example](../examples/plugins/takeaway-notebook/README.md) for two short ordered recipes.

`tools.prober`, `tools.teacher` and `tools.practice` are deltas in
the shape of the learner's tool toggles: `false` removes a native tool, absent keeps it,
and the learner's own `false` still wins. `probe_done`, `plan_init` and `conclude` are
always kept. A practice kind can remove `problem` and pose only its own problem types.
Other plugins' instructions, tools, question types and problem types still apply
additively unless they narrow themselves with `sessionKinds`. `record` names where the session extracts:
`"graph"` for the native graph, or any plugin's full record kind id. An optional `icon`
(trusted SVG markup, like action icons) marks the kind in the app; without one the host
shows its generic plugin icon.

Every active session kind gets a door: a sidebar button after Teaching and Practice that
opens a draft at `/chat/new?kind=<pluginId>:<localId>`, titled "New <label> session", and
its own segment in the sidebar's session filter. Session rows show the kind's icon.

Many kinds of one plugin can share one sidebar group. Give each kind a
`group: { id, label, row, action }`:

- `id` and `label` name the group. Kinds of one plugin with the same `id` form one group.
- `row` names the kind's row, for example a language. Kinds with the same `row` share it.
- `action` names the button on that row, for example "Lesson" or "Practice". The button
  shows a plus, or a dumbbell for a practice-shaped kind.
- Kinds with the same `row` and `action` are variants. While there are two or more, the
  button shows one small number per variant: its place in plugin order.

The sidebar draws the group as one door that folds open. It starts open and the browser
remembers if the learner closes it. The filter then has one segment for the group
instead of one per kind. A group whose kinds all share one row is not drawn: its kinds
keep their own doors and filter segments. A kind can also set a `badge` of at most
4 characters, for example "ZH". The session list shows it in place of the kind's icon.

```ts
ctx.registerSessionKind({ id: "zh-lesson", label: "Chinese lesson", record: "graph", badge: "ZH",
  group: { id: "languages", label: "Languages", row: "Chinese", action: "Lesson" },
  prompts: { prober: "…", teacher: "…" } });
```

A practice-shaped kind's sessions get the practice surface: the problem dock, the Next
pause between problems and the Practice tag. Its draft offers graph node picks only when
the kind records into `"graph"`.

A record kind owns extraction and storage; the host owns chunking, triggering and
coverage bookkeeping. After a turn, once a session's uncovered raw-transcript tokens
reach `chunkTokens` (default 4096, minimum 500), the host calls `extract(batch)` with
consecutive saved messages, unfiltered: learner turns, assistant text, thinking and tool
calls, tool results and host markers. Filtering is the extractor's first step. Resolving
marks the batch covered; rejecting leaves it uncovered for a later retry. Delivery is
at-least-once and `batchId` is deterministic for the same messages, so make writes
idempotent by `batchId`. Editing a saved message re-opens its coverage. The host runs
extraction batches and purge hooks for one record kind one at a time across sessions;
different record kinds can run independently. `batch.signal` aborts on cancellation,
session deletion or plugin deactivation, and an aborted batch is never marked covered.
Both hooks must await their record writes before returning.
A kind recording into `"graph"` keeps the native extractor and its teacher-prose view.

The host keeps coverage at `ctx.dataDirectory/records/<localId>/coverage.jsonl`; that
file is reserved, while the rest of the plugin's data directory, including the record
itself, is the plugin's. When a session is deleted the host removes its coverage rows,
even if the plugin is disabled.

Removing the session's entries from the record itself goes through the optional
`purge(chatId, signal)`. With it, the delete dialog offers "Also remove its <label>
traces" (unchecked by default), exactly like the graph's checkbox; the host calls `purge`
after the session's extraction has stopped and before removing the session. A rejection
keeps the session and reports the failure, so
make `purge` idempotent: a refused deletion is retried with the same call. Without
`purge`, the dialog offers no such choice. While the record's plugin is unavailable the
choice is shown disabled. The session `DELETE` route takes `mode=preserve` or
`mode=purge`.

Deleting a folder applies the same rule to every session inside, all or nothing. Its
traces box is offered only when every session's record can remove its traces (the graph,
or a record that declares `purge`); one session whose record is unavailable or has no
`purge` disables the box for the whole folder. The host calls `purge` once per session,
under the record's lock, before it deletes anything. If one rejects, the folder and all
its sessions are kept; sessions purged before it have already left your record, so a
retry calls `purge` for them again.

The host also owns the record's lifecycle controls. The plugin's settings page shows an
"Extraction into <label>" switch per record kind (on by default; stored in the app's
settings, not the plugin's): off means no post-turn trigger, no coverage ring and a
refused manual extract (`409`, code `record-extraction-disabled`). The coverage ring in a
session's top bar measures against the record's own `chunkTokens` and goes inert while the
record's plugin is unavailable.

A backend can ask for one chat to be extracted now with `ctx.records.extractNow(chatId)`,
for example at the end of a session or after a quiet period. It extracts everything
uncovered, even below `chunkTokens`, through the same queue, batching and coverage as
the turn trigger, and resolves when the run ends. It works only for a chat that records
into one of the calling plugin's own record kinds. Expected outcomes are results, not
errors: `done` (with `batches`), `nothing` (all covered), `busy` (the chat is extracting
now), `missing` (no such chat), `failed` or `aborted` (with `batches` and `error`), or
`refused` with a `reason`: `not-own-record`, `extraction-off` (the learner's switch above
is off), `unavailable`, or `re-entry`. Never await it from inside `extract` or `purge`:
those hooks hold the record's queue, so the host refuses the call there. Work a hook
schedules for later runs normally once the hook has returned. An invalid chat id throws.

A frontend shows a record on the home screen with
`ctx.registerRecordView({ recordKind, mount(container, signal) })`, where `recordKind` is
one of the plugin's own local record kind ids. The body is entirely the plugin's; the host
owns the frame around it: the home header, a record dropdown next to the sidebar toggle
(only rendered when at least one plugin record view exists besides the graph), and the
composer, whose mode switch lists the session kinds that record into the shown record.
On the graph those are Teach, Practice and any kind with `record: "graph"`. A record kind
without a view is still extracted into, just not offered on home. Node picks stay with
the graph.

A record kind can set `composer: false`. Home then draws no composer on that record's
page. The graph and other records keep theirs. Leaving it out, or setting `true`, keeps
the composer.

When a session kind is unavailable (plugin disabled, missing or no longer registering
it), its saved sessions open read-only: turns and side questions are refused with `409`
and code `session-kind-unavailable`, naming the plugin; rename, export and delete stay
available. When only the record kind is unavailable, sessions continue and extraction is
skipped until it returns. Session action contexts, placements and submission targets
carry `sessionKindId` alongside the shape `kind` (the kind's declared shape; an
unavailable kind reads as `"teaching"`);
top-bar placements can target exact kinds with `sessionKindIds`.

## Teaching questions, practice problems and learner submissions

These extension points share native host lifecycles; they are not generic form APIs.

- **Teaching:** register schemas and probe/teach posing tools with `registerQuestionType`;
  register owner-scoped `mountQuestion`, `mountAnswerEditor`, optional `mountAnswered`
  through `registerQuestionRenderer`. The host owns identity, reveal, thinking,
  validation, acceptance and teacher continuation. Optional `gradeAnswer` runs after
  validation and before save; finite-JSON results/errors are persisted and rendered by
  the plugin, not inferred as host correctness. [Question contract](plugin-question-contract.md).
- **Practice:** register `registerProblemType` and `registerProblemRenderer` for the
  native statement → plugin editor → Your thinking dock. Each submission follows
  validate → optional `processSubmission` → save → continue. Processing supplies
  observations; only the model's existing `conclude` assesses/closes the problem.
  Native/plugin poses share one active-problem gate. [Problem contract](plugin-problem-contract.md).
- **Input preparation:** `registerSubmissionInterceptor` captures the ordered hook set
  per attempt, can transform learner fields/attach native images, and fails closed while
  retaining drafts. `hasPendingInput` is synchronous/side-effect-free;
  `refreshSubmissions()` updates readiness. Clear captured plugin material only through
  acknowledged `onAccepted`, not model retries, dismissals or lost acknowledgments.
  Ready custom editor values remain mandatory. [Session-extension contract](plugin-session-extension-contract.md).

Do not infer authority from raw model tool names or private DOM, reconstruct shuffled
options from saved history, fabricate native answer envelopes, or re-run processing on
historical presentation. Exact occurrence/saved contract and availability gates matter.

## Inference and persistent work

### Raw model calls

`ctx.inference.catalog()` returns the last-known host catalog; choose an available model
explicitly (or explicitly use a configured slot). No silent refresh, unset-model fallback
or API-key fallback is supplied. `stream(request)` returns native events;
`complete(request)` returns a native assistant message, including error/abort states.
Check `stopReason`, not just text.

Requests take `model` (including thinking level), native `context`, explicit
`purpose: "user" | "background"`, optional allowlisted generation/reasoning/retry
`options`, and signal. The host owns credentials/transport and applies existing
subscription consent, quota and cancellation rules. `purpose` must reflect initiation,
not whether a view is open; do not classify automatic work as user input to evade consent.
Custom fetch/env/headers/deferred remote work are not API options. Usage appends to
plugin `data/usage.jsonl`, not core chat records.

### Managed conversational agents

`ctx.agents.register(definition)` defines instructions, model and native tools;
`create(definitionId)` creates a conversation; `send(sessionId, text, {requestId,purpose})`
adds input. Persist/reconstruct compatible definitions across activation: saved handlers
are not JavaScript, and a missing definition is an error, not permission to reinterpret history.

A `kind: "input"` tool has no `execute`; it persists external input. Render
`snapshot.pending` yourself and call `answer(sessionId, toolCallId, answer, options)`
through your backend. Retry the same action with the same request ID; new IDs mean new
actions. All required inputs need results before continuation. Invalid answers are not
saved; `formatResult` can shape model-facing content. Ordinary server tools may use
`endRun: true` to pause after success; future text is not a missing tool result.

`get`, `list`, `subscribe` expose state/current partial. `agents-changed` notifications
and frontend `onResync` trigger coalesced re-reads; do not poll hidden views.
Unsubscribe only detaches observation. Navigation/reload does not stop execution;
`abort` cooperatively cancels, `run` resumes runnable input without authoring “Continue”.
Restart recovers waiting inputs and interrupts in-flight work. No automatic replay or
exactly-once promise for external tool effects. See `examples/plugins/managed-agent`.

### Result-oriented workers and background tools

`ctx.workers` runs tasks with one validated result, not human-input conversations.
Register instructions, `resultSchema`, optional side-effect-free `validateResult` and
native tools. `start(workerId, {requestId,input,prompt,model,purpose,...})`
persists acceptance synchronously and returns a snapshot, **not completion**.
`options` use the inference allowlist; `timeoutMs` is wall-clock lifetime including
admission waits, distinct from per-request `options.timeoutMs`. Model/purpose are
explicit. Optional `maxTurns` limits assistant turns, including correction turns;
omitting it means no turn-count limit. An explicit limit must be a positive safe
integer and remains enforced. An identical request ID/request returns the original
task, while conflicting reuse errors. Retry with a new ID for a new attempt.

The host's `submit_result({result})` validates schema/refinements and supplies correction
feedback in the same native context. First durably accepted valid JSON wins, including
falsy values. No-result exit/exhaustion/failure is not success. `wait(id)` resolves a
terminal outcome; canceling its signal stops only that waiter. `get`, `list`, snapshot-first
`subscribe` expose committed state/progress; streaming partials are ephemeral.

States: queued, running, succeeded, failed, cancelled, interrupted. Views/unsubscribes do
not cancel work; call `cancel`. Disable/restart interrupts **all unfinished tasks**, even
queued/saved tasks in disabled packages. No automatic replay, DAG/scheduler or execution
with the app closed is promised. Reserve `data/tasks/` for records.

Inside `registerTools.create(context)`, `ctx.createBackgroundTool(context, spec)` returns
a native tool with worker ID, pure `prepare(input, context)` and `format(outcome, context)`
returning `{text,data?}`. Host-derived identity always classifies it as background.
The initial native result stays an acknowledgement; later model text/rendered data use
the existing job/steer delivery pipeline, respecting pending questions and turn boundaries.
Do not perform side effects in prepare/format.

Task outcome and delivery are separate. Generic outcome persists before async formatting;
live delivery waits for formatting, but restart can deliver persisted fallback without
re-running tools/formatters. Formatter failure/unavailable code does not relabel the real
task outcome. Missing task state produces an honest failure, not a fabricated result.

Later cards set `tool.background`. `backgroundPresentation: "collapsed" | "card" | "plain"`
on a tool renderer chooses its shell; `mountWorkerResult` offers the same `presentation`
for plugin-owned UI. Collapsed is default; card is bordered/expanded; plain is unframed/
expanded. Host identity/status/formatter errors remain outside the custom body. The
compact header is status icon + label, with status accessible/in a tooltip. Optional
`content` is an HTMLElement or signal-scoped mount; terminal status is succeeded,
failed, cancelled or interrupted. This does not redesign native Research/PDF cards.

**Shared admission.** Settings → Agent → Models → Concurrent worker requests
(`agent.workerRequestConcurrency`, default **8**) controls one process-global FIFO pool
for background model request streams, not whole tasks. Positive safe integers only;
invalid values reject, increases admit queued requests, decreases let active ones finish.
All detached workers share it with native background workers, even `purpose: "user"`.
Direct teacher/prober/practice and compaction, interactive managed agents and raw plugin
inference are excluded. Permits end before native tools/child waits; queued cancellation
prevents dispatch. `purpose` controls consent, not pool classification.

Standalone tasks appear in Background agents as **plugin name · worker definition ID**,
without an invented session link; linked background-tool tasks do not duplicate rows.
END cancels computing/queued work, not a completed result or pending delivery.

## Events, recovery and testing

Backend `ctx.events.on` / frontend `ctx.onAppEvent` observe supported app events.
`turn-settled` follows turn persistence, not completion of asynchronous extraction.
Backend `ctx.events.emit(topic, jsonData)` notifies this plugin's frontend
`onNotification`. This is live delivery, not a durable arbitrary event log. On reconnect,
use `onResync` and fetch state. Release subscriptions on cleanup; avoid recursive emits.

Before distributing, check types, built package layout, disabled discovery, enable/disable,
restart, cleanup/late awaits, missing-renderer fallback and data-preserving updates. Test
native lifecycle paths your feature uses, not only its isolated UI. Prefer disposable
profiles and loopback providers; do not overwrite an installed app just to test a plugin.
See [host architecture and testing seams](plugin-architecture.md#testing).

## Deliberate limits

No automatic community updates, sandbox/per-plugin process, hot replacement,
programmable core-data writes, general UI/forms or raw keyboard-event framework, or automatic replay
of interrupted arbitrary tools. The platform supplies mechanisms, not feature prompts,
algorithms, defaults or deletion policy; product decisions belong to the human.
