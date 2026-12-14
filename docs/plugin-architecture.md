# Plugin host architecture — API v1

This is the host-maintainer map. Start with the [authoring guide](plugin-authoring.md)
for plugin code and use feature contracts for normative public behavior. It describes
the matching source/build's API v1.

## Boundaries and ownership

Plugins are trusted local code. Backends execute cooperatively in the existing Node
server; frontends execute in the application page, not an untrusted iframe. Electron
renderer isolation and desktop HTTP credential boundaries remain in force, but the
plugin API is not a filesystem/network sandbox or resource-isolation guarantee.

The host owns package identity/compatibility, enable state, lifetimes, native session
contracts, persistence/admission and credential transport. Plugins own feature data,
prompts, tools, presentation, algorithms and product policy. Official and externally
installed plugins use the same host/APIs. No special Flashcards, Coding Questions or
Drawing Pad domain logic belongs in host infrastructure.

Backend learning APIs share native record interpretation and are read-only, not mandatory
filesystem access control. Cross-file reads are not transactional. Native user-driven
source management in the knowledge picker is not a programmable graph-write API.

## Source map

| Boundary | Main implementation |
| --- | --- |
| Public browser-safe contracts | `src/core/plugins.ts`, `plugin-modes.ts`, `plugin-ui.ts`, `plugin-agents.ts`, `plugin-workers.ts`, `plugin-questions.ts`, `plugin-problems.ts`, `plugin-submissions.ts`, `plugin-view-context.ts`, `plugin-tree.ts` |
| Server composition and runtime | `src/server/plugins.ts`, `plugin-host.ts` |
| Native external backend loading | `scripts/plugin-loader.cjs` |
| Browser module loading | `public/plugin-loader.js`, `components/plugin-manager.ts`, `plugins.tsx` |
| Core selection/build staging | `core-plugins.json`, `scripts/build-core-plugins.mjs` |
| Origin-aware writable data paths | `src/store/plugin-data-paths.ts` |
| Workspace metadata and plugin state | `src/server/workspaces.ts`, `src/store/workspaces.ts`, `src/store/plugin-workspace-state.ts` |
| Plugin page sidebar entries | `src/core/plugin-pages.ts`, `src/server/plugin-pages.ts`, `src/store/plugin-pages.ts`, `components/plugin-pages-client.ts`, `plugin-page-row.tsx` |
| Data/model adapters | `src/server/plugin-learning.ts`, `plugin-inference.ts` |
| Persistent conversations/tasks | `src/agent/plugin-agents.ts`, `plugin-workers.ts`; `src/store/plugin-agent-records.ts`, `plugin-task-records.ts` |
| Background result delivery/activity | `src/server/plugin-background-tools.ts`, `plugin-worker-activity.ts` and existing host jobs/steers |
| Agent tool contributions | Native agent composition plus `src/agent/plugin-question-tools.ts`, `plugin-problem-tools.ts` |
| Canonical question/problem submission | `src/server/plugin-questions.ts`, `plugin-problems.ts` |
| Frontend submission preparation | `components/plugin-submission-runner.ts`, `plugin-submission-adapters.ts` |
| Chrome/controlled UI/settings | `components/plugin-chrome.tsx`, `plugin-ui-host.tsx`, `plugin-settings-rows.tsx` |
| Surface identity, body coverage, shared frame/close and nonmodal panel | `components/plugin-surface-targets.ts`, `plugin-surfaces.tsx`, `plugin-surface-shell.tsx`, `page-surface-frame.tsx`, `host-close-button.tsx`, `right-panel-state.ts`, `right-panel.tsx` |
| Registered panel factories and layout restoration | `components/plugin-manager.ts`, `right-panel-restoration.ts`, `right-panel-layout.ts` |
| View-local snapshot readers | `components/chat.tsx`, `session-view-readers.ts`, native/custom dock owners |
| Authoring payload/types | `scripts/build-server.mjs`, `build-plugin-types.mjs` |

Bare filenames in a row share the preceding directory. These are implementation seams,
not supported runtime imports for plugin code.

## Package discovery, installation and lifecycle

Manifest API version is 1; app/package versions are numeric `x.y.z`. Validate identity,
paths, compatibility and built entries before executing code. Disabled packages are
inspected without evaluation. New Core and community plugins default to disabled.
Community execution also requires a persisted global opt-in (`communityEnabled`, the
Community plugins switch in Advanced settings); existing community
choices are suspended until it is on. Per-plugin choices share `plugins-state.json`
and survive app updates. Turning the Community plugins switch off fences live community execution
before saving the choice and immediately notifies every connected window, even during
other management requests. If saving fails, the process remains fenced and Settings
reports that restart may resume the previously saved mode, with a retry to persist Off.
Community teardown is per-package: retiring activation/cleanup gates only that
package's next activation or removal, not other packages or host management.
An ordinary activation still in progress remains serialized by the lifecycle queue.

Code/data locations are explicit:

| Purpose | Location |
| --- | --- |
| Authoring projects | Repository `plugins/<id>/` with generated `dist/` |
| Core code, app-owned/read-only | App `core-plugins/<id>/manifest.json` and flat built assets |
| Core writable records | `<learning data>/core-plugin-data/<id>/` |
| Community code | `<learning data>/plugins/<id>/dist/manifest.json` and built assets |
| Community writable records | `<learning data>/plugin-data/<id>/` |
| Pending community update, host-owned | `<learning data>/plugin-updates/<id>.pending` (bounded metadata and verified ZIP) |
| Automatic update opt-ins | `automaticUpdates` in `<learning data>/plugins-state.json` (plugin ID and attested repository only) |
| Terminal community-update result, host-owned | `<learning data>/plugin-updates/<id>.failed` (installed attestation and failed version/SHA only) |

Community data is kept outside the removable package directory. Existing
`plugins/<id>/data/` records move to `plugin-data/<id>/` the first time the
plugin is activated after this change; uninstalling the package then preserves
those records for a compatible reinstall.

`core-plugins.json` selects Flashcards, Coding Questions, Drawing Pad and Rich Code Blocks.
`plugins:build-core` builds/stages those packages, assets and licenses before supported
web/desktop dev and production builds. UI Showcase stays a developer example. Staging
validates before replacing old generated output; failed builds preserve the previous
staged tree. `build-server.mjs` requires the exact catalog, copies built core packages
and removes the exact traced standalone-root `plugins/` authoring tree. It never removes
runtime modules using broad `plugins`/`dist` globs.

The host loads core code directly; there is no startup copying/install journal or data
migration. Provenance is host-owned `PluginInfo.origin`, not manifest metadata. Core IDs
remain reserved when a package is missing/corrupt; community collisions are skipped and
reported separately without changing files or blocking the legitimate core package.
Shared corrupt enable metadata is refused rather than overwritten.

Electron sets `LH_DATA_DIR` to `<Electron userData>/data`; on macOS this is
`~/Library/Application Support/LearnHarness-forked/data/`. Ordinary development defaults to
repository `data/`. Backend activation and disabled-package task recovery use the same
origin-aware writable path resolver; neither falls back to old community copies of core
data. Recovery never executes plugin code or creates missing data directories.
Catalog staging folders (`.catalog-stage-*`) are excluded from plugin discovery and
plugin task recovery. Before either runs, catalog publication recovery can use a
recognized interrupted update's `old-dist` to restore the state-attested build.

Refresh discovers manual folders/first builds; admitted code changes require a server
restart. There is no hot replacement, separate development registration, runtime npm
installation or root-manifest fallback. Build cleanup must
never reach sibling data or follow symlinked/misplaced data inside build output.

The website repository owns the public community catalog and its pinned release metadata.
The Available list in Settings → Plugins reads `https://learnharness.ai/community-plugins.json` (schema version 1);
there is no app-side listing seed. The app's parser and Core ID list define the
consumer contract: `tsx scripts/sync-community-catalog.ts [--check] <website-checkout>`
validates the feed in place and generates the website's `plugins/catalog-contract.js`
and Node-only maintenance verifier under `plugins/catalog/`. The verifier is generated
from the same ZIP and manifest validation used by the app installer; it reads bytes
in memory and never executes plugin code. Discovery without a known ID requires one
eligible built manifest layout, and may validate a package whose minimum app version
is newer than the installed app. Compatibility selection is separate. Sync never
copies or changes listing data. The website maintainer README documents curation
and publication.

Install chooses the highest compatible listed release and refetches the catalog before
installing. It verifies the pinned public GitHub ZIP against its SHA-256, package
identity, manifest compatibility and built layout; see the package convention in
[plugin-authoring.md](plugin-authoring.md). Install leaves the plugin off; updating
requires a disabled, unchanged catalog build from the same repository, and requires
restart before explicit Enable. An installed plugin's detail page shows "Update to vX"
when the catalog offers a newer compatible release. Delisting affects later catalog installs, not existing
local builds. There is no offline install fallback.

In a plugin’s own Settings, **Update now** is available for enabled or disabled
community plugins whose installed `dist/` still matches the host’s catalog
attestation. The host checks a fresh compatible release, downloads and verifies the
requested SHA, and atomically stages one ZIP per plugin without replacing or loading
code. A newer manual request may replace the staged ZIP after it verifies. The app
never restarts itself. A subsequent permitted cold start compares a single fresh
catalog against the exact staged repository, ID, version and SHA (even if a newer
release is also listed). Before fetching or holding any activation, it checks that
pending updates still match the installed attested builds; a local edit or Browse
replacement makes a stage stale. It rechecks the attestation and ZIP before replacing
`dist/`, retaining the saved enable choice and `data/`. Startup revalidation never
re-downloads a pending ZIP. An unavailable catalog leaves eligible updates pending.
A catalog refusal or failed verification/publication discards the failed stage.

**Automatic updates** is off by default and available for the same attested builds,
independently of whether a plugin is enabled. The process-wide host runs one initial
pass after cold-start apply decisions settle, then no more than one pass per 24 hours
while it stays up. Restricted mode suppresses the pass and defers the initial one
until Community plugins are allowed. A pass shares one fresh catalog among eligible
opt-ins and uses the same verifier and staging path as **Update now**. It never
replaces an already-pending ZIP. Turning the opt-in off cancels unpublished automatic
work, including during downloads, but does not touch any published stage or manual
request. Changing that preference does not trigger an extra pass. Uninstall clears it.

On a terminal failure with a proved installed/target binding, the host records only
that binding and the failed version and SHA. Automatic selection excludes that
version (including re-pins) for that installed attestation, not other compatible
versions newer than installed. A strictly newer target clears the result after
successful staging; a new terminal outcome replaces it. A successful apply changes
the installed attestation. Uninstall or an admitted manual **Update now** clears
the result; Update now resets it before the download. An offline or transient
transfer failure does not itself write or clear a result.
If the host exits after saving a terminal result but before removing its failed ZIP,
a permitted start recognizes that exact artifact without a fetch. A failed manual
replacement does not invalidate an already-ready ZIP.

Before task recovery and plugin discovery, the host checks for an interrupted
Settings or disabled-only Browse update. It keeps a live build that matches saved
attestation, or restores a proved old build if publication left no live `dist/`.
If the old backup matches saved attestation and the live build exactly matches the
verified pending ZIP (Settings) or the retained candidate (Browse), a permitted cold
start finishes the original state commit locally, without another download or catalog
request. In Restricted mode the host can roll back a proved swap but never finishes
an update, contacts the catalog or changes pending bytes. If the host can prove it
rolled back the staged Settings update, it discards that stage and reports the
interruption once permitted. After settlement, the host retires the identified
rollback stage as a unit so the abandoned candidate cannot block a later reinstall.
A committed update is cleaned up without an error. Leaving Restricted can settle a
prior rollback without applying an update.

If the live build or the necessary evidence cannot be verified, the host leaves the
build and staging files untouched, does not activate an unverified build, and blocks
catalog updates for that plugin. Settings reports what happened when accessible.

Listings can include an advisory `downloadCount`: a nonnegative safe integer
counting release ZIP downloads, not unique installs. Missing or malformed counts
stay unknown; zero is a measured count. Browse shows known counts on cards and
in details. Its local A–Z / Most downloaded sort does not fetch again or persist
across openings. Most downloaded sorts measured counts highest first (including
zero), unknown counts last, and uses A–Z for ties. Download counts do not affect
compatibility or installation.

Browse uses the selected compatible release's optional `icon` name on its card.
It matches the size of Installed plugin icons and sits beside the first line of
the name, even when it wraps. The author starts at the card's left inset on its
own line below the name. The details heading shows only the plugin name. Icons
use the same bounded Lucide name format as the plugin manifest. Missing, invalid
or unavailable names and listings without a compatible release use the Puzzle
fallback. This metadata never affects package verification.

A release may declare `readme: { commit, path }`, where the commit is the 40-character
Git SHA resolved from the release tag and path is a canonical repository-relative README
file. Opening details fetches that exact file on demand via the app server from
`raw.githubusercontent.com`, capped at 128 KiB of UTF-8. Links resolve against the
pinned GitHub document. The catalog-only Markdown profile supports common sanitized
GitHub HTML and static PNG/JPEG images; scripts, custom styles, frames, active embeds,
plugin renderers and external image hosts are excluded. Image references resolve only
within the selected repository and commit. The server extracts at most 12 distinct
referenced image paths from the pinned README; the sanitized renderer intersects its
image references with that set. Image requests must match the displayed document's
repository, commit and README path as well as the current release checksum, so a
metadata-only feed update cannot mix screenshots from different commits.
Each image is fetched lazily through the server, capped at 1 MiB, 4096 pixels per axis
and 8 million pixels, with a fixed raster MIME type. Unsupported or failed images show
alt text rather than fetching the original URL. Session and startup rendering are unchanged.
Releases without `readme` retain the transitional website snapshot at
`community-plugins/<id>/<release.sha256>.json` (256 KiB JSON, 128 KiB Markdown);
these snapshots do not enable image fetching. Documentation failure never blocks install.

Catalog Uninstall removes only the verified, unchanged build of a disabled community
plugin. Uninstall on an installed plugin's detail page asks for confirmation, turns the
plugin off, then uninstalls it. The host retains its catalog provenance and disabled choice; a directory left
with saved data but no build is not an installed plugin. Successful Uninstall clears
any pending update. Installing the same catalog
source again publishes a new `dist/` alongside retained data, never overwriting sibling
files. If code from the removed build was admitted in the current process, restart
before enabling a reinstallation. Manual or locally modified builds are not removed
by the catalog. An installed plugin's detail page offers Uninstall without fetching the
remote catalog, including if a listing is removed or the feed is unavailable. While
community plugins are off (`communityEnabled` false) the list shows "Community plugins
are off." with a Turn on link, the Installed list still shows community plugins, dimmed
with their toggles disabled, and Available shows nothing from the catalog and does not
fetch it.
Uninstall does not remotely revoke any code and cannot undo prior
plugin effects; these are local, single-host lifecycle operations, not filesystem
transactions. Publication is serialized within one host, not across processes or
editors sharing a profile. If an interrupted update cannot be verified, close all
hosts before inspecting the live build and `.catalog-stage-*` folders. Keep the saved
staging evidence and the plugin's `data/` while diagnosing the failure.

Backend activation is server-owned, frontend activation window-owned, view mounts
independently scoped. Abort and returned/registered cleanup revoke owned registrations,
widgets and cooperative work; async late results are fenced by instance/generation.
Module caching lasts until restart, so top-level side effects are not lifecycle-owned.
Navigation does not disable a plugin or stop its server-side tasks.

Only declared frontend/style entries and `assets/` are publicly served, never backend
code or persistent data. The frontend JSON operation bridge routes to the owning
backend's registered handlers; it is not an arbitrary router. Document conversion uses
a separate bounded multipart path, not that JSON bridge.

Activities mode metadata is registered only by an active backend. `registerMode`
validates and publishes metadata plus a server initialization hook; backend code never
imports or executes a browser renderer. Frontends independently register a renderer for
an explicitly declared `(pluginId, modeId)`. The host validates that pair against the
server catalog, creates unique workspace records, and scopes JSON state beneath the
owner plugin's data. Disable, unregister and missing renderer revoke availability but
preserve existing host metadata and plugin state. See the
[mode/workspace contract](plugin-mode-contract.md).

## Frontend presentation and interaction

The host owns view shells, titles, top-bar overflow and settings gear. Views mount only
feature bodies. Registering actions/views creates no implicit navigation: placements
explicitly target sidebar, graph or selected session/plugin-view top bars. An active
community plugin's sidebar placements move to Activities catalog cards unless the user
keeps the plugin in the sidebar (`general.sidebarPlugins`) or Activities is off.
`src/core/plugin-entry-points.ts` decides this; `PluginSidebarActions` and
`activitiesPluginActions` in `components/plugin-chrome.tsx` split the same list, and
cards run the action with the sidebar context. A card run also passes a run-scoped
`PluginActionLaunch` to `runAction`. When the action calls `app.openView` before it
resolves, `onOpenView` asks `/api/plugin-pages` for the plugin's one sidebar list entry
(organization key `plugin-page:<id>`). The entry is host metadata only and calls no
plugin code, and deleting it leaves the plugin and its data alone.
Async action
busy/repeat/error handling is host-owned. Settings → Plugins lists Core and community
plugins together; each plugin's detail page holds its toggle, entry point and, while it
is enabled, its own settings. Core rows carry a "Built-in" badge; community rows have
none. The list toolbar holds search, the Installed/Available filter and a ⋯ menu with
Refresh plugins, Open plugins folder (desktop app) and Advanced settings; the list also
shows reserved-ID conflicts. Available is a grid of catalog cards, each opening a detail
page with the readme and Install. Advanced settings holds the Community plugins switch
(turning it on asks for confirmation with the trust warning, turning it off is
immediate), plugin repositories (adding one asks only for a URL; the label is derived
from it), the authoring skill download and collapsed manual installation steps.

Explicit selection-action registration is an additive placement in the native
Cite/Ask toolbar, not a general action placement or shortcut. `selection-text.ts`
projects live native tutor text; `selection-action-registry.ts` adapts native and
plugin entries to one host list. `selection-toolbar.tsx` owns geometry, current
selection/page eligibility, local keyboard admission and matching-selection dismissal.
`PluginFrontendManager` verifies the exact activation/registration, snapshots the
quote metadata without DOM, guards sync predicates and keeps the accepted run
single-flight until settlement. Its composite registration/page signal supports
page-owned result widgets without tying their lifetime to the disappearing toolbar.
Cite and Ask keep their private composer and range-anchor behavior through the same
admission/rendering path. The [authoring contract](plugin-authoring.md#selection-actions)
describes the supported source and lifetime; no saved format or existing plugin
placement changes.

`ctx.ui` exposes controlled helpers rather than React/private component access.
Handles shallow-update props, dispose idempotently and follow their mount signals.
Values/persistence remain plugin-owned; selectors never mutate core model defaults.
Generic badges/colors do not interpret grades. `mountMarkdown` uses the actual host
pipeline with built-ins only, without auxiliary controls or plugin fence dispatch.
`mountTree` shares presentation/navigation primitives with Chains, not its domain
controller; callers own hierarchy/selection, sufficient width and scrolling.

Dialogs, menus, pickers and page-body surfaces use the shared interaction controller;
see [dialog/overlay rules](dialog-overlay-contract.md). One Escape has one owner,
covered content cannot receive native submit/dictation actions, and eligible focus is
restored without focusing detached/covered controls. Browser Tab navigation remains
unchanged. Declarative action shortcuts use `src/core/plugin-shortcuts.ts` for validation,
static scope-overlap/conflict resolution, and `components/plugin-shortcuts.tsx` for
route-keyed page readers and eligible dispatch through the existing action runner.
Shortcut metadata is captured at registration; dynamic disabled state stays live.
The existing `lh:keymap` store, Keyboard Settings and cheat sheet include plugin actions.
The interaction controller snapshots original foreground ownership at key capture;
only the same owner's page-body surfaces allow a plugin action through. UI factories
receive host-supplied plugin identity for this check, never author-supplied surface props.
See [action shortcuts](plugin-authoring.md#action-shortcuts) for the public contract.

Knowledge pickers capture opening origin. Page/surface origins use a main-pane view;
modal/Settings origins use a full-viewport modal with the parent still painted/inert.
Origin/widget lifetime and pending-load invalidation prevent stale graph loads from
opening on a successor view. Existing user source organization stays host-owned.

Page-body surfaces capture one live boundary (targetless) or use an explicit opaque
native target. Top bar/sidebar remain usable. Covered pages/surfaces remain mounted;
ordinary stack siblings do not acquire each other's lifetimes. Navigation expires
boundaries; tokens never revive on return. Dialogs/Settings remain in front regardless
of opening order. Titles are accessible names, not forced visible headings. See the
[surface contract](plugin-session-extension-contract.md#8-public-surface-contract).

Right-panel entries share the same live page boundary but are not interaction layers.
Actual sibling layout reflows the page body. Inactive content remains mounted but
hidden/inert; native Side Questions use the same region without moving thread state
outside Chat. For ordinary companions, authors register a stable factory during activation
and explicitly open it in a live view. Page departure expires the live mount, not the
registered opening; an explicit close forgets it. Returning to the view resolves the
factory through the active frontend lifecycle and mounts fresh. Ad hoc `openSidePanel`
entries are for one-off content that should disappear with the page. Bounded host layout
preferences store per-view identities/order/selection/visibility/width and native dock
references, not mounts, drafts or other content. The renderer uses browser localStorage
on the web and trusted IPC to the stable desktop profile in Electron. The preference is
neither a plugin prop nor a learning-data record. See the
[authoring guide](plugin-authoring.md#right-panel) and
[right-panel contract](plugin-session-extension-contract.md#9-public-right-panel-contract).

## Agent contributions and native input authority

Native instructions/tools, question types and problem types are admitted once per turn
as a package-atomic loadout. Core names remain reserved. Sorted package admission never
overwrites collisions; a bad package contributes nothing for that turn and gets a
visible warning without losing its unrelated backend/view. Captured tool executions
are revocable; unregister affects future loadouts. Native calls/results use the existing
runner/history, not a plugin-specific conversation framework.

Teaching questions and practice problems deliberately use different native authorities:

- **Questions:** a frozen per-turn registry and pose ledger attest successful execution.
  App-only `lhQuestions` metadata binds saved contracts to exact assistant occurrences;
  raw tool names/arguments/results do not create pending authority. Temporary pose acks
  are suppressed; canonical adoption gates actionable editors. Saved schemas/refinement/
  grading requirements govern answers. Validate → optional grade → save → continue;
  grading observations/errors do not fabricate native correctness. Required unavailable
  implementations keep pending input unavailable. See the [question contract](plugin-question-contract.md).
- **Practice:** accepted pose acknowledgement details contain `pluginProblem`; native
  acknowledgements already persist, so no second question ledger is needed. Native and
  plugin poses share one active-problem gate and the existing `conclude` assessment.
  Each submission validates, optionally processes, saves observations and continues.
  Missing/incompatible implementations leave the problem active but unavailable, with
  native dismissal; no text-editor fallback. See the [problem contract](plugin-problem-contract.md).

Grading/processing run inside the existing inline turn-preparation owner, not a new job,
queue or model pass. Identity/registration checks after awaits prevent late saves.
Explicit Stop/revocation aborts cooperatively and retains ownership until the callback
settles. HTTP disconnect/navigation alone does not cancel admitted server work. Historical
projection/retry/remount never recomputes saved grading/processing.

## Submission preparation, images and view snapshots

One frontend preparation runner captures target occurrence, ordered interceptors and
original dictation destination before awaits. It freezes detached context/input,
serially transforms learner values, rechecks ownership, then uses native POST/steer
admission. Preparation cancellation/failure preserves drafts; accepted delivery clears
only captured revisions. The lease ends at acknowledgment/refusal, not model-stream end,
so ordinary busy steering remains possible.

Acceptance callbacks are live/best-effort, not durable transactions. Lost acknowledgments
never authorize clearing plugin material. Model retries reuse saved transformed input;
internal steer-to-send fallback does not intercept twice. Builtin derived answers are
rebuilt by the host from captured native question data, not spread from plugin fields.
Plugin JSON remains subject to canonical saved schemas. See [session extensions](plugin-session-extension-contract.md).

Explicit native image blocks travel through existing byte/MIME, effective-model capability
and resize admission. Persisted normalized images reach both UI and model channels;
paths are not implicitly read, and base64 is not inserted into JSON answer strings.
Existing optimistic/canonical reconciliation prevents duplicate previews while preserving
uncertain drafts. No image asset store or broad provider/model-switch redesign is added.

Session top-bar `context.view` is a detached/frozen whole-session snapshot captured at
invocation. It reuses current browser messages, projected transcript and view-local
input readers; native/custom dock owners expose actual presentation/drafts without
DOM inspection, another history parser or a global store. Reads never save, flush speech,
reveal, process or submit. Data stays bound across awaits; opaque targets keep their live
lifetimes. Disabled predicates use lazy render snapshots; clicks capture afresh through
the action error boundary. See [view context](plugin-view-context.md).

## Inference, persistent work and recovery

`plugin-inference.ts` reuses host model/provider admission, consent, cancellation and
usage attribution. Catalog selection and purpose are explicit; no credential DTO,
custom transport or silent key fallback is exposed.

Managed agents persist native interactive conversations and pending external inputs under
plugin data. Definitions are reconstructed by activation, not serialized handlers.
Request IDs distinguish retries from new actions. Restart recovers waiting input and
marks in-flight runs interrupted; navigation merely detaches observers.

Result workers persist accepted input/configuration, native progress and a terminal
validated outcome under `data/tasks/`. First durable valid result wins, including falsy
JSON; cancellation cannot replace it. Disable/restart interrupts all unfinished work,
including queued tasks. Recovery never replays arbitrary tools.

`createBackgroundTool` returns a native dispatch ack and links a generic host job.
Worker outcome and later delivery are separate durable facts: persist generic outcome
before async formatting, use existing wake/steer gates and deterministic delivery IDs,
and retain readable fallback when formatting/plugin availability fails. Restart re-delivers
persisted results, not formatters/tools. A finished worker's pending delivery is not
canceled by END. Plugin renderers replace only the result body, not host identity/status/errors.

One process-global FIFO admission pool limits background **model streams**, releasing
permits before tools/child waits. It covers native background workers and all detached
plugin workers, not direct teaching/practice/compaction, interactive managed conversations
or raw plugin inference. `agent.workerRequestConcurrency` defaults to 8, accepts positive
safe integers and updates live. Purpose governs subscription consent, not pool membership.
Standalone worker activity uses Background agents without duplicating linked-job rows.

The existing per-window app notification connection carries availability/app events and
namespaced plugin messages. It is not a durable arbitrary-event log. Reconnect invokes
resync callbacks; observers fetch current snapshots and release subscriptions on cleanup.

## Testing

Maintain tests at each actual boundary:

- Manifest/path guards, disabled discovery, enable/disable cleanup and revocation.
- Direct core loading, disabled defaults/persisted choices, reserved-ID collisions,
  isolated writable data paths/recovery and complete source-free core payloads.
- Native loadout collision atomicity, canonical pose authority, exact occurrences,
  schema compatibility, mixed tool batches and stale submission rejection.
- Inline grading/processing ownership, Stop/revocation, write-before-continuation,
  compaction joins and no recomputation on replay.
- Editor lease generations, async cleanup/StrictMode, draft retention, keyboard/IME,
  dictation destination, missing-renderer fallback and image placement.
- Submission interception/acknowledgment races and snapshot freshness/immutability,
  including real input owners and inline/overflow top-bar actions.
- Durable agent/task state, accepted-result preservation and fallback delivery recovery.
- Portable SDK compilation and curated authoring docs/examples/type payload.
- Complete generated API-reference coverage and canonical official-source export fidelity.

Run root tests/typecheck/lint and relevant plugin tests. Production checks additionally
needs a clean-checkout build, curated standalone/privacy audit and isolated packaged
runtime/browser checks; passing component fixtures is not packaged-app proof. Use
throwaway learner/auth directories and loopback providers rather than live accounts or
replacing the installed app. Relevant tools include `build-plugin-types.mjs`,
`build-server.mjs`, `smoke-plugin-runtime.mjs`, `smoke-plugin-browser.mjs` and
`smoke-server.mjs` under `scripts/`.

### Maintaining the authoring reference

The [API reference](plugin-api/README.md) is generated Markdown, not a second hand-written
schema. Edit canonical public-contract JSDoc and behavioral guides, then regenerate from
the matching declarations in a source checkout with its existing dependencies:

```sh
node scripts/build-plugin-types.mjs dist/plugin-sdk
node scripts/build-plugin-api-reference.mjs dist/plugin-sdk docs/plugin-api
```

`tests/plugin-api-reference.test.ts` independently inventories SDK exports and checks
the committed reference against fresh generation, including overloads, nested methods
and referenced local supporting types. Context methods are callable host capabilities;
the type-only SDK does not expose the host's implementation helpers at runtime.

`npm run plugins:build-authoring` generates its reference directly from the staged SDK
and exports the canonical official projects without their local builds/dependencies/data.
Bundle tests check source-file identity, privacy/path admission, deterministic archives
and self-contained links. Keep the API reference, [example map](plugin-examples.md) and
project README instructions consistent when adding a capability or source example.

## Non-goals

No sandbox/per-plugin process, automatic community updates, hot replacement,
programmable core-data writes, generic forms/UI or raw keyboard-event framework, persistent arbitrary
editor drafts, or automatic replay/exactly-once external effects. Host infrastructure
must not choose plugin product prompts, algorithms, defaults or deletion policy.
