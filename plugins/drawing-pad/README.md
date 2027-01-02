# Drawing Pad

A trusted-local Core LearnHarness plugin for drawing, optionally over a read-only question reference.
Requires the public [session-view context](../../docs/plugin-view-context.md),
[scoped action shortcuts](../../docs/plugin-authoring.md#action-shortcuts), surfaces
and learner-submission interception APIs. A version number alone does not establish
capabilities; use host documentation/types matching the target app.

## Core plugin and source reference

Enable Drawing Pad in **Settings → Core plugins**. The app supplies and updates its
code; writable preferences live under `<learning data>/core-plugin-data/drawing-pad/`.
This source project is reference material, not an installable Community copy.
`drawing-pad` is a reserved Core ID even when disabled or missing. A Community fork
needs its own manifest/folder ID and a review of conflicting contribution, tool and
fence names. Do not install this build into a Community `plugins/drawing-pad/` folder.

## Behavior

- The **Draw** icon in teaching/practice top bars toggles the pad. The tooltip,
  accessible name, and label in **More plugin actions** say **Draw (unsent)** when
  visible ink is eligible for the next learner content submission in that session.
  X/Escape closes without sending or discarding.
- On hosts with registered page windows, **Pin to side** moves the open pad into
  the right panel. Unpin returns it to the main pane. Hiding the panel keeps the
  pad open. If you leave a session with its pad pinned, it comes back pinned when
  you return. A closed pad stays closed until you choose Draw. On hosts that
  remember the last Pin/Unpin choice, reopening the pad uses that choice even
  in another session if there isn't a saved layout for that session. Closing the
  pad does not discard unsent work.
- The pad is blank unless the question is on (off by default). Switch it with
  **Show question** in Settings → Drawing Pad; the pad has no control for it, and an
  open pad follows the setting at once.
  Off, the question is neither shown nor included in the image you send, and a blank
  sheet exports only your ink. Switching never moves or erases ink. Turning it on
  shows the question captured when the sheet was opened, if it is still unanswered.
  The pad never waits for the question: it opens at once and the question appears when
  rendered. If rendering fails, drawing and sending still work without it; turn the
  setting off and on to retry.
  The bullets about the reference below apply while it is on.
- With **Show question** on, a revealed, available built-in question shows question/context/options in the host's
  actual order. A native practice problem shows its statement. Public `mountMarkdown`
  preserves the host's Markdown/math rendering. Unrevealed questions, custom question
  or problem tools, unavailable input, and ordinary input start blank. No answer keys,
  learner drafts/selections/confidence, custom payloads, or transcript are captured.
- The window is a viewport onto unrestricted drawing coordinates, not a fitted sheet.
  The reference wraps to the pad it is captured in, with a 12px margin each side, up to
  the native composer's normal question-content width: `calc(42rem - 2px)` (670 CSS
  pixels at a 16px root), derived from the current 46rem dock column minus outer
  padding, shell borders, and question padding. Formulas, code, tables and pictures
  that cannot wrap are shrunk to fit. Height includes the complete content.
  While a sheet has no ink, a pad whose width changes wraps the question again; once
  there is ink, the width is kept, so ink never moves relative to the question.
  The reference's bottom center defines the world origin; the camera places it 56px
  above the bottom edge, clear of the zoom buttons. Resizing retains that
  bottom-center anchor and the saved pan and zoom.
  Pen and Eraser work over the whole surface, including beyond the reference.
  Blank sheets retain their centered origin.
- **Hand** drags the view, moving reference and ink together. Camera position and
  zoom are retained with each held session sheet across closing/navigation/remounts,
  and reset with a new sheet or problem.
  Off-screen ink remains eligible for export; camera movement is not a content edit
  or an Undo entry. Holding the **right mouse button** and dragging temporarily
  pans with any selected tool; release or cancellation ends that gesture without
  switching tools, drawing/erasing, or adding an Undo entry. Pointer capture keeps
  panning/release working outside the canvas. Stylus-eraser behavior is unchanged.
  No Redo.
- **Scrolling** over the sheet, or a trackpad pinch, zooms continuously around the
  cursor, from 50% to 200%. A mouse-wheel click is about 10%. Zoom catches gently
  on 100%: it stops there on the way past, and a little more pinch or trackpad
  scrolling is needed to leave.
- **− 100% +** at the bottom right steps through 50, 67, 75, 80, 90, 100, 110, 125,
  150, 175 and 200% around the middle of the view. The percentage resets to 100%.
- **-** and **=** step out and in and keep stepping while held, at the keyboard's
  repeat rate, and **0** returns to 100%, while you are working in the pad. A rebound
  key repeats too. Cmd/Ctrl+0, + and - remain the app's own zoom.
- Zooming is ignored during a stroke or pan. Strokes keep their width in drawing
  coordinates, so they look thicker zoomed in, and export ignores zoom. The 200% cap
  keeps ink written while zoomed in large enough to stay readable in the exported image.
- Pen, whole-stroke Eraser, Undo, and Clear reuse the
  handwriting contribution's pressure-sensitive pen/mouse mechanics. Touch is ignored.
  Pen, Eraser, Hand, Undo, and the zoom buttons are icon-only controls with
  accessible names and tooltips; Clear and the percentage remain text. Controls form a compact top-left floating cluster, not a reserved
  toolbar row: the canvas fills the surface, and transparent gaps/padding pass pointer
  input through. Actual controls remain clickable above the ink. A held stylus eraser
  button temporarily selects Eraser while using Pen/Eraser; Hand gestures pan rather
  than drawing.
- Clear hides all ink but keeps the displayed background, and Undo brings the ink back
  while the pad stays open. Clear is unavailable right after a Clear. Closing/reopening
  an untouched or explicitly cleared sheet captures a fresh reference and drops its
  history. An erased sheet with undo history retains its original background until
  cleared/reset.
- Existing work retains its original reference content, wrapping and geometry when reopened/resized.
  Live app theme/palette changes re-rasterize that same saved learner-visible reference,
  never substitute later question/input content, and recolor ink for the active app mode.
  Original strokes, dimensions, and Hand-pan position are preserved. The selected app
  theme (`html.light`/`html.dark`), not the OS color preference, controls the palette.
  Already submitted images remain unchanged.
  Export tightly crops the union of the complete reference (when shown) and all visible (not erased)
  ink, including off-screen work, with 24 CSS pixels of padding. A blank reference
  contributes no artificial canvas rectangle. No toolbar or camera/viewport extent is
  included. Apply Image scale, then reduce further if needed to stay within the fixed
  **2000 × 2000 pixel cap**, preserving aspect ratio to integer-pixel rounding. Display
  canvases cover only the viewport; export canvases never exceed the cap. Original
  strokes are retained at full precision. An untouched/fully erased sheet sends no image.
- Drawings attach to the next learner content submission: ordinary message, practice
  thinking, built-in answer, custom-question answer, or custom-problem submission.
  Existing text, JSON, selections, confidence, and images remain unchanged. Native
  readiness/validation and model image capability rules still apply.
- Teaching: acknowledged acceptance clears only the captured unchanged revision.
  Newer edits survive. Failed/refused/cancelled attempts and lost acknowledgment retain
  work. Later model failure does not restore an already consumed drawing.
- Teaching: once a submission that sent a drawing or answered a question is accepted,
  the question leaves the sheet. An open pad carries on blank where you are; it does
  not load the next question. Closing an empty sheet and reopening it captures the
  current one.
- A question picture is never attached to an answer to a different question, for
  example after the pad's question was answered without it. A teaching message that
  answers nothing never carries one, even if the pad still shows it because the
  question was dismissed elsewhere. In practice, such messages keep including the
  problem until a new problem is accepted.
- Practice: retain the board/undo history across submissions, conclusion, dismissal,
  and generation abort. Send an image only when the current visible drawing differs
  from the last acknowledged image. Undo back to that image does not resend it. Color
  changes count. Only an **accepted new problem pose** resets the board; if open, the
  old pad closes. Reopen Draw for the fresh host-selected reference. Failed/dangling
  poses, conclusions, dismissals, and model prose do not reset it.
- Automatic continuations, retries, silent dismissals and control-only Next do not run
  learner-content interception. Image-only pending ordinary input is content, not a
  control-only Next. Accepted image bytes are handled/stored by the host.
- Each session's sheet lives only in this app window's memory across navigation.
  Reload/restart/disable loses unsent work. No editable draft persistence.

## Drawing from a tablet

Off by default. Once turned on in **Settings → Drawing Pad → Set up**, the plugin backend
listens on the configured port (default 47831, all interfaces) and serves a small page that
a tablet's browser opens as a second pen for the open pad. User guide:
`docs/drawing-on-a-tablet.md` in the LearnHarness repository.

- **Pairing.** Set up shows a QR code for a one-time pairing link (`/pair/<code>`, random,
  single use, ten minutes). It redirects to `/t/<device token>/`, where the token is the only
  credential: it is in the address so a home-screen bookmark carries it (iOS keeps Safari and
  home-screen storage apart). Tokens are 256-bit random, stored SHA-256-hashed with device
  name and times in `<data>/tablet.json` (`0600`) and compared in constant time. Failed
  attempts are rate limited. Removing a device ends its stream and invalidates the token.
- **Exposure.** Only these routes exist: `/` (a one-line explanation), `/pair/<code>`, and
  under `/t/<token>/` the page, its script and manifest, `events` (server-sent events),
  `bg/<hash>` (the reference raster), `op` (POST) and `state`. No host API, session, key or
  setting is reachable. Plain HTTP: not encrypted. Request bodies are capped at 4 MB.
- **Single writer.** The desktop sheet stays the only writer. The frontend publishes its
  stroke history to the backend as splices (`from`, `tail`, `total`; the raster once per
  draft), and the backend mirrors it so a late tablet sees the current drawing. Tablet
  operations (`stroke`, `undo`, `clear`, live points) come back as plugin notifications that
  the frontend applies through the same `Sheets` methods the toolbar uses. A mismatch makes
  the backend ask for a full resend. A repeated operation ID is applied once, so the tablet
  can safely retry.
- **Which pad.** The tablet follows the pad opened or touched last, in any app window. Drawing IDs
  on the wire include the window, because every window receives a tablet's operations. A window
  that closes its pad, or starts without one, makes the backend ask the others for theirs. A
  window that no longer answers loses the tablet, which then shows its waiting message.
- **Question.** The tablet shows the question only while **Show question** is on, like the pad.
- **Tablet page.** It shows the desktop's confirmed history plus its own not-yet-acknowledged
  strokes, which expire after eight seconds. Live pen points are painted on the desktop as a
  preview until the stroke is committed. One touch draws and two move and zoom, on the
  tablet only. Once a tablet has used a pen the browser reports as one, only the pen draws and one
  finger moves; the page remembers that in local storage until the tablet is paired again. Its colors follow the app theme.
- **Storage.** `tablet.json` holds `{enabled, port, devices}`, separate from `settings.json`,
  whose shape is unchanged. A missing or unreadable file means off.
- **Code.** [`tablet-server.ts`](src/tablet-server.ts) (listener, pairing, relay),
  [`tablet-protocol.ts`](src/tablet-protocol.ts) (validation of everything that reaches
  the backend), [`tablet-link.ts`](src/tablet-link.ts) (desktop side),
  [`tablet-setup.ts`](src/tablet-setup.ts) and [`tablet-qr.ts`](src/tablet-qr.ts) (Settings),
  [`tablet-page.ts`](src/tablet-page.ts), [`tablet-model.ts`](src/tablet-model.ts) and
  [`tablet-html.ts`](src/tablet-html.ts) (the page). The build bundles the page and embeds it
  in `backend.cjs`; the QR code comes from the `qrcode-generator` package.

`npm test` covers the protocol, the server over real HTTP, the desktop link and the page
model. `npm run test:tablet` runs the page in Chrome (`CHROME_PATH`, default
`/usr/bin/google-chrome-stable`) against the real server with the desktop side simulated.
Neither establishes real pen hardware, firewall or `.local` name behavior.

## Keyboard shortcuts

Settings → Keyboard → Drawing Pad lists all nine actions, including when the pad
is closed. They use the host's shared action/shortcut registry, so Rebind, Clear,
and Reset work without reloading.

| Action | Default |
| --- | --- |
| Draw (toggle open/closed) | Cmd/Ctrl+Shift+D |
| Undo drawing | Cmd/Ctrl+Z |
| Toggle pen/eraser | Cmd/Ctrl+Shift+E |
| Pen | Unbound |
| Eraser | Unbound |
| Hand (select, not toggle) | Cmd/Ctrl+Shift+H |
| Zoom drawing out | - |
| Zoom drawing in | = |
| Reset drawing zoom | 0 |

Draw, Undo, Toggle pen/eraser, and Hand are scoped to teaching/practice pages.
Pen, Eraser, and the zoom keys are scoped to the pad. All but Draw require a ready,
open pad with drawing focus and no active gesture, and never fire while typing.
They do not steal Undo from inputs, textareas, contenteditable areas, or other
focused editors. Switching from Hand selects Pen; switching tools never edits ink.
Pen, Eraser, and Hand select their tool without toggling it off. Cmd/Ctrl+Shift+E
returns from Hand to Pen. Native Cmd+H (Hide)
and Cmd+E are not overridden.
The host blocks shortcuts behind dialogs, menus, or foreign-plugin surfaces and
ignores IME input. A held key runs its action once, except zoom out and zoom in, which
repeat; an app without repeating plugin shortcuts runs them once per press. There is
no separate hard-coded Undo listener.

## Settings

Settings → Drawing Pad:

- **Show question**: default **off**. See Behavior.

- **Dark mode ink color**: default **white** (`#ffffff`).
- **Light mode ink color**: default **black** (`#000000`).
  Both fields require exactly six hex digits prefixed with `#`; case-insensitive input
  is saved lowercase. Each preference is independent. Successful saves recolor held ink
  when that app theme mode is active, including retained practice sheets; switching
  app modes selects the corresponding saved ink color. Submitted images never change.
- **Image scale**: default **50%**; a numeric percentage greater than 0 and at most 100.
  Scales the uncapped export raster (including its captured device-pixel density)
  **before** applying the fixed 2000 × 2000 cap. At 50%, a 1000 × 600 raster becomes
  500 × 300; a 6000 × 4000 raster becomes about 2000 × 1333 after the cap. This never
  scales the drawing surface, changes original strokes, or triggers unchanged practice
  resends. Each submission attempt freezes its scale. Very small scales that produce
  no visible ink refuse export and retain the drawing rather than sending a blank PNG.

The backend stores only `{revision, darkInkColor, lightInkColor, imageScale}`, plus
`showQuestion` only while it is on, in its own `data/settings.json`. Drawing Pad
versions without that setting cannot load a file that contains it. `set-ink-color` accepts exactly one `{darkInkColor}` or
`{lightInkColor}` field per call; there is no legacy `inkColor` alias. Invalid/write-failed
values are not published as saved settings.

## Public-API boundary

Reference content comes solely from the public session view's `input` at mount
(or at the Draw action on older hosts). Full history, solutions, custom payloads
and unsent learner drafts are not used to build references.
The backend's read-only `get-session-poses` operation returns **only accepted pose
occurrence identifiers** from public native acknowledgment records: native `problem`
results and accepted plugin problems, including selected-processing ones. A rejected
attempt is not a pose. It answers for any saved session, including plugin session kinds,
and returns an empty list for a missing one. Existing
`turn-settled`/`record-changed` notifications and resync reads detect new poses, including
while the pad is closed. It does not reconstruct active-question state, interpret
conclusion/dismissal, or duplicate host option projection/shuffling. Submission context
also reconciles pose identity before image capture; missing lifecycle reads fail closed.

Capture observes only plugin-owned DOM, generic ARIA busy state, fonts, and images.
Font embedding reads browser-parsed stylesheet rules (including nested imports and
active grouping rules), resolves font resources against their owning stylesheet,
and supplies detached font CSS to the capture library. It does not fetch imported
stylesheets as text or insert rules into live page stylesheets. HTML/failed font
responses fail background preparation rather than silently dropping fonts; font
fetches honor surface cancellation. This prevents relative-import 404 pages from
injecting their error-page styles into the session. Before SVG image decoding,
the embedded font sources are warmed on a best-effort basis to reduce cold-font
layout differences. The raster keeps the dimensions used to serialize the SVG.
Theme recoloring uses a temporary plugin-owned root with the host's internal
`data-session-surface` CSS scope so inline math and code retain their session layout.
This is a local stylesheet dependency, not a new plugin API or a native DOM lookup.
Background failures are shown on the surface; export/host preparation failures preserve
work. Async work honors cancellation and cannot reopen a disposed surface. Host-managed
image processing/limits and text-only-model refusals remain authoritative.

No runtime host imports, native DOM scraping, global key hook, polling, inference,
core-record writes, app replacement, or installer are included. The only network
listener is the opt-in one for [drawing from a tablet](#drawing-from-a-tablet). Keyboard bindings
are declared on public plugin actions; the host owns dispatch and Escape.

## Development

In the extracted authoring kit, copy the shared **kit-root `types/` contents** into
`.sdk/` **before dependency setup**. From `plugins/drawing-pad/`:

```sh
mkdir -p .sdk
cp -R ../../types/. .sdk/
```

In a LearnHarness source checkout instead, `npm run sdk` generates `.sdk/` via
`../../scripts/build-plugin-types.mjs`. It is **checkout-only**, not a command available
in the extracted kit. Runtime code does not import the SDK.

Set up development dependencies separately, including the SDK's declared
peer dependencies/types. With dependencies already available, build without a host checkout:

```sh
npm run build
```

The build writes `dist/` directly, bundles runtime dependencies and includes license
notices. It refuses symlinked output or misplaced `dist/data/` and preserves sibling
`data/`. It does not build the host or install, enable or update the Core plugin.

## Tests and boundaries

After SDK/dependency setup, plugin-only checks are:

```sh
npm run typecheck            # strict SDK consumer, skipLibCheck=false
npm test
```

Unit tests cover settings, public reference projection, stroke/state/geometry logic,
accepted-pose tracking, submission transformation, font parsing, frontend lifetimes
and build-output guards. Host capabilities are mocked; these are not native host or
hardware tests.

The browser fixture is **checkout-only**: it imports private host modules and assets
not supplied in the authoring kit, and requires the checkout's dependencies plus
local Chrome (`CHROME_PATH` or the harness default). In that environment:

```sh
npm run test:browser
npm run build
npm run test:browser -- --built
# Optional fixture for manual inspection; Ctrl+C stops it:
npm run test:browser -- --built --serve
```

The fixture uses actual host Markdown/math/Mermaid and action/shortcut/Keyboard
components. Surface shells, preference fields, submission acceptance and event
transport remain adapters, not an installed app. It inspects canvas pixels and
composite PNGs, export limits, camera-independent geometry, practice image suppression,
remount/cancellation cleanup, fonts, shortcuts, zoom, held zoom keys and right-drag/pen gestures. `--built`
loads `dist/main.js`; source-mode tests do not regenerate the bundle.

Use disposable data and loopback fixtures, not real learning profiles or paid providers.
These checks do not establish real-tablet, installed-app, microphone, real-model or
cross-platform behavior. This project has no `test:native` script.

## Source reading route

- [`src/main.ts`](src/main.ts): contextual actions/shortcuts, surface ownership,
  settings and submission interception.
- [`src/reference.ts`](src/reference.ts) and [`src/poses.ts`](src/poses.ts):
  host-selected input projection and accepted-pose occurrence tracking.
- [`src/state.ts`](src/state.ts) and [`src/submission.ts`](src/submission.ts):
  session sheets, captured revisions, acknowledgment and image attachment.
- [`src/sheet.ts`](src/sheet.ts), [`src/strokes.ts`](src/strokes.ts) and
  [`src/geometry.ts`](src/geometry.ts): plugin-owned gestures and world/export geometry.
- [`src/capture.ts`](src/capture.ts) and [`src/fonts.ts`](src/fonts.ts):
  cancellation-aware reference capture and font resources.
- [`src/backend.ts`](src/backend.ts), [`src/settings.ts`](src/settings.ts),
  [`scripts/build.mjs`](scripts/build.mjs) and [`tests/`](tests/): preferences,
  validation, packaging and fixtures.

See the [example map](../../docs/plugin-examples.md),
[authoring guide](../../docs/plugin-authoring.md) and
[API reference](../../docs/plugin-api/README.md).

## License

AGPL-3.0-only. See [`LICENSE`](LICENSE) and [`THIRD-PARTY.md`](THIRD-PARTY.md)
for the bundled capture library's attribution.
