---
name: learnharness-plugins
description: Build, inspect, debug, or package trusted-local LearnHarness plugins using the public API. Covers views/actions/settings, host UI, session extensions, learning-data readers, model calls, plugin lifecycle, release ZIP preflight, and automatic Community catalog discovery.
---

# LearnHarness plugin authoring

## Read the matching contract

Start with the [authoring guide and documentation map](../../docs/plugin-authoring.md),
then use the [complete API reference](../../docs/plugin-api/README.md) for exact
signatures, members and linked data/event types. Read the feature contracts relevant
to the task:

| Area | Reference |
| --- | --- |
| Host boundaries and implementation map | [Architecture](../../docs/plugin-architecture.md) |
| Teaching questions/editors/grading | [Question contract](../../docs/plugin-question-contract.md) |
| Practice problems/editors/processing | [Problem contract](../../docs/plugin-problem-contract.md) |
| Submission interception, images, surfaces | [Session extensions](../../docs/plugin-session-extension-contract.md) |
| Read-only transcript/presentation/unsent drafts | [View context](../../docs/plugin-view-context.md) |
| Controlled hierarchy presentation | [Tree contract](../../docs/plugin-tree-contract.md) |
| Modal/menu/Escape/focus ownership | [Interaction contract](../../docs/dialog-overlay-contract.md) |

In a checkout, public types are under `src/core/`: `plugins.ts`, `plugin-ui.ts`,
`plugin-agents.ts`, `plugin-workers.ts`, `plugin-questions.ts`, `plugin-problems.ts`,
`plugin-submissions.ts`, `plugin-view-context.ts`, `plugin-tree.ts`.
These paths are repository-relative. Use **type-only** imports, never private runtime
modules. Emit portable declarations with `node scripts/build-plugin-types.mjs`.
Without a checkout, download the complete authoring skill from **Settings → Community
plugins → Download authoring skill**. Keep its root `SKILL.md`, `docs/`, `examples/`
and `types/` together, including the portable `tools/`; use the included SDK rather than running repository build scripts.
Read `bundle.json` for the producing app/API/SDK versions. API v1 can gain capabilities:
check actual host compatibility rather than copying a stale `minAppVersion`. Exported
Hello/recipe distributions conservatively require the producing app version; canonical
official source manifests remain unchanged. Older targets need capability verification.

## Choose a starting point

Begin with [Hello](../../examples/plugins/hello-plugin/README.md) for the smallest
view/settings plugin. The [example reading routes](../../docs/plugin-examples.md)
lead to the canonical UI Showcase, Drawing Pad, Coding Questions, Flashcards, Rich
Code Blocks and Session Notes source projects included in the skill. Use them as
real-world public-API references, not private host APIs. Core project IDs are reserved: do not install unchanged
Community copies. The example guide distinguishes standalone build prerequisites from
checkout-dependent tests. Managed Agent and Teaching Extension are focused recipes,
not the primary starting points. Model-using recipes may incur cost when explicitly run.

## Build and install

Prefer developing directly in `<plugins-directory>/<plugin-id>/`: clone/create the
project there, install its build dependencies, and run `npm run build`. Its output is
already the installed `dist/`; no copy step is needed. Find the directory in
**Settings → Community plugins**. The installed folder must match the manifest ID.

For an outside workspace, copy the skill's portable installer into the plugin project
and wire `npm run install:local -- "<plugins-directory>"` as described in the
[authoring guide](../../docs/plugin-authoring.md#develop-outside-the-plugins-directory).
The command builds before replacing only installed `dist/`, preserving sibling `data/`.
No destination autodiscovery, saved configuration, automatic enablement or restart.
The included no-build examples can be copied directly; they do not need npm setup.

## Release and get discovered

Follow the [full discovery and packaging guide](../../docs/plugin-authoring.md#get-your-plugin-discovered)
for exact name, path and archive limits. Before publishing:

1. Use one stable, non-Core plugin ID in a public, non-archived GitHub repository.
   Build `dist/` with `apiVersion: 1`, `id`, `name`, and plain `x.y.z` versions for
   `version` and the real minimum `minAppVersion`. Declare nonempty root entries:
   `main` (`.js`) and/or `backend` (`.cjs`); `styles` (`.css`) needs `main`.
2. ZIP the **built contents** with `manifest.json` at the archive root (or in the exact
   `<plugin-id>/dist/` wrapper). A manifest found only in bare `dist/` is not recognized.
   Bundle dependencies; ship no loose `node_modules/`, stray root files, secrets or
   learner data. Keep within **16 MiB ZIP, 48 MiB expanded total, 16 MiB expanded per
   file and 32 KiB manifest**. List/test the ZIP,
   inspect the archived manifest and entries, and manually install those extracted files
   into a disposable profile. The local installer checks a build, not a release ZIP;
   the skill includes no catalog validator.
3. Publish a public GitHub Release (not a draft or prerelease) tagged to match `version`
   (`v1.2.3` or `1.2.3`, not both). Upload **one** tested `.zip` asset, not the generated
   Source code archives. Add the **`learnharness-plugin` repository topic** and keep it for
   future releases. To update, keep the same repo and ID, bump the version and publish
   a new matching tag, release and ZIP rather than replacing old bytes.

When enabled, first-time topic discovery runs daily and selects at most one eligible
release per repo per run. A first Browse listing requires passing static checks and
maintainer approval after a limited screen of the exact ZIP. Listing is not endorsement;
neither listing nor timing is guaranteed.

A separate hourly check, when enabled, can list an eligible newer stable release
without another human screen. It requires the same reviewed numeric GitHub repository
and owner IDs, the same manifest ID, and the same static checks (README optional).
Older compatible releases remain listed; not every intermediate version is checked.
A missing or changed reviewed baseline tag/ZIP, a detected change to the tag or ZIP
of the same listed version, or a transfer blocks this path. Archiving or removing
an applicable discovery topic can pause a bound plugin; unarchiving does not enroll
an unbound listing. Catalog listing does not install an update:
**Update now** or opt-in **Automatic updates** can stage an eligible version. The app
verifies it and applies it at a permitted cold start, keeping plugin data.

Publishing is separate from preparing and testing. Get the author’s explicit approval
before taking release actions, including pushing a release tag.

**Icon:** Add a Lucide name such as `"icon": "book-open"` to `manifest.json` on
LearnHarness 0.9.0 or later. Missing, invalid or unavailable names fall back to Puzzle.
Optional action icons are trusted SVG in the action registration, not a manifest name.
Test the [installed icon](../../docs/plugin-authoring.md#choose-a-plugin-icon). Browse
reads an optional icon from the listed release; discovery does not copy the manifest
icon into that metadata.

## Guardrails

- Ask the human for product behavior, prompts, defaults, algorithms, source policy,
  interface and deletion decisions. The platform supplies mechanisms, not product authority.
- Plugins are trusted local code, not a sandbox. Keep persistent state in backend
  `ctx.dataDirectory`. Don't read or write raw core session files, other plugins' data
  or host credentials. Use public `ctx.learning` and view context for reads, and
  documented host mechanisms for learner-authorized actions. Keep secrets and learner
  data out of releases and shared fixtures. Never inject unsanitized model HTML.
- Community runtime layout is `<learning data>/plugins/<id>/dist/manifest.json` plus bundles/assets.
  Optional source/build configuration lives beside `dist/`; persistent `data/` is a sibling.
  Build directly into `dist/`, not `dist/<id>/`. Bundle JavaScript; no host-side npm install.
- Distribute built contents into the installed `<id>/dist/`, preserving sibling data.
  Cleanup targets only generated `dist/`, never workspace/data, and must refuse symlinked
  `dist/` or misplaced `dist/data/` before deletion. Own and test migrations for your
  format; refuse to rewrite newer or unknown formats.
- Core code loads directly from app `core-plugins/<id>/`; writable core records are in
  `<learning data>/core-plugin-data/<id>/`. Always use `ctx.directory`/`ctx.dataDirectory`,
  never infer sibling paths. Core updates with the app; both origins start disabled and
  retain explicit choices. Core IDs are reserved; community copies are skipped with a
  diagnostic, not replacements. Use Settings → Community plugins for installations and
  Settings → Core plugins for shipped features. `plugins:build-core` stages the selected
  Core packages; it never installs into learner data.
- Refresh discovers packages/first builds; admitted code changes need server restart.
  No hot reload, separate development registration or root-manifest fallback exists.
- Backend activation is per server; frontend activation per window; view/editor mounts
  have shorter lifetimes. Scope widgets to mount signals, clean up React roots/events/
  subscriptions, fence late awaits/publications and avoid top-level side effects.
- Host view shells own top bar/title/gear. Register actions before explicit placements;
  registration creates no automatic chrome. Top bars require explicit sessions/own-view
  targets. Optional action `shortcut` metadata explicitly scopes app-wide/session/own-view
  invocation and an optional default chord; the existing Keyboard page handles rebinding.
  Accept `placement: "keyboard"` when opting in. Use `refreshActions()` for plugin-owned
  dynamic predicates; shortcut scope/default are captured at registration.
- Use controlled `ctx.ui` helpers, not private imports, DOM scraping or DOM-dependent
  styling. Feed accepted values back through shallow updates; replace whole nested props.
  Model/thinking controls do not write core settings. Keep host keyboard/IME/focus,
  dictation ownership and one-Escape rules. Declarative action shortcuts do not expose
  raw events, bypass foreground dialogs/editors, or register OS-wide hotkeys.
- Session top-bar `context.view` is a fresh detached/frozen whole-session snapshot,
  including current messages/transcript, presentation and unsent published drafts.
  Use it instead of a second history parser/shuffle or private DOM inspection. Reads
  never flush dictation, reveal, save, process or submit. Respect reveal/availability
  flags for learner-facing output; inspectable history is not sanitized visible prose.
- Teaching questions use saved schemas/exact occurrence and validate → optional grade →
  save → continue. Grading returns finite JSON observations; the plugin owns display.
  Practice problems use validate → optional process → save → continue; only the model's
  existing `conclude` assesses/closes them. Never invent native envelopes or bypass
  unavailable implementations. Custom editor values must publish ready before submission.
- Interceptors are ordered and fail closed while retaining drafts. Keep `hasPendingInput`
  side-effect-free; call `refreshSubmissions()` on external state changes. Consume only
  captured material through acknowledged `onAccepted`, never model retry, dismissal or
  guessed acceptance after a lost response. Attach explicit native images, not paths/URLs
  or base64 inside answer JSON. Host thinking/images remain separate renderer channels.
- Surfaces capture one page boundary or exact opaque target; never persist/reconstruct
  targets or retarget after awaits. They cover body only, expire on navigation and stay
  below Settings/dialogs. Use public content mounts and respect generation cleanup.
- `ctx.documents.toMarkdown` accepts a browser File (PDF/strict UTF-8), not paths or
  JSON-bridge uploads. It is bounded/cooperatively canceled, not OCR/storage/inference.
- Make network transfers and model costs clear to the learner. Inference needs an
  explicit available model and truthful user/background purpose. No silent provider/key
  fallback. Managed conversations and result workers have distinct lifecycle/request-ID
  semantics; observation/navigation does not cancel execution.
  Disable/restart interrupts unfinished work; recovery never replays arbitrary tools.
- Notifications are live hints, not durable logs: use `onResync` plus current snapshots,
  and release observers rather than polling hidden views.

## Test without disturbing the installation

Check plugin types/tests/build, runtime layout, disabled discovery, activation/cleanup,
restart/data preservation, stale/async generations and native lifecycle paths actually
used. Test through public APIs and real host controls, not private component imports in
the plugin. Use disposable data and loopback providers where possible. Portable SDK,
component/browser fixtures, packaged runtime checks and real-provider/OS tests establish
different things; report those boundaries. App builds/installs, release changes, commits,
plugin selection and distribution changes require their own human authorization.
