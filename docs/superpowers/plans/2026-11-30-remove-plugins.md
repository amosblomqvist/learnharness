# Remove the plugin system — plan

Status: draft, waiting for the owner's approval. Nothing is removed until approved.
Owner: "remove plugins" → "Everything, incl. the plugin system"; old plugin items in history → "delete all";
"tell me what you will remove first before you remove it".

## What goes away for users

All five plugins are off by default. A default user loses only Settings → Plugins. If someone had turned them on,
they lose: flashcards, graded coding questions, the drawing pad, and SVG rendering of `smiles`/`abc`/`tikz` code
fences (those fences still show as highlighted code). No lesson or practice prompt mentions plugins, so no prompt
changes.

## Old data ("delete all" — my reading, owner to confirm)

- Old plugin questions, plugin problem submissions and plugin worker results **disappear from lesson history**
  (no placeholder). The model wire keeps stripping the old `lhQuestions` fields; an unanswered old plugin question
  no longer blocks the composer.
- Old background jobs of kind `plugin` are skipped at startup and hidden from the activity list.
- Plugin data on disk is deleted once at startup: `<data>/plugins/`, `<data>/plugins-state.json`,
  `<data>/core-plugin-data/` (flashcard decks, drawing-pad and code-block settings). Old `plugin:*` keyboard
  bindings are ignored; old `?section=plugin:*` links open Settings → Models.

## Files deleted (~385)

| Area | Files |
|---|---|
| `plugins/` (coding-questions 28, drawing-pad 40, flashcards 32, rich-code-blocks 32, ui-showcase 24) | 156 |
| `src/` — `agent/plugin-{agents,problem-tools,question-tools,workers}.ts`; `core/plugin-*.ts` (10) + `core/plugins.ts`; `server/plugin-*.ts` (9) + `server/plugins.ts`; `store/plugin-{agent-records,data-paths,task-records}.ts` | 28 |
| `components/` — every `plugin-*.ts(x)` (28), `plugins.tsx`, `settings/plugin-settings-page.tsx`, `settings/plugins-section.tsx`, `artifacts/plugin-worker-card.tsx` (shared helpers moved out first, below) | 32 |
| `app/api/plugins/**` (5 routes), `app/plugins/[pluginId]/[viewId]/page.tsx` | 6 |
| `public/plugin-loader.js`, `core-plugins.json` | 2 |
| `scripts/` — `setup-plugins`, `build-core-plugins`, `build-plugin-{authoring,api-reference,types}`, `install-plugin-local`, `plugin-loader.cjs`, `smoke-core-plugins`, `smoke-plugin-{runtime,browser}` | 10 |
| `tests/` — 96 `*plugin*` files (incl. `helpers/plugin-authoring-fixture.ts`, `helpers/plugin-chrome.tsx`), `coding-practice-flow`, `rich-code-blocks-instructions`, `page-surface-integration` | ~99 |
| `docs/plugin-*.md` (8), `docs/plugin-api/` (22), `docs/archive/plugin-implementation-history.md`, `docs/archive/flashcards-{implementation-plan,vision}.md`, `docs/superpowers/plans/2026-11-29-plan-5-plugin-host-ui.md` | 34 |
| `examples/plugins/` (the whole `examples/` folder) | 14 |
| `skills/learnharness-plugins/` | 2 |

Kept: `skills/learnharness/` (reads learning data; not a plugin thing), eslint/PostCSS/Next "plugins",
Streamdown's markdown plugins, Mermaid.

## Files edited (~75)

- **Moved, not deleted** (core code uses them): focus/scope helpers → `components/interaction-scope.ts`;
  `composingQuestionKey` → `components/ime.ts`; `ToolPartRenderer`, `toolFallbackPart`, `nativeToolResultText`,
  `BUILTIN_MERMAID_LANGUAGE` → `components/tool-renderers.tsx`; `coreShortcutBindings`, `useKeymapRevision` →
  `components/shortcut-bindings.ts`; answer-preparation types → `components/question-dock.tsx`; button color type →
  `components/ui/button.tsx`. Image-on-answer channels (only the drawing pad made images) are removed.
- **Sending:** `components/chat.tsx` sends text, answers, thinking and steering directly; the submission runner,
  surfaces and plugin docks go. `session-core.ts`, `session.ts`, `session-view-readers.ts`, `practice-dock.tsx`,
  `question-dock.tsx`, `dictation.tsx`, `interaction-layers.tsx`, `enter-submits.ts`, `reading-thinking.tsx`,
  `keyboard-shortcuts.tsx` lose plugin hooks.
- **Server/agent:** `teacher-agent.ts` (built-in tools only; narration hooks unchanged), `chat-handler.ts`,
  `pi/ui-stream.ts`, `jobs.ts` (skip old plugin jobs), `observability.ts`, `dismissal-park.ts`,
  `submission-images.ts`, `server/index.ts`, `store/jobs.ts`, routes `chats/[id]`, `chats/[id]/dismiss`,
  `activity/abort`, `instrumentation.ts` (plus the one-time data cleanup).
- **Core model:** `native-messages.ts`, `view.ts`, `side-chat.ts`, `session-markdown.ts`, `input-events.ts`,
  `phases.ts`, `contracts/plan.ts`, `contracts/jobs.ts`, `tool-parts.ts`, `pending.ts`, `question-core.ts`,
  `ports.ts`, `events.ts`, `keyboard.ts`, `core/index.ts`.
- **Screens:** `app/layout.tsx`, `sidebar.tsx` (nav buttons keep their container), `graph-screen.tsx`, `home.tsx`,
  `new-session.tsx`, `settings-dialog.tsx` (Plugins section gone), `keyboard-section.tsx`, `activity-dock.tsx`,
  `background-work-line.tsx`, `work-label.ts`, `artifacts/{steer,dispatch}-card.tsx`, `md-blocks.tsx`,
  `palette-items.ts`, `app/globals.css`, `next.config.ts` (`LH_VERSION`, now unused).
- **Build/CI:** `package.json` (`dev`/`build` no longer build plugins; `plugins:*` scripts go),
  `scripts/build-server.mjs`, `scripts/smoke-server.mjs`, `.github/workflows/{ci,release}.yml`, `.gitignore`.
- **Docs:** `README.md`, `CONTRIBUTING.md`, `docs/{README,development,architecture,dialog-overlay-contract,themes}.md`.
- **Tests:** ~30 mixed tests lose their plugin cases.

## Tasks (in order; each ends green: `tsc`, `npm test`)

1. Move the shared helpers out of plugin-named files (no behavior change).
2. Rewire sending in chat to call `send` directly; remove the runner, surfaces and plugin docks.
3. Remove plugin seams in the agent, server and core model; old plugin items drop out of history; old plugin jobs
   are skipped; one-time data cleanup.
4. Remove plugin UI from screens and settings.
5. Delete the files above; unhook build, smoke and CI; edit docs.
6. Check: `npm run build`, `node scripts/build-server.mjs`, a lesson sends text/answers/thinking in the running app.

Tests (owner: minimal): one test that an old session with a plugin question loads with the item gone and the
composer free; one that an old `plugin` job is skipped at startup. Existing send tests cover sending.

Runs after voice Tasks 4–5 (shared files: settings dialog, sidebar, dictation).
