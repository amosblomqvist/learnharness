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
| Release ZIPs and automatic catalog discovery | [Get your plugin discovered](#get-your-plugin-discovered) |
| Icons for installed plugins and actions | [Choose a plugin icon](#choose-a-plugin-icon) |
| Data, compatibility and lifecycle conventions | [Good plugin practices](#good-plugin-practices) |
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

For a new plugin, use **Settings → Community plugins → Download authoring skill**.
Extract the ZIP, then give the whole `learnharness-plugins/` folder to your coding agent
and ask it to read `SKILL.md`. Its README explains agent setup. The included SDK works
without a LearnHarness checkout; plugin build tools/dependencies are installed separately.

Start with **Hello** for the smallest plugin. Then use the [example reading routes](plugin-examples.md)
to explore the **UI Showcase** developer gallery and the shipped Core plugins, including
**Session Notes**. The skill includes their actual source projects, not parallel example
implementations. Managed Agent and Teaching Extension are focused recipes for capabilities
the larger projects do not demonstrate as directly.

Hello and the two focused recipes include no-build distributions that can be
[installed directly](#install-a-prebuilt-package); their exported manifests require the
producing app version in `bundle.json`. Official source-reference manifests remain
unchanged. Core plugin IDs are reserved: study the source rather than installing unchanged
Community copies. Model-using recipes may incur cost when explicitly run. Nothing is
installed automatically; keep the skill together and never install the entire skill as
a plugin.

## Choose the extension point

| Goal | API / reference |
| --- | --- |
| Own screen and controls | `registerView`, actions, `ctx.ui` below |
| Dedicated plugin settings | `registerSettings` below |
| Inspect the current session, including unsent input | Session top-bar `context.view`; [view context](plugin-view-context.md) |
| Add instructions or tools to existing agents | `registerInstructions`, `registerTools` below |
| A new kind of teaching or practice session, or a record sessions extract into | Backend `registerSessionKind`, `registerRecordKind`; frontend `registerRecordView` below |
| Custom teaching question and editor | `registerQuestionType` + `registerQuestionRenderer`; [question contract](plugin-question-contract.md) |
| Custom practice problem, editor and conclusion | `registerProblemType` + `registerProblemRenderer`; `registerConcludeType` + `registerConcludeRenderer` for selected pairs; [problem contract](plugin-problem-contract.md) |
| Transform learner input or attach images | `registerSubmissionInterceptor`; [session extensions](plugin-session-extension-contract.md) |
| Cover the current page body | `ctx.ui.openSurface`; [surface contract](plugin-session-extension-contract.md#8-public-surface-contract) |
| Remember a floating window or a cover pinned in this page | `ctx.registerPageWindow`, then `window.open()`; [page-window guide](#registered-page-windows) |
| Add an ordinary companion that reopens when the learner returns to this view | `ctx.registerSidePanel`, then `panel.open()`; [right-panel guide](#right-panel) |
| Show a one-off companion that should disappear when the learner leaves the page | `ctx.ui.openSidePanel`; [right-panel contract](plugin-session-extension-contract.md#9-public-right-panel-contract) |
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
`author`, `icon`, `main`, `backend` and `styles`. At least one of `main` or `backend` is required.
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
The app ships Flashcards, Coding Questions, Drawing Pad, Rich Code Blocks and Session Notes
as flat built packages in app `core-plugins/<id>/`, loaded directly without a user-data code
copy. Their writable settings/records live in `<learning data>/core-plugin-data/<id>/`.
Always use `ctx.directory` for code and `ctx.dataDirectory` for writable records; do not
infer one from the other. Core plugins update with the app and are managed in
**Settings → Core plugins**; they start disabled, existing explicit choices survive
updates, and disabling never deletes data. Their IDs (`flashcards`, `coding-questions`,
`drawing-pad`, `rich-code-blocks`, `session-notes`) are reserved even if a core package is broken/missing.
Conflicting community folders are skipped with a diagnostic and are not modified.

Repository source stays in `plugins/`. `npm run plugins:build-core` builds the selected
catalog in `core-plugins.json` and stages generated packages. UI Showcase remains a
source/developer example, not a shipped core package. This build command never installs
or enables a package in a learning-data directory.

### Choose a plugin icon

LearnHarness 0.9.0 supports an optional manifest `icon` for the installed plugin. Pick
a name from [Lucide](https://lucide.dev/icons/) and add it to `manifest.json`, for example
`"icon": "book-open"`. Use lowercase kebab-case (ASCII letters and digits, up to 64
characters), not SVG, an image path or a URL. Test it in the app version you target:
missing, malformed or unsupported names fall back to **Puzzle**. You can see the icon
in the installed list and, when enabled, the plugin's entry in the Settings sidebar.
The app-owned Flashcards plugin uses its own Settings glyph.

Ordinary and selection actions inherit the manifest icon or Puzzle unless they supply
their own optional trusted SVG `icon` in code. That registration field is different from
the manifest's Lucide name. Browse reads an optional icon from the listed release, not
from the installed manifest. Automatic discovery does not copy the manifest icon into
that release metadata. Icons do not affect package admission.

### Install a prebuilt package

To install manually, copy/extract the plugin so its built files occupy
`<plugins-directory>/<plugin-id>/dist/manifest.json` and sibling bundles/assets. The
included no-build examples already have the `<plugin-id>/dist/` layout: copy an example's
whole folder, refresh the list and enable it. No Node/npm setup is required for those
examples. Do not add an extra nested `dist/<plugin-id>/` layer.

When updating an existing plugin manually, replace only its `dist/` and preserve sibling
`data/`. Restart LearnHarness to load updates to already-loaded code. To distribute a
release for the community catalog, follow [Get your plugin discovered](#get-your-plugin-discovered).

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

## Get your plugin discovered

LearnHarness automatically discovers candidates from public GitHub repositories with
the [`learnharness-plugin`](https://github.com/topics/learnharness-plugin) topic. Discovery
is not approval or a listing. Prepare a release the catalog can check without installing
or executing your code:

### 1. Set the identity and build a release

- Use a public, non-archived GitHub repository for one plugin. Pick a stable, non-Core
  manifest `id` of at most 80 characters: lowercase ASCII letters and digits, with
  hyphens between groups (for example `my-plugin`). The repository name need not match.
- Set `apiVersion: 1`, a nonblank `name` (up to 128 characters), `version` and
  `minAppVersion` in the built manifest. Use plain `x.y.z` for both versions, with no
  leading zeroes, prerelease/build suffixes, or more than eight digits per component.
  Set `minAppVersion` to the oldest app that provides all capabilities the release needs.
  Optional `author` (up to 128 characters) and `description` (up to 512) are useful for
  the listing.
- Build with the matching public SDK (for example `npm run build` in the plugin project).
  The manifest must name at least one of a browser ES module (`main`, `.js`) or a Node
  CommonJS module (`backend`, `.cjs`). Optional `styles` (`.css`) requires `main`. Every
  declared entry must be a nonempty file next to `manifest.json`, not a path.

### 2. Make one ZIP of the built output

Put **the contents of `dist/`** at the ZIP root: `manifest.json`, the declared entries
and any packaged assets. The other accepted layout puts those same files in an exact
`<plugin-id>/dist/` wrapper, where `<plugin-id>` matches the manifest. Use one layout,
not both. A manifest found only inside bare `dist/` or GitHub's generated source wrapper
is not recognized. The installer copies every regular file at the selected package root
and under `assets/`, even if the manifest does not reference it. Don't include stray
root files. Bundle runtime dependencies; don't include loose `node_modules/`, source
trees, `data/`, secrets or learner records. The app does not run npm or build anything
at install time.

- Use a single-volume, stored or deflated ZIP with regular files and directories only:
  no symlinks, encryption, ZIP64 or duplicate/conflicting paths (including case collisions).
  Use forward slashes and portable ASCII names: start each segment with a letter or digit,
  use only letters, digits, dots, underscores or hyphens, and avoid trailing dots and
  Windows device names. Limits: 128 characters per segment, 240 per path, 16 segments.
- Limits for the whole archive: **16 MiB compressed, 48 MiB expanded total, 16 MiB per
  expanded file, and 768 entries** (including directory entries). The UTF-8 manifest
  is capped at **32 KiB**.
- Name the file, for example, `my-plugin-1.2.3.zip`. The asset name must start with an
  ASCII letter or digit, use only ASCII letters/digits, `.`, `_` or `-`, end in lowercase
  `.zip`, and be at most 128 characters including the suffix.

### 3. Preflight the exact ZIP locally

1. List and test the ZIP (e.g. `unzip -l my-plugin-1.2.3.zip` and
   `unzip -t my-plugin-1.2.3.zip`). Check the layout, sizes and names above, including
   the absence of private or stray files. Extract it to a scratch folder and read the
   **archived** `manifest.json`, not just the source manifest. Verify the ID, both
   versions and API number, and check that every declared entry exists and is nonempty.
2. In a disposable LearnHarness profile, [manually install](#install-a-prebuilt-package)
   the extracted files without rebuilding them. With Community plugins allowed, refresh,
   check that the plugin appears disabled, then enable it and exercise the capabilities
   you ship on the app version you claim to support. Test restart, cleanup, and a
   code-only update with disposable plugin data.
3. Keep the tested ZIP for upload. The [local installer](#develop-outside-the-plugins-directory)
   can check and install a project's built `dist/`, **not** check the release ZIP or
   the GitHub release. The authoring skill does not include a catalog validator. A
   local unzip/test install is a preflight, not a catalog pass.

### 4. Publish the release and add the repository topic

1. Tag the release commit `v1.2.3` or `1.2.3` for manifest `version: "1.2.3"`. Use one
   spelling, not both. Publish a GitHub **Release** at that tag, not a draft, prerelease,
   or a tag alone. Upload **exactly one ZIP asset**, the preflighted build. GitHub's
   automatically generated **Source code** downloads do not count as uploaded assets;
   don't upload separate platform ZIPs. Check that the release and asset are publicly
   accessible without signing in.
2. Add **`learnharness-plugin`** to the GitHub repository's topics (in the repo's **About**
   settings). It's a repository topic, not a release label or a manifest field. Keep it
   on the repo for future releases. Optionally keep a README at the tagged commit so
   Browse can show it; use relative links to in-repo PNG/JPEG screenshots at that
   commit, not externally hosted images. A README is not required for install.

### What happens next

**First-time listings.** When enabled, topic discovery runs daily and selects at most
one eligible release per repository per run, so intermediate releases may be skipped.
Static checks verify the exact ZIP against GitHub's asset SHA-256 and check the archive,
manifest identity, version and built entries without building or running the plugin.
A first listing requires maintainer approval after a limited screen of those exact
bytes for signs of malicious behavior or a seriously broken plugin. Listing is not a
security endorsement or a sandbox. The schedule does not guarantee a listing or its timing.

**New releases for listed plugins.** When enabled, a separate hourly check can list
an eligible newer stable release without another human screen. It checks the highest
newer stable version, not every intermediate release. The GitHub repository and owner
must match their previously reviewed numeric IDs, and the manifest must keep the same
plugin ID. Listings without a reviewed identity binding are not enrolled automatically.
The same static package checks apply, along with checks on the README from the tagged
commit if available. A README is optional. When the hourly check is enabled, it usually
picks up a qualifying release on the next run. That is not a deadline for appearing in
Browse or being installed. Adding a new version keeps older compatible versions listed
and does not require an app release.

Keep the same repository and plugin ID, bump manifest `version`, and build, preflight
and publish a new matching tag, release and ZIP.

#### If automatic publication pauses

Automatic publication stops if the
reviewed baseline release's tag or ZIP is missing or changed, or if the check finds a
changed tag or ZIP for the same version of any listed release. A missing older release
other than the reviewed baseline does not by itself block publication. A change of
repository or owner identity (such as a transfer) also blocks it. Changed baseline
evidence can be accepted through a guarded replacement: a maintainer reviews the exact
replacement tag, commit and ZIP. A changed repository or owner identity requires a
separately reviewed identity binding. If you restore the reviewed tag to its original
commit and restore the exact ZIP, no new review of that evidence is needed.

Archiving the repo, or removing the topic from a repo discovered by topic, pauses
automatic publication for a bound plugin while that condition lasts. Unarchiving does
not enroll a listing that was left out of the reviewed bindings.

**Installing and updating in the app.** With Restricted mode off, users can find listed plugins in
**Settings → Community plugins → Browse**. The app offers the highest compatible listed
release, verifies its ZIP again and leaves a new installation disabled. For an unchanged
catalog install, **Update now** or the per-plugin, opt-in **Automatic updates** setting
can stage a newer listed compatible release. On a subsequent permitted cold start, the
app applies it only if that exact release is still listed and the old build and staged
ZIP still pass verification. It preserves `data/` and enablement. Manual or locally
modified builds are not managed by catalog updates.

## Good plugin practices

These are authoring recommendations, not additional catalog checks.

- **Own only your data.** Keep plugin-owned persistent state under backend
  `ctx.dataDirectory` and use `ctx.directory` for packaged code/assets. Don't reach
  into other plugins' data, host credentials or raw session/graph files. Use
  [read-only `ctx.learning`](#backend-and-data) for saved records and
  [public view context](plugin-view-context.md) for what the learner is doing now.
  Use documented host mechanisms for changes the learner authorizes, such as a
  submission interceptor participating in native submission; don't rewrite records.
  Persist only the learner data the feature needs, and keep it and any secrets out of
  bundles, test fixtures and logs you share.
- **Preserve data across code changes.** Build and replace only `dist/`; never clean
  sibling `data/`. Version your own durable format, test migrations on copies, and
  refuse to rewrite newer or unknown formats. Don't touch host-managed records under
  the plugin data directory.
- **Use public interfaces.** Use the type-only SDK and supplied contexts, not host
  imports, private endpoints or DOM scraping. Prefer `ctx.ui` for host widgets and
  dialogs, scope custom CSS to your mounts, and set a truthful `minAppVersion`.
  Feature-detect optional newer APIs if you support older hosts.
- **Respect lifetimes.** Use activation and per-mount signals for the work they own,
  clean up listeners/timers/subscriptions/mounts, and check cancellation or staleness
  after awaits before publishing results or writing files. Avoid side effects at
  module import time.
- **Make external effects intentional.** Explain network transfers and possible model
  costs. For model calls, use the documented host APIs with an explicit available model
  and truthful purpose, rather than borrowing host keys or silently switching providers.
  Use disposable profiles, synthetic data and fake or loopback providers for routine tests.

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
`ctx.cleanup(fn)` run on disable. Register views/actions/side panels/settings during
activation; do not start side effects at module top level, because native modules
remain cached. View/action/side-panel IDs are 1–128 ASCII letters, digits, dots,
underscores or hyphens, starting with a letter or digit. Display names are ordinary text.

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
SVG `icon` (otherwise the manifest icon or Puzzle), optional declarative `shortcut`, optional `disabled` boolean/context predicate, and `run(context)` (sync or
async). The host supplies button/tooltip, busy/repeat prevention and error reporting.
Use `ctx.refreshActions()` when plugin state changes a dynamic predicate.

Placements have independent IDs/unregister handles: `{ id, actionId, location }`.
`sidebar` shares the core action area; `graph` uses the graph action strip. `top-bar`
requires explicit `sessions: ["teaching", "practice"]` (either subset) and/or `views`
(this plugin's view IDs). A `top-bar` placement may also set `iconOnly: true` to
hide its inline text. The action name remains the tooltip and accessible name, and
**More plugin actions** still shows the icon and name together. Older hosts ignore
this field and show the labelled button. Registration alone creates no navigation chrome.

| Context `placement` / `surface` | Additional fields |
| --- | --- |
| `top-bar` / `session` | `sessionId`, `kind`, opaque `surfaceTarget`, readonly `view` |
| `top-bar` / `plugin-view` | `pluginId`, `viewId` |
| `sidebar` / `sidebar` | None |
| `graph` / `graph` | None |
| `keyboard` / `session` | Same session fields, including a fresh readonly `view` |
| `slash-command` / `session` | Same session fields, including a fresh readonly `view` |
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

### Session slash aliases

Call `ctx.registerSlashCommand({ name: "preview", actionId: "open-preview",
sessions: ["teaching", "practice"] })` **after** registering your plugin's
`open-preview` action. The existing session composer menu displays the action's
name. The user must choose the command to run it; typing, previewing the menu,
and registration do not run it or send a session turn.

Names are 1–32 lowercase ASCII letters, without a leading slash. Built-ins
`plan`, `side`, `next` and `compact` are reserved even when unavailable. A duplicate
name within one plugin throws. Where active plugins claim the same name for
the same session kind, neither alias is usable in that kind until unambiguous.
Names cannot target another plugin's actions. Cross-plugin collisions do not
depend on activation order.

Aliases require an explicit built-in teaching and/or practice target. They exist only
in that session's main composer, not plugin session kinds, Home, side-question, answer,
or plugin-owned editors, and take no arguments. The ordinary editor and its
focus, overlay, input-method, and dismissal rules still own the keyboard.
A line with other text or an escaped slash remains ordinary input.

On invocation the host rechecks ownership, availability, and the action's
existing busy/disabled rules against the fresh origin view, then consumes the
command token. The captured composer text includes the command as typed.
Unregistering the alias leaves the action in place. Unregistering the action
or deactivating the plugin retires its aliases. Plugins targeting a host build
without this hook should feature-detect the method and keep their existing
action placements.

### Selection actions

`ctx.registerSelectionAction()` explicitly adds a button to the same selection toolbar
as native Cite and Ask. It does not need `registerAction()` or `placeAction()` and
creates no top-bar button or shortcut. Cite and Ask retain precedence, followed by
active plugins in host order and each plugin’s registration order. This example uses a
**temporary** panel so a one-off selection result does not reopen on a later visit.

```ts
const unregister = ctx.registerSelectionAction({
  id: "inspect", name: "Inspect selection",
  disabledLabel: selection => selection.text.length > 4000 ? "Shorten selection" : null,
  async run(selection) {
    const result = await ctx.call<string>("inspect", { text: selection.text });
    if (selection.signal.aborted) return;
    ctx.ui.openSidePanel(selection.surfaceTarget, {
      title: "Selection inspection",
      content(container) { container.textContent = result; },
    }, { signal: selection.signal });
  },
});
```

A plugin's selection actions appear in native Teach and Practice and in that plugin's own
teaching and practice session kinds. To also offer one in other plugins' teaching and
practice session kinds, set `otherPluginSessions: true` on the action (optional, default
`false`; anything but a boolean fails registration). Free sessions never show them.
`selection.kind` is the session's shape, so a plugin's practice session gives `"practice"`.

The field alone does not require a higher `minAppVersion`: 0.9.3 ignores it and has no
plugin session kinds.

The toolbar is for persisted tutor text in teaching and practice transcripts,
not learner inputs, arbitrary page text, side replies, other views or in-progress
streamed text. One source is one native message; selections spanning messages are
ineligible. `PluginSelection` contains the exact projected selected text, source
message ID, session ID/kind and quote selector (UTF-16 offsets in the whitespace-
normalized projection of the message and up to 32 normalized units of prefix/suffix).
It uses the same text as Ask and Cite: rendered prose and ordinary code stay plain;
formulas carry TeX delimiters, and rendered tables, Mermaid and plugin code blocks
carry their whole Markdown source, even if the selection only touches part of a
block. Blank lines separate those Markdown blocks from adjacent text. Selecting
only a diagram with no selectable text remains unsupported. This is not the raw
Markdown of the entire message or `Selection.toString()`. No DOM, live Range, native
record or hidden transcript is supplied. Text/source/selector metadata is detached
and frozen.

To retain formatting (for example when appending to a Markdown note), use
`selection.markdown ?? selection.text` in `run`. The optional `markdown` is
reconstructed from the selected passage: it keeps headings, emphasis, lists and
other supported Markdown structure, but link labels do not include destinations.
Tables, Mermaid and plugin fences carry the same atomic Markdown as in `text`.
The host omits `markdown` from `visible` and `disabledLabel`, on older hosts and
when it cannot reliably reconstruct the selection. `run` may receive a different
frozen object than the predicates; the quote, page target and signal are unchanged.

An action has `id`, `name`, optional `ariaLabel` (defaults to name), optional trusted
SVG `icon` (otherwise the manifest icon or Puzzle), `visible` (sync boolean, defaults to true),
`disabledLabel` (sync string or null; a nonblank reason replaces the button label
and accessible name) and sync/async `run`. IDs are route-safe like ordinary actions,
unique within this plugin's selection registrations. Definitions are captured on
registration; unregister/re-register to change metadata. Keep predicates pure and
synchronous; a throw or invalid result hides the action and reports a plugin error.
`ctx.refreshActions()` refreshes both ordinary and selection-action availability.
The host checks current page, exact registration, live selection and predicates again
on invocation. Accepted clicks close the toolbar immediately, including async work;
there is no keep-open return value. The exact action is busy until its returned work
settles; other actions remain available. Errors are reported to the active registration.
A stale or ineligible action never runs.

`selection.surfaceTarget` is the opaque invocation page, and `selection.signal`
expires when this page is left, the registration removed or the plugin deactivated
(not on selection dismissal, run settlement or temporary page coverage). Use that
signal for page-owned widgets and as a cooperative post-await guard; pass the explicit
surface target to `openSurface`/`openSidePanel`, not the implicit current-page overload
after awaiting. This does not force-stop accepted domain work. Activation-global
work such as audio playback can use the existing activation APIs/lifetime intentionally.
The toolbar does not supply a live anchor for a result popup; ordinary plugin menus
still belong to their own eligible anchors. Returned unregister is idempotent and the
activation automatically removes its registrations.

### Transcript entry actions

Use `ctx.registerTranscriptEntryAction()` to add an icon button to a row in the main
transcript of any session, including free sessions. It does not need an ordinary action,
placement, or shortcut. `button(entry)` is a pure synchronous predicate. It receives only
the session-scoped opaque ID, kind, optional author, and streaming state. Return `null`
for no button, or `{ label, icon?, disabled? }`. The nonblank label is also the
accessible name, tooltip and overflow label. `icon` is a host icon name (such as
`"copy"`), not SVG. Without a supplied icon the host uses the manifest icon or Puzzle.

These buttons need no opt-in in free sessions, and neither `button(entry)` nor `run` is
told the session type. If your button only makes sense in teaching or practice, note that
it shows in free sessions too.

```ts
const inspect = ctx.registerTranscriptEntryAction({
  id: "inspect-passage",
  button(entry) {
    return entry.kind === "message" && entry.author === "tutor" && !entry.streaming
      ? { label: "Inspect tutor passage", icon: "search" }
      : null;
  },
  async run({ text, surfaceTarget, signal }) {
    if (!text) return;
    const result = await ctx.call<string>("inspect", { text });
    if (signal.aborted) return;
    ctx.ui.openSidePanel(surfaceTarget, {
      title: "Passage inspection",
      content(container) { container.textContent = result; },
    }, { signal });
  },
});
```

Substantive rows include tutor and learner messages, thinking headers, question and
problem cards, plans, artifacts, tool traces and notices. Blank, structural and dock-only
placeholders, side conversations and other projections do not receive buttons. The
host keeps native row controls first and orders plugin actions consistently by plugin
and action ID. When the measured stack does not fit, the row uses one vertical
ellipsis **Transcript actions** menu. If a dock-only native control would overlap
the next row's plugin control, the host puts both in that row's menu without
changing which entry a plugin action receives. The host chooses the placement and
provides no DOM or popup anchor to the plugin.

On an eligible activation the host checks the same registration, page, entry and
button predicate again. `run` receives fresh, detached entry metadata. It may also
receive display text from that tutor or learner message, read only on activation.
Text is optional and may omit rich fragments the host cannot safely represent as
plain display text. It never falls back to original Markdown, tool input/output,
citation source, collapsed thinking or another row. Use `text` as display text,
not as a source selector. Entry IDs are not message IDs; provisional or ambiguous
legacy entries can receive a new ID when their projection is replaced.

A pending run disables only that action on the matching entry and page. The signal
expires when the entry is removed, the page is left, the registration is disposed,
or the plugin is deactivated. It does not expire on overflow dismissal or run
settlement. Use it and the exact `surfaceTarget` after an `await`, not whichever
session is then active. `inspect.refresh(entryId)` rechecks this action on one entry;
`inspect.refresh()` rechecks its mounted entries. `inspect.dispose()` removes only
this registration. The host reports predicate and invocation failures.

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
`sessions` and/or `views` scope; view IDs always belong to this plugin. A view ID names
one of your `registerView`, `registerPageWindow` or `registerSidePanel` registrations.
Its shortcut also works while focus is inside that page window or side panel, floating,
pinned or covering the page, and there it goes before a same-key shortcut that only
matches the page underneath. The action still receives the current page's context.
Registration
captures a detached/frozen scope/default. Unregister/re-register to change them;
`refreshActions()` remains for dynamic enabled state, not shortcut metadata changes.
A shortcut requires no button placement, and actions without `shortcut` are unchanged.
Existing actions opting in must accept `placement: "keyboard"`, not assume `top-bar`.
App-wide actions still receive actual session/plugin-view context on those pages.

Bindings use the existing canonical `mod`, `alt`, `shift`, key order: `mod+shift+d`,
`alt+x`, `f8`, etc. `mod` accepts Ctrl or Cmd. A binding is one key or one Mod/Alt chord.
One key is a single lowercase character or symbol (`z`, `0`, `-`, `=`, `?`), `" "` for
Space, a function key F1–F24, or `arrowup`, `arrowdown`, `arrowleft`, `arrowright`,
`backspace`, `delete`, `home`, `end`, `pageup`, `pagedown` or `insert`. Shift is part of
the character, so write `?`, not `shift+/`; Shift+letter matches the plain letter.
Escape/Tab/Enter, sequences and OS-wide hotkeys are not supported.

Whatever is focused goes first. A key without Mod or Alt types its character in a text
field or select and does not invoke the action there, and Space activates a focused
button instead. Leaf editors and controls get first refusal. Apps released before
one-key support reject `registerAction` for a one-key `defaultBinding`, so set
`minAppVersion` accordingly. Handled events and composition do not invoke plugin
actions, and neither do key repeats unless the shortcut asks for them. Invocation uses
the existing disabled/busy/error-handled action runner.

Set `repeat: true` to also run the action while the key is held, at the keyboard's
repeat rate, for steps such as zooming. Leave it off for toggles. It works with whatever
binding the learner gives the action, one key or a chord. A repeat that arrives while
`run` is still going, or while the action is disabled, is skipped, not queued. Repeats
stop for that press, and reach nothing else, once focus moves, the foreground or page
changes, the action is unregistered or rebound, the window loses focus or a modifier is
pressed or released. If `run` moves focus or replaces the focused element, that ends
them too. Apps released before `repeat` accept it and run the action once per press, so
raise `minAppVersion` only if the action is no use without repeats.

App-wide means across pages, not through blocking UI. Dialogs, menus, native expanded
viewers and another plugin's foreground surface block shortcuts. An action remains
eligible over its own plugin's page-body surface, allowing a toggle to close it. Scope
still refers to the underlying active page. Navigation/retention never invokes an old
page's reader; session snapshots detach before the action runs and remain immutable
across awaits. One physical key cannot fall through a foreground closed by that key.

Settings lists registered shortcuts under plugin names, including unbound/conflicting
entries. Rebind assigns one chord; Clear saves unbound; Reset restores the optional
plugin default. Overrides are saved with the app's own shortcuts under
`plugin:<pluginId>:<actionId>`, stay across app restarts, and
survive disable/re-enable or temporary absence. Reset all also removes these overrides.
Only enabled/active registrations participate in dispatch/conflicts.

A `views` action may use a key that an app action uses. It replaces the app action
while focus is inside that view, or on nothing while the view covers the page, and
Settings says which action it takes priority over. App- and session-scoped plugin
actions never override an app binding. Scope-overlapping competing plugin
defaults remain inactive with no load-order winner. Explicit plugin assignments beat
plugin defaults; Settings refuses core collisions and collisions with other explicit
plugin assignments without changing saved bindings. Conflicts use declared scope overlap,
not transient disabled/busy/focus state. Nonoverlapping scopes may share a chord. If
saved assignments conflict after scope changes or manual storage edits, affected
bindings fail closed and Settings explains the conflict. Clickable actions still work.

### Keys your view handles

**Call `preventDefault()` on every key your view handles itself**, including Enter,
Space and digits. A key you leave unhandled stays available to the host: Enter can
submit the learner's open question or send their message, digits can pick an answer
row, and a shortcut can run. This applies in the side panel and floating windows too.

Enter presses a focused button, link or control with an interactive `role` only when
the keyboard put focus on it. Clicking it does not make Enter press it again. If a key
press inside your view moves focus between your own controls, the new control counts
as keyboard-focused.

### Custom top-bar controls

Use `ctx.registerTopBarItem({ id, label, sessions?, views?, width, mount })` when
an ordinary `placeAction` button is not enough. This is separate from registering
or placing actions; sidebar and graph contributions still use standard actions.
An item needs a route-safe ID, nonblank accessible label, and explicit teaching/
practice targets and/or IDs from **its own** plugin views. Reserve a finite CSS-pixel
width above 0 and at most 192. The host gives the control a 36px-high slot.

`mount(container, { signal, surfaceTarget, readContext })` receives the live page's
opaque target and may return cleanup (including asynchronously). `readContext()`
reads a fresh, detached top-bar context when called, or `undefined` once retired.
Only one slot mounts: the bar or, if it no longer fits, directly in **More plugin actions**
while More is open. Moving between slots remounts the control with a new signal;
keep any desired continuing state outside the mount. The signal ends on departure,
More closure for its contents, unregister, or plugin disable. Use it for nested widgets.
The returned unregister function is idempotent.

The host does not add Tab navigation or register keyboard shortcuts for custom
controls. Use a separate action with an explicit shortcut for any keyboard entry
point, and own the behavior of your focused controls. Standard overflow actions
keep their existing keyboard behavior; in mixed More, arrow/Home/End navigation
is scoped to the standard action buttons.

### Controlled host UI

`ctx.ui` methods take final `{ signal }` options. Mount and overlay methods return a
handle with shallow `update(partialProps)` and idempotent `dispose()`. Replace whole
nested props when updating them. Abort/plugin disable disposes associated mounts/overlays.
The plugin owns values and persistence; feed accepted values back through `update`.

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
| `mountToggle` | `label`, `checked`, `onChange`; optional `disabled`, `title` |
| `mountSelect` | `label`, `value`, `options: [{value,label,disabled?}]`, `onChange`; optional `disabled` |
| `mountSlider` | `label`, `value`, `min`, `max`, `onChange`; optional `step`, `display`, `showLabel`, `disabled` |
| `mountSegmentedControl` | Same props as `mountSelect`; segmented radios with local arrow navigation |
| `mountCheckbox` | `label`, `checked`, `onChange`; optional `indeterminate`, `disabled` |
| `mountInput` | `label`, string `value`, `onChange`; optional `type: "text" \| "number"`, `placeholder`, `min`, `max`, `step`, `disabled`, `readOnly` |
| `mountTextarea` | `label`, string `value`, `onChange`; optional `placeholder`, `rows`, `disabled`, `readOnly` |
| `mountMarkdownEditor` | `label`, string `value`, `onChange`; optional `placeholder`, `find`, `disabled`, `readOnly`; extra handle method `scrollToEnd` |
| `mountDisclosure` | `label`, `expanded`, `content`, `onChange`; optional `disabled` |
| `mountOptionList` | `label`, `mode: "single" \| "multiple"`, `options`, `selected` keys, `onChange`; optional `disabled` |
| `mountAnsweredOptions` | `label`, `options` with explicit selected/correct flags |
| `mountConfidencePicker` | `label`, `value: 0 \| 30 \| 50 \| 70 \| 90 \| 100`, `onChange`; optional `disabled` |
| `mountConfidenceReadout` | `label`, finite percentage `value` from 0–100 |
| `mountSettingsRows` | `{rows}` as described below |
| `mountWorkerResult` | `label`, terminal `status`, `text`; optional `content`, `presentation` |
| `mountMarkdown` | `text` (complete static Markdown) |
| `mountTree` | Accessible `label`, controlled `rows`; optional `header`, trailing `columns` |
| `openMenu` | `items: [{key,label,onSelect,disabled?}]`; optional `label`, `preferredSide`, `onClose` |
| `openPopover` | Accessible `title`, `content`; optional `preferredSide`, `align`, `onClose` |
| `openDialog` | Accessible `title`, `content`, optional `onClose` |
| `openSurface` | Accessible `title`, `content`; optional `background`, `onClose`; optional explicit live-view target and `dockable` opening option |
| `openFloatingWindow` | Accessible `title` and visible caption, `content`, optional `onClose`; optional explicit live-view target and `dockable` opening option |
| `openSideQuestion` | Controlled `messages`, `draft`, `onDraftChange`, `onAsk`, `onStop`; optional `title`, `answering`, `partial`, `error`, `onRetry`, `actions`, `readOnlyReason`, `onClose` and `dockable` opening option |
| `openSidePanel` | Ad hoc entry: accessible `title` (tab label), `content`, optional `onClose`; optional explicit live-view target |

Mount methods take a container before props; `openMenu`, `openPopover` and `openSideQuestion` take an anchor. See the types
for complete signatures. Callbacks may be async; errors surface rather than count as success.

Calling `openMenu` again from the same UI owner with the exact same anchor element
closes the existing menu instead of stacking another one, even before it renders.
The existing menu's latest `onClose` runs once; the closing call returns an inert
handle and does not use its incoming props or callback. Other UI owners and anchors
remain independent. Outside clicks (including other buttons), menu actions and Escape
keep their existing dismissal rules; only Escape restores anchor focus. Explicit
handle disposal and caller/plugin/surface expiry remain disposal, without `onClose`.

Use `ctx.ui.openPopover(anchor, { title, content, preferredSide?, align?, onClose? }, { signal })`
for arbitrary transient content next to a live element. `content` is an `HTMLElement`
or a `(container, signal) => cleanup` mount like other host content. The title names
an accessible nonmodal dialog; there is no visible title bar, close button or action
inference. It opens down and aligns right by default, flips to the roomier side when
needed, and scrolls internally when constrained. The host initially focuses an
eligible editable field, then a control, then the popover itself. Otherwise it adds
no local Tab loop or menu-key navigation. Escape dismisses and restores the original
invoker if still eligible; outside pointerdown dismisses without stealing focus.
Clicking inside, including owned child popups, doesn't dismiss it.

Repeated calls from the same UI owner on the identical anchor toggle the popover,
independently of `openMenu`. The latest `onClose` fires once on dismissal and cannot
veto it. Explicit disposal, abort, scope/owner retirement or a locally unavailable
anchor (for example, hidden, disabled or detached) expire it silently. A temporary
host cover can retain the same popover, but the anchor must still be available when
the cover leaves. For a working example of both APIs, see the UI Showcase calculator.

#### Tab in a custom editor

The host disables browser Tab traversal. To bind Tab and Shift+Tab in your own
editor (for example, to indent and outdent), register the exact editable node
that receives focus, not its surrounding widget or panel. Register it after
attaching it to your plugin's mount, and pass that mount's signal. Older hosts
lack this method, so feature-detect it if your plugin supports them:

```ts
// A CodeMirror view configured with keymap.of([indentWithTab]).
if (typeof ctx.ui.registerEditorTabHandler === "function") {
  ctx.ui.registerEditorTabHandler(view.contentDOM,
    event => runScopeHandlers(view, event, "editor"), { signal });
}
```

Only one handler may be live for a node. It runs synchronously on the original
keydown before any host Tab binding, only when the node is focused and eligible.
Ctrl, Meta, Alt and IME key events are not offered. Return `true` to consume the
key; return `false` without stopping propagation to let the host handle it.
Calling `preventDefault()` alone does not claim the key. An exception is reported
and consumes the key rather than triggering a second action. Regardless of the
handler's result, the host still cancels native Tab navigation in capture.

The returned handle has an idempotent `dispose()` and no `update()`. Dispose it
when replacing an editor, or let it expire on detachment, mount/caller abort or
plugin deactivation. Coverage or hiding makes a retained editor temporarily
ineligible. This API does not register shortcuts or implement focus traversal.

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

**Standalone controls.** Use the native switches, app dropdown, segmented radios,
range, checkbox, text/number input, textarea and disclosure directly in views, dialogs,
or editor bodies. They are not settings rows: no validation callback, automatic save,
commit-on-blur, normalization, pending lock or inline error message is implied. Supply
accepted values with `update` (and `disabled` while awaiting work, if desired). Text
and number inputs publish live strings, including empty strings, without trimming or
conversion. A browser number editor can report an empty string for an incomplete token;
keep anything important in plugin-owned draft state. `min`/`max`/`step` on a number input
are browser affordances, not save validation. `mountSlider` requires finite inclusive
bounds and an aligned value (`step` defaults to 1); `display` changes visible value text
only, and `showLabel` defaults to true. Options of selects/segments must have unique
values and include the controlled value; they may be individually disabled. A checkbox's
`indeterminate` bit is independently caller-controlled, not a third saved value.

All interactive new mounts return `PluginFocusableWidgetHandle` with `focus()` in addition
to update/dispose. Focus goes to the real control (selected or first enabled option for a
choice group), does nothing before render or after disposal, and cannot steal focus
from a hidden, disabled or covered surface. Choice focus resolves the accepted keys and
order even between `update` and the next render, considering only currently rendered,
eligible controls. There is no autofocus on update or change to
the app-wide Tab/Shift+Tab policy. Labels supply required nonblank accessible names;
toggle/select/checkbox/input/textarea labels are not automatically visible headings.
The segmented labels and disclosure trigger show visible text. Focused segmented
radios use local arrows (and Home/End) to move and propose the new choice. A disclosure mounts
its `PluginUiContent` only when expanded; collapse, replacement or expiry aborts the
content's signal and runs cleanup, including late async cleanup. No persisted expansion
or built-in Why semantics is added.

**Question option presentation.** `mountOptionList` shares the native question-row
shell and selection marks. It accepts options with unique stable `key`, accessible
`label` (plain visible text by default), optional `letter`, `description` (Markdown),
`disabled`, and either `markdown` or `content` as a visual label override. The latter
is the usual signal-scoped `PluginUiContent`; it is a *noninteractive* slot, not a nested
editor/button. Option Markdown uses the built-in renderer with passive links;
descriptions remain accessible alongside the option's name. Keep mount
function identities stable and retain drafts outside content DOM. Row removal/content
replacement/disposal abort the relevant content mount. The plugin owns order and selected
keys; single mode allows zero or one and clicking an option picks it; multiple mode
allows independent toggles. Use Up/Down to walk enabled rows when focused and Space to
activate; normal button Enter behavior remains subject to host submission rules in
native sessions. A widget's local Space/arrow operations take precedence over the
unrelated native question's row/rail shortcuts when that widget is focused, without
changing the host's Tab, Enter or Escape rules. This is not the
native dock's global keyboard machine and it adds no special “Other” or “I don't know”
answer semantics.

`mountAnsweredOptions` shares the native static answered rows. Each option supplies
`selected: boolean` and optional `correct: boolean`. Omit `correct` for ungraded paint;
provide it only when you already have that information. Selected correct/incorrect rows
show green/red marks and tints; unselected correct rows show an outline/check; unselected
incorrect rows remain neutral. These flags are presentation, not an assessment or
score schema. No host answer is looked up, correctness computed, grade saved, or mastery
updated. Combine with badges, Markdown and disclosures as needed. `mountConfidencePicker`
uses the exact native six stops, rail, ticks and thumb; focused arrow/Home/End keys walk
stops, and a disabled picker shows “—”. `mountConfidenceReadout` uses the static rail
and percentage without a thumb, including non-stop historical percentages. Neither
control owns a native confidence record or adds confidence to submission payloads.

**In a question/problem editor.** Use its own mount signal and publish drafts through the
existing editor context. The host still owns Enter submission, Tab field cycling, Escape
and reserved Mod+Enter. `handleKeyDown` is the editor's opt-in override for plain
Tab/Enter/Shift+Enter/Escape; returning `"handled"` claims the event: you own the action (or intentional suppression), not a
reliance on the browser's default. Space and local arrow keys
retain their ordinary widget behavior. No synthetic key dispatch or private host DOM
queries are needed. Here is an editor body for a plugin whose answer schema is a string
choice `"a" | "b"` (the backend registration is separate):

```js
mountAnswerEditor(container, context) {
  const selected = answer => answer.status !== "empty" &&
    ["a", "b"].includes(answer.value) ? [answer.value] : [];
  let active = context.active;
  const options = [{ key: "a", label: "First" }, { key: "b", label: "Second" }];
  const widget = ctx.ui.mountOptionList(container, {
    label: "Choose an answer", mode: "single", options,
    selected: selected(context.answer), disabled: !active,
    onChange(keys) {
      if (!active || context.signal.aborted) return;
      widget.update({ selected: keys });
      context.onChange(keys.length ? { status: "ready", value: keys[0] }
        : { status: "empty" });
    },
  }, { signal: context.signal });
  return {
    update({ answer, active: nextActive }) {
      active = nextActive;
      widget.update({ selected: selected(answer), disabled: !active });
    },
    focus() { widget.focus(); },
    dispose() { widget.dispose(); },
    // No override: Enter submits through host; Tab cycles existing host fields.
  };
}
```

The same pattern works in a practice problem's `mountSubmissionEditor`, using its
`submission` state rather than `answer`. Pass input editing strings separately from any
plugin assessment. `mountAnsweredOptions` can be used in `mountAnswered`/`mountSubmitted`
with caller-supplied historical flags, without affecting the host's saved result.

**Saved outcome badges.** Use `formatGradingBadge` for [answered questions](plugin-question-contract.md#7-frontend-slots-drafts-and-lifetime)
or `formatProcessingBadge` for [submitted practice attempts](plugin-problem-contract.md#frontend-registration-and-native-dock)
to put your own label and CSS tone in the standard heading. Return `PluginBadgeProps`,
just like `ctx.ui.mountBadge`, from the frozen saved outcome. The host paints it and leaves
the rich body and footer intact. No formatter, `undefined` or a failed formatter keeps the
legacy header slot. No grading or processing data changes.

**Markdown.** `mountMarkdown` uses the actual shared host pipeline for math, highlighted
code, tables, callouts, Mermaid, images and typography, with built-ins only: registered
plugin fence renderers do not run. It omits auxiliary copy/download/retry/expand/zoom/
disclosure controls. Links retain native new-tab behavior with `noopener noreferrer`;
invalid Mermaid shows its error/source directly. Do not fabricate a worker result just
to obtain Markdown styling or import a private renderer.

**Editing Markdown.** `mountMarkdownEditor` is the live editor Session Notes uses. Text is
formatted while the learner types, and the Markdown itself shows at the caret. Use it
instead of bundling an editor:

```ts
let text = card.answer;
const editor = ctx.ui.mountMarkdownEditor(container, {
  label: "Answer", value: text, onChange: next => { text = next; },
}, { signal });
editor.focus();
```

- `onChange` runs only when the learner edits, so text they never touch can be saved
  back exactly as it was loaded. Line endings are LF in the text it passes.
- The text stays as typed until you pass `value` in an update. That replaces it without
  calling `onChange`. Other updates, such as `{ disabled: true }`, leave it alone.
- It has no border and .75rem of padding. In a container with a set height it fills the
  container and scrolls. Otherwise it grows with its text from the container's
  `min-height`. Alignment and `--lh-prose-size` come from the container. Don't style
  the elements inside it: they can change.
- Tab and Shift+Tab indent. Escape leaves the editor, and the next Escape closes the
  tab, dialog or window around it, so don't add your own Escape handling.
- `find` turns on Find with a magnifier at the top right and Ctrl/⌘+F in the editor. Its
  text names the control, for example `"Find in notes"`.
- `scrollToEnd()` scrolls an editor with its own scrollbar to the end, without moving the
  caret or focus. It does nothing while the editor is hidden.

The editor loads the first time one is mounted. `update`, `focus` and `scrollToEnd` work
straight away: the calls apply once it has loaded, except that a click or key press
before then cancels `focus`. Older apps do not have this method; feature-detect it if
your plugin supports them.

**Code in an editor.** Use `ctx.ui.highlightCode({ text, language }, { signal })` for
an editor that owns the actual text and selection. Unlike `mountMarkdown`, this does
not render or mount anything. It returns sorted, nonoverlapping `[from, to)` UTF-16
ranges into the **exact** `text` passed (no normalization, including CRLF and tabs).
Use `light` or `dark` for the current host mode; both use the same syntax palettes as
native code fences. Gaps and `null` colors inherit your editor's text color. The API
supplies foreground colors only, not HTML, fonts, backgrounds or custom grammars.

```ts
if (typeof ctx.ui.highlightCode === "function") {
  try {
    const result = await ctx.ui.highlightCode({ text: snapshot, language: "js" }, { signal });
    if (!signal.aborted && !ctx.signal.aborted && isCurrentSnapshot(snapshot)) {
      setEditorMarks(result.status === "highlighted" ? result.ranges : []);
    }
  } catch (error) {
    if (!signal.aborted && !ctx.signal.aborted) throw error;
  }
}
```

This is additive to API v1. Older hosts may not have the method; feature-detect it
and leave the source readable without marks. Keep text and selection in your editor,
not in an HTML replacement. Use an editor/mount signal, cancel superseded work, and
check snapshot identity before applying any result. Either caller or activation abort
rejects with the signal's reason; handle cancellation as normal. Invalid argument
types reject with `TypeError`.

Empty source and plain text (`text`, `txt`, `plain`, `plaintext`, or `""` as the
language) return `highlighted` with no ranges. Bundled grammar names and aliases are
case-insensitive. A `plain` result leaves all text unstyled: `unsupported-language`
for unknown grammars, `too-large` for input or token limits, `unavailable` for busy,
failed, or slow highlighting. The host currently admits at most 24,000 UTF-16 units
of source, 400 lines, 2,000 UTF-16 units per line, 64 units of language name, and
4,000 output tokens. There are up to four concurrent plugin requests and four new
grammar loads started by plugins in flight per app window. Readiness waits up to five
seconds for grammar loading. Ready calls run in separate tasks so the browser has a
chance to paint between them. The first use of a grammar may need to compile regular
expressions. Tokenization falls back to plain after a soft 150 ms budget on first use
or 40 ms on later uses. A synchronous regex cannot be interrupted mid-scan, so these
are not hard wall-clock limits. Debounce edits and use
bounded code regions rather than submitting a whole document on every keystroke.
Highlighting does not log source, send it to a service, or write it to disk. This
API and plugin Markdown do not use the native transcript token cache. They discard
their mutable tokenizer state after each call, sharing only bundled grammar and
palette assets and compiled literal bundled patterns. This describes the host's
caches, not browser isolation. Host grammar chunks may load on demand.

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

**Floating windows and pinning.** Use `ctx.ui.openFloatingWindow({title, content}, {signal})`
for a page-owned nonmodal window with a host caption, drag/resize handles and close
control. It takes the same current-page or exact-target overloads as `openSurface`.
Opening either with `{signal, dockable: true}` opts in to the host's Pin control;
it is not a prop you can change with `update`. The host moves the existing content
to the owning page's right panel and uses the widget's nonblank `title` for its
tab. Unpin returns to the original presentation. Neither direction calls `onClose` or remounts your content;
temporary anchored popups may dismiss. On browsers without `Element.moveBefore()`
(such as Safari, iOS browsers using WebKit, and older browsers), moving the same
DOM nodes can still reload embedded frames, pause media, or lose editor focus or
selection. The host restores focus or selection where safe and possible. The X
on the tab is a real close. Don't add a second copy of the widget or its chrome.
An ad hoc opening remains temporary even when pinned.

**Side questions.** `ctx.ui.openSideQuestion(anchor, props, {signal})` opens the app's
own Side question window over a conversation your plugin owns, for example a
[managed agent](#managed-conversational-agents). The host renders and places the window,
including dictation. It makes no model call and saves nothing, so update `messages`,
`partial` and `answering` as the reply arrives, and keep `draft` yourself.

- `anchor` is a visible focusable control on the current page, usually a button, or an
  element holding only that control. A visible control outside the page throws. A hidden or
  disabled one, or an element without one, opens nothing. If the control is in a shadow
  root, pass the control itself. Don't use one in a menu or popover: the window closes
  with it. A [top-bar item](#custom-top-bar-controls) in **More plugin actions** is fine: More
  closes and the window opens. It also stays open when the item moves between the bar and
  More, which pinning can cause. Pass `ctx.signal` there, because the item's own `signal`
  ends at each move.
- The window opens at the top right, below the page's controls. Opened from inside a
  surface or floating window, it stays in front of it, including when the learner pins or
  unpins a surface. A surface opened later covers it. A floating window opened later is in
  front of it, unless a surface covers the page: that also covers floating windows, so use a
  dialog there instead. Unpinning brings the unpinned window to the front, as it does for
  surfaces.
- It closes when `anchor` is removed, moved off the page or left without a control, or the
  content that owns it ends. To show progress on the control once the window is open,
  disable it rather than replacing it. Closing this way and `dispose()` don't call
  `onClose`. When the learner closes it while dictating, the words reach `onDraftChange`
  first.
- `onAsk` returns or resolves `false` to keep the draft. Resolve it once you accept the
  question, not when the reply is done: until then, or until `answering`, another Send or
  Retry does nothing. **Retry answer** appears only with `onRetry`, while the last question
  has no reply.
- `actions` are buttons above the input. Plain **Tab** moves from the input through
  **Stop**, **Retry answer** and the enabled actions, where shown, then back.
- `readOnlyReason` shows your text instead of the input, dictation, Send and Retry, for a
  conversation that can't continue. Your `actions` stay, and so does **Stop** while
  `answering`.

#### Registered page windows

Register a factory during activation if the host should remember layout per page:

```ts
const outline = ctx.registerPageWindow({
  id: "outline",
  title: "Outline",
  dockable: true,
  mount(container, context) {
    const heading = container.ownerDocument.createElement("h2");
    heading.textContent = context.surface === "session" ? "Session outline" : "Outline";
    container.append(heading);
    // Use context.signal for per-mount requests and child widgets.
    return () => heading.remove();
  },
});
// In a learner-invoked action, on the current page or its exact target:
const opening = outline.open();
// opening.dispose() closes and forgets this particular opening.
// outline.close() closes and forgets the current page's opening, even if it restored passively.
// outline.dispose() unregisters the factory and forgets every page's opening.
```

Registration itself opens nothing. `open()` captures the current page synchronously;
`open(surfaceTarget)` requires the exact live target. Reopening on the same live page
reuses the instance. Explicitly opening a pinned instance, including a restored pin,
selects its tab and requests that the right panel show. The usual narrow-width
suppression still applies. With no saved layout for this window on the page, an explicit
open uses the learner's last Pin/Unpin choice for that registration, even in a different
session. If it can't open docked, it opens in its declared `presentation` without
changing the choice. `presentation` defaults to `"floating"`; `"surface"` is a full-page
cover. The Pin control is offered only for `dockable: true` with a matching right panel.
The cover's `background` is `"dimmed"` by default, or `"opaque"` as with `openSurface`;
it does not change floating or pinned presentation. A cover that was left pinned returns
pinned, and Unpin brings back the cover. An unpinned cover does not reopen on its own.
A floating window returns at the saved position and size, fitted to the current viewport.
Restored layout does not take focus.

Use `close(target?)` to close and forget the exact opening without selecting or revealing
its tab, including one that restored without an `open()` call. Like `open()`, it captures
the current page when no target is supplied and throws for an expired explicit target.
If there is no opening for that registration on the live page, it does nothing.
A closed window stays closed on return to the page. Closing doesn't change the
Pin/Unpin choice, which is kept in browser storage like Side Questions (on desktop,
it lasts until the app quits).

Only the page's window layout survives app restart. Each return mounts fresh
content and a fresh `context.signal`. To keep plugin data or drafts, use your own
plugin storage. Existing `ctx.ui.openSurface` and `ctx.ui.openFloatingWindow` calls do
not gain persistence, even with `dockable: true`. `registerSidePanel` is still the
simpler choice for content that should always be a side tab. Plugins supporting older
LearnHarness releases must feature-detect `registerPageWindow` (and `close` on its
registration if used) or set their minimum version.
See the [page-window contract](plugin-session-extension-contract.md#registered-page-windows).

#### Right panel

The nonmodal right-hand split is shared with docked native Side Questions.
The page reflows beside it; the learner controls the width. Multiple entries have tabs,
and the learner can drag a tab to split the panel into several side by side. Each shows
its active tab, and only shown tabs are interactive. Switching or moving tabs, or hiding
the whole panel, keeps live content mounted for that visit, so size content to its
container rather than to the window.

- **Registered (recommended for ordinary panels):** `ctx.registerSidePanel({id, title, mount})`
  during activation gives the host a factory with a stable identity. Registration alone
  does not open a tab. Call the returned registration's `open(target?)` from an action or
  other current-view interaction. Repeated opens select the same entry in that view,
  rather than creating duplicates. The host can reopen it when the learner returns, using
  a fresh container and mount context.
- **Temporary (ad hoc):** use `ctx.ui.openSidePanel(props, {signal})` or
  `ctx.ui.openSidePanel(surfaceTarget, props, {signal})` for one-off content, such as a
  selection result that should disappear when the learner leaves. Each call creates an
  independent entry with controlled props and optional `onClose`. No registration is
  required; the entry and its local state do not survive leaving or reloading the page.
  Existing plugins using this API behave as before.

For example, inside `activate(ctx)`:

```ts
const notes = ctx.registerSidePanel({
  id: "notes",
  title: "Notes",
  mount(container, context) {
    const label = container.ownerDocument.createElement("p");
    label.textContent = context.surface === "session"
      ? `Notes for ${context.sessionId}` : "View notes";
    container.append(label);
    return () => label.remove();
  },
});
ctx.registerAction({
  id: "open-notes", name: "Open notes",
  run(context) {
    if (context.surface === "session") notes.open(context.surfaceTarget);
    else notes.open();
  },
});
```

Place the action or give it a shortcut as described above. `open()` captures the current
view synchronously; pass an explicit live `surfaceTarget` to bind to an earlier capture.
Explicit expired targets throw for a live registration; expired handles cannot affect
a later opening. The mount
context distinguishes `home`, `draft` (teaching/practice), `session`, and `plugin-view`.
It includes a fresh opaque target and **per-mount** `signal`; session contexts include
the detached readonly `view` snapshot, and plugin-view contexts identify the viewed
plugin and view. Pass that signal to nested UI and release resources in mount cleanup.
Never retain the container, target or callbacks after the mount expires.

Closing a registered tab, or calling its exact opening handle's `dispose()`, forgets
that opening. Registration `dispose()` unregisters it and forgets its openings across
views. Ordinary page departure or transient mount/activation failure releases live
resources but does not imply explicit close: remembered entries can remount on a return
visit. Keep stable IDs across compatible builds; use different IDs for different panel
identities, never IDs containing learner content. The host owns bounded, per-view layout
preferences (not plugin data), including order, active/recent tabs, visibility and width.
These can survive browser reloads and desktop app restarts when storage is available,
but never include panel content, unsent drafts or DOM. Reload plugin-owned data from its
normal source at each mount.

See the [right-panel contract](plugin-session-extension-contract.md#9-public-right-panel-contract)
for exact lifecycle, restoration and keyboard behavior.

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
API keys in `credentials.json` directly in `ctx.dataDirectory`. The shared agent file
access guard refuses reads of that filename and its `.credentials.json-<uuid>.tmp`
atomic-write temporary; recursive file searches skip them. This is a filename/location
convention, not a secret store, sandbox, content scanner or guarantee that file names
are hidden. Other plugin data remains subject to the ordinary file access policy.

### Scoped file storage

Use `ctx.storage.withWriteScope` when readers and writers of plugin-owned files
must agree on a read/check/write sequence. It waits for the plugin data directory's
turn in a process-local FIFO, then calls your **synchronous** callback. Finish model
work and other asynchronous preparation before entering it; recheck facts that
could have changed while waiting. Use the same scope for writes from different
entry points, including extract and purge hooks, and for reads that need a coherent
view of several files.

```ts
await ctx.storage.withWriteScope(files => {
  const rows = files.readJsonl("events.jsonl", { confirmDurable: true });
  const seen = rows.some(row => typeof row === "object" && row !== null && "id" in row && row.id === event.id);
  if (!seen) files.appendJsonl("events.jsonl", [event]);
  // Build derived state from what actually committed inside this scope.
  files.replaceText("view.json", JSON.stringify(buildView(seen ? rows : [...rows, event])));
}, { signal });
```

The callback cannot await, acquire another scope, or keep the file operations for
later use. Await the scope itself before returning from an extract or purge hook.
Activation, cancellation, and host-supplied hook authority are checked at admission
and around writes. Synchronous filesystem calls cannot be interrupted. A scope
rejected after work began may already have written durable records; no rollback is
performed. If a file method throws, even because of invalid input, no more file
methods can succeed in that scope, and the scope rejects even if the callback
catches the error. Re-read and reconcile under a new authorized scope instead of
blindly repeating an append. The helper does not decide which record identity, source
revision, references, or purges are valid; recovery still needs current authority.

- **Read:** `readJsonl` returns valid **LF-terminated** rows in order. A safe missing
  file is empty. Any malformed completed line (including a blank line or invalid
  UTF-8) refuses the read. An unterminated suffix is not a row, even if it is valid
  JSON. Ordinary reads do not modify or flush the file. If you need to base a
  receipt or deduplication on already-visible rows after interruption, request
  `confirmDurable`: it validates and flushes that existing ledger on the same
  write-capable descriptor without changing the bytes. An unterminated suffix
  still does not count as a row.
- **Append:** validates the input and existing ledger, removes only its
  unterminated suffix, appends the new complete lines in order, and flushes before
  reporting success. An empty append does nothing. A failed/interrupted append can
  leave complete rows or a partial suffix.
- **Replace:** `replaceJsonl` and `replaceText` publish complete replacement bytes
  using an exclusively created, flushed same-directory temp and rename, with no
  in-place fallback. An interrupted process can leave its temp behind; later
  replacements do not scan for or delete those leftovers.
  `readText` returns strict UTF-8 text or `undefined` if missing. Invalid UTF-8
  bytes and replacement strings with lone surrogates are refused. Use strict reads
  before rewriting authoritative records; rebuild derived files from authoritative rows.
- **Limits:** 64 MiB/100,000 rows per JSONL file, 1 MiB per physical row (including
  LF), and 16 MiB per append or text file. On both read and write, a complete
  JSONL row may have at most 64 edges from its root (depth 0) to any value. Count
  row wrappers and edges to terminal values, but not the outer array of rows.
  Limits refuse the operation; they do not discard rows. Write plain finite JSON:
  own enumerable data fields, dense arrays, no cycles, getters, or custom serialization.
- **Ownership:** pass relative `/`-separated paths with nonempty `[A-Za-z0-9._-]+`
  components. No component may end in a dot or use `CON`, `PRN`, `AUX`, `NUL`,
  `COM0`–`COM9`, or `LPT0`–`LPT9` (case-insensitive, including with an extension).
  Traversal, links, special files, generated temp names, and host paths (including
  `agents/`, `tasks/`, `usage.jsonl`, record coverage, and configured credential
  files) are refused. Each file lookup checks all protected credential locations.
  If any of those locations cannot be resolved safely, even an unrelated scoped
  lookup is refused. A missing auth file at an otherwise resolvable location does
  not block scoped access. Plugin files can live under `records/<kind>/`, but
  those directory positions cannot be file targets. New files use owner-only
  mode on POSIX. This is a file safety check, not a sandbox; `ctx.dataDirectory`
  is unchanged.

The file guarantees protect against process interruption, not power loss. A scope
is neither a multi-file transaction nor a lock for other processes or raw filesystem
access. If several records must be applied together, the plugin must decide how to
represent completion and what a retry should do; a completed row is not a receipt
for unrelated files. Host-owned extraction coverage is separate from plugin writes.

### Read-only native learning records

`ctx.learning` is read-only:

| Member | Meaning |
| --- | --- |
| `directory` | Learning-data path, not a credential path |
| `listSessions()` | Saved summaries with exact kind IDs and current busy/compacting flags. A missing saved kind is listed as `teach`. |
| `getSession(id)` | The complete native record, with its saved kind and supported record version. Returns `null` for a missing session; invalid IDs throw. |
| `graph()` | Current graph projection |
| `readGraphFile(name)` | Host-interpreted ledgers, sources, positions, format/render metadata; sources are a record array |

Read `getSession(id).messages` (when the record exists) for the native transcript,
including learner answers, thinking, and mistakes. It is not replaced by a graph
summary or rendered transcript. Cross-file reads are not transactional. Write derived
feature data to plugin state, never core learning files.

#### Compatibility: session kinds and record versions

Plugin API v1 keeps the existing read methods but explicitly widens their result
domain. Both include plugin-defined sessions and return the exact `<pluginId>:<localId>`
kind ID, rather than filtering those sessions out or relabeling them `teach` or
`practice`. `getSession(id)` also returns the actual supported record `version`:
ordinary native writes use `2`, and newly bound plugin sessions use `3`. For older
records, an absent `kind` means `teach` and an absent `version` means `1`.

If a plugin assumed a closed `teach | practice` union, handle those known IDs and
provide a generic fallback for other IDs; do not infer a plugin session's shape
from its ID suffix. If code assumed a fixed record version, update
it to use the documented SDK fields and handle versions it does not understand
without interpreting them as a known format. The host still refuses records newer
than it supports. Plugins need no opt-in or migration of saved transcripts.

## Existing agents and content renderers

`registerInstructions({agents, text})` and `registerTools({agents, create(context)})`
are additive contributions targeting `prober`, `teacher`, `practice` and/or `free`. They do not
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
The host adds a **Copy source** corner outside the plugin mount in the transcript.
It copies the complete Markdown fence, including its language and metadata.
Built-in Mermaid/dedicated/hidden tool claims stay reserved; collisions report errors.
Producer identity is metadata, not a sandbox preventing cross-plugin tool presentation.
Use safe text/trusted assets, never unsanitized model HTML. A renderer does not create
pending learner input: use the dedicated question/problem APIs for that.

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
sessions; set `prompts.practice`. `shape: "free"` runs one ordinary conversation agent
from the first turn; set `prompts.free`. It has no teaching phases, plan, quiz types,
practice problem/conclusion pairs, or Session Structure. It keeps the transcript,
composer and Side Question. A prompt or tool delta for a phase the shape does not run
fails registration. Each prompt takes one of two forms:

- A **string** replaces the native phase fragments between the shared base prompt and
  the shared appendix. Practice has no shared base: its string is followed by the
  practice appendix only. Free keeps the shared base, honoring the learner's enabled
  override, and has no implicit appendix.
- A **nonempty ordered list** defines the entire phase prompt. Each `{ text: "…" }`
  inserts plugin text; each `{ segment: "shared/15-accuracy.md" }` inserts that shipped
  host segment, honoring its enabled learner override. Use the same paths shown in the
  agent prompt settings, including `system-prompt.md` for the shared base. Unknown
  paths fail registration. No base, phase, or shared fragments are added implicitly.

Neither form makes plugin text user-overridable. Matching plugin instructions and
model-specific delivery rules still apply separately. See the [Takeaway Notebook
example](../examples/plugins/takeaway-notebook/README.md) for two short ordered recipes.

`tools.prober`, `tools.teacher`, `tools.practice` and `tools.free` are deltas in
the shape of the learner's tool toggles: `false` removes a native tool, absent keeps it,
and the learner's own `false` still wins. `probe_done` and `plan_init` are always kept.
In legacy practice, `conclude` is kept; in selected practice it follows `problem`.
Other plugins' ordinary instructions and tools still apply according to their usual
filters. By default, quiz types apply additively unless narrowed with `sessionKinds`,
and additive problem types are offered in practice sessions. Neither type is enrolled
in a free session. Free uses ordinary prose and starts with `read`, `ls`, `find`, `grep`,
`show_image`, `research`, `pdf`, `demo`, `visual`, `query_sessions`, `grep_sessions`,
and the ungraded `ask_user_question`, subject to their ordinary prerequisites and
learner switches (both saved-session tools share the Session tools switch). Nothing
in this loadout is forced: use `tools.free` to remove individual defaults. Ordinary
plugin instructions and tools must name the `free` agent to apply.

A teaching kind can set `quizTypes` to a nonempty list of its own local quiz type ids.
Only matching `availability: "selected"` registrations are offered, in their registered
phases; additive plugin quiz types are not offered in these sessions, even when filtered
to the kind. Native tools still follow the ordinary tool delta and learner settings. A new
session requires at least one runnable listed variant; built-ins do not stand in for a
missing registration. The opt-in is saved at creation, so adding a list does not convert
older sessions. Removing the list makes opted-in sessions read-only. See the
[question contract](plugin-question-contract.md) for selected quiz arguments and reveal.

A practice kind can set `practiceLifecycle: { problems: [{ problemTypeId, concludeTypeId }] }`.
This adds the kind's own `availability: "selected"` problem types and their registered
conclusions instead of enrolling additive plugin problem types. The list is nonempty;
one problem has one closer, and multiple problems may share one closer. A new session
needs at least one runnable pair. The opt-in is saved at creation and does not change older
sessions. See the [practice contract](plugin-problem-contract.md#selected-problem-and-conclusion-pairs)
for the minimal tool envelopes and optional conclusion renderer.

`record` names where the session extracts: `"graph"` for the native graph, or
any plugin's full record kind id. Omit it for no extraction. Many session kinds
can use the same record; each kind uses at most one. A no-record kind still
has a sidebar draft and filter, but no record home, coverage ring or record
traces to purge. An optional `icon`
(trusted SVG markup, like action icons) marks the kind in the app; without one the host
shows its generic plugin icon.

Every active session kind gets a door: a sidebar button after Teaching and Practice that
opens a draft at `/chat/new?kind=<pluginId>:<localId>`, titled "New <label> session", and
its own segment in the sidebar's session filter. Session rows show the kind's icon.

A practice-shaped kind's sessions get the practice surface: the problem dock and the Next
pause between problems. Its draft offers graph node picks only when the kind records into
`"graph"`. The session's top bar shows the plugin kind's own icon and name for every shape.
In contextual actions, a free session has `kind: "free"`,
`view.phase: "free"` (one agent, not a phase progression), and its own exact
`sessionKindId`. Top-bar placements and shortcuts can target `sessions: ["free"]`.

A plugin record can optionally define `practiceTargets: { description, resolve }`.
`description` tells the model which references it can supply in `target` on any
new problem for that practice session. `resolve(targets, { chatId, sessionKindId,
recordKindId })` reads the owning record and synchronously returns `{ ids }` with
stable record identities, or `{ problems }` with validation feedback. Do not write,
allocate ids, or queue work in the resolver. Put new material in the problem's own
payload. Without a resolver, the host omits the field from the tool schema. A
supplied target that the record cannot resolve fails the tool call, not the turn;
there is no graph fallback. An explicit `record: "graph"` instead uses the native
saved-node lookup, even with Graph or extraction Off; validation does not write or
extract anything.

When a successful pose is saved under a live record binding, its result's
`lhPracticeTarget` records the exact call occurrence, record kind, and accepted
ids (if any). An untagged pose does not call the resolver and can still be posed
and concluded when the record is unavailable; it then has no stamp. The
assistant's original arguments are unchanged. Read accepted ids from the saved
acknowledgement, not from a re-run of `resolve` or from the raw spelling in the
call. The stamp is not sent to the model and does not grant permission to replay
a pose.

A record kind owns extraction and storage; the host owns chunking, triggering and
coverage bookkeeping. After a turn, once a session's uncovered raw-transcript tokens
reach `chunkTokens` (default 4096, minimum 500), the host delivers the oldest uncovered
messages in saved order. `batch.messages` contains only those members. A matched tool
call and result travel together when both are uncovered, even if they exceed the batch
budget. The host does not wait for a future result or feedback. All batches in a run
share one immutable saved transcript at `batch.context.messages`; the parallel
`batchMessageIndexes` and `batchMessageFingerprints` arrays in `context` locate and
identify that batch's members. Both views are unfiltered: learner turns, assistant
text, thinking and tool calls, tool results, and host markers.

For selected practice, the problem owner's record can also read
`batch.context.practiceProblems`. It lists every selected problem of the owner that the
host accepted in the captured session, in saved order. Each entry has the saved problem,
the accepted attempts and, once the problem is over, an `end` that is either `"concluded"`
with the validated conclusion or `"dismissed"` with the dismissal's message. All indexes
refer to `batch.context.messages`. Every batch in a run gets the same list, including
problems from earlier batches and one that is still open; use `batchMessageIndexes` to see
what is new. A listed message can already be covered; it is not delivered or credited
again. The list is absent when there is none, and a record from another plugin receives
the full raw context but not this list. Read selected
poses, attempts, conclusions and dismissals from this list, not from raw markers. Any of
the owner's that are not listed do not count in this capture. That includes one the host
accepted when it was saved, if a later message has since made it ambiguous.

After an authorized `extract` returns, the host atomically checkpoints only that
batch's members. Context is not covered by being read. The record write and the host
checkpoint are separate; delivery is at-least-once, with the same `batchId` for the
same members, so make writes idempotent by `batchId`. Editing a saved message reopens
its coverage. A change to the captured transcript prefix revokes the run, even if
restored. An ordinary suffix append or a metadata-only update does not revoke the run;
a malformed append that changes which of the owner's problems, attempts, conclusions or
dismissals the host accepts from the captured prefix does.
The host runs extraction
batches and purge hooks for one record kind one at a time across sessions; different
record kinds can run independently. `batch.signal` aborts on revocation, including
Stop, extraction Off, deletion, or loss of the exact session/record registration.
An aborted batch is never checkpointed. Direct `ctx.inference.stream/complete` calls
inside `extract` reject with a catchable `AbortError` if the batch loses authority or the
hook ends. If a batch has lost authority, catching that abort and returning does not
mark it covered.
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

Folder deletion does not invoke plugin purge hooks. A folder containing plugin
sessions can be deleted in `preserve` mode, but its `purge` request is refused.

The host also owns the record's lifecycle controls. The plugin's settings page shows an
"Extraction into <label>" switch per record kind (on by default; stored in the app's
settings, not the plugin's): Off cancels queued and unfinished work, disables the
post-turn trigger and coverage ring, and refuses manual extraction (`409`, code
`record-extraction-disabled`). Stop cancels only the current admitted run. Both leave
completed checkpoints intact. Switching back On does not revive a cancelled run.
The coverage ring measures against the record's own `chunkTokens` and goes inert while
the record's plugin is unavailable.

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

A new plugin session saves the kind's declared shape and, if present, its
record ID. A saved no-record binding does not fall back to the graph.
Use a new session kind ID if the shape or record choice changes. When the saved kind is unavailable or its live
declaration no longer matches, the session opens read-only: turns and side questions
return `409 session-kind-unavailable`; rename, export and deletion without purging
stay available. Older plugin chats without a saved binding remain history only.

When only the record is unavailable or its extraction is Off, sessions can still
start and continue with the same binding. No extraction runs until it is available
and On and a fresh extraction is admitted. Explicit purge requires the actual saved
record; the host never guesses a replacement. Session action contexts, placements
and submission targets carry `sessionKindId` alongside the shape `kind`. A bound
chat retains its saved shape for replay, even when it cannot run; a legacy unbound
chat has no known plugin shape. Top-bar placements can target exact kinds with
`sessionKindIds`.

### Free sessions and existing plugins

In a free session, a plugin's submission interceptor does not run until the plugin opts
in: neither `hasPendingInput` nor `intercept` is called, so it cannot change, cancel,
delay or enable a send there. **`freeSessions` is optional and defaults to `false`.**
Teaching and practice sessions, including plugin kinds of those shapes, always run every
interceptor, whatever the field says.

```js
ctx.registerSubmissionInterceptor({
  id: "expand-snippets",
  freeSessions: true, // Optional. Default: false.
  intercept(input, context) { /* also runs when context.sessionKind is "free" */ }
});
```

Only `true` opts in. `false` and leaving the field out both mean "not in free sessions";
any other value fails registration.

App-wide shortcuts, panels and page windows need no opt-in: they keep working in a free
session and are told it is one. [Transcript entry buttons](#transcript-entry-actions) need
no opt-in either and show there too, but unlike those three they are not told the session
type. Because shortcuts, panels and page windows are told, released types that listed only
teaching and practice (or their agents) now include `"free"`:

| Released types | Now includes `"free"` |
| --- | --- |
| `PluginAgentKind` | the type itself, so also `agent` in tool and background-tool contexts |
| `PluginActionContext`, `PluginPageActionContext`, `PluginSidePanelContext`, `PluginSessionViewContext`, `PluginTopBarMountContext` (`readContext()`) | `kind` |
| `PluginSessionViewContext`, including every `view` of the contexts above | `phase` |
| `PluginSubmissionTarget`, `PluginSubmissionContext`, `PluginSessionViewInput` | `sessionKind` |

The `sessions` lists a plugin writes now accept `"free"` too: in `PluginActionPlacement`
(top-bar placements), `PluginTopBarItem` and `PluginShortcutViewScope`. You only need to act
on that if your own code reads these types and covers every value.

**What to do:** wherever your code covers every session type or agent kind (a
`Record<PluginAgentKind, …>`, a lookup keyed by `kind`, an exhaustive `switch`, or an
`else` that assumes teaching), handle `"free"`, then rebuild. Already built plugins are
not affected by the type change and keep running. Their own panel or window could still
behave wrongly in a free session if it only expects teaching or practice. This is the one
exception to API v1 only gaining capabilities, approved by the project owner.

[Selection actions](#selection-actions) are unaffected. The host never offers plugin
selection actions in a free session, not even the plugin's own, so `PluginSelection.kind`
is still `"teaching"` or `"practice"`.

**`minAppVersion`:** declaring `freeSessions` alone does not require raising it, because
0.9.3 ignores the field and has no free sessions. A plugin that registers a free session
kind, or otherwise needs free sessions, must require the release that introduces them.
**That version number is NOT SET YET.**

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
  Ready custom editor values remain mandatory. In free sessions it runs only with
  `freeSessions: true` (optional, default `false`; see
  [Free sessions and existing plugins](#free-sessions-and-existing-plugins)).
  [Session-extension contract](plugin-session-extension-contract.md).

Teaching and practice editor handles can optionally return `getPreferredContentWidth()`
from the posed content. With **Adapt question layout** on, the host may widen the open
dock within its existing bounds; plugins do not own the outer card. See the [editor
contract](plugin-question-contract.md#7-frontend-slots-drafts-and-lifetime) for timing,
units, and fallback.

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
live delivery waits for formatting. An accepted task can still run after its chat binding is
revoked, but the chat receives no further result content, and restart without the original
bound authority does not generate a generic fallback. Formatter failure/unavailable code
does not relabel the real task outcome. Missing task state produces an honest failure, not a fabricated result.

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

No sandbox/per-plugin process, hot replacement, programmable core-data writes, general
UI/forms or raw keyboard-event framework, or automatic replay of interrupted arbitrary
tools. The platform supplies mechanisms, not feature prompts, algorithms, defaults or
deletion policy; product decisions belong to the human.
