# Session extensions: submissions, images and page-body surfaces

Current API v1 contract for the matching source/build; use documentation/types matching
the target app. Use the downloaded skill's `bundle.json` to identify the app;
API v1 alone does not identify every available capability. Exact types live in
`src/core/plugin-submissions.ts`, `plugin-ui.ts` and `plugins.ts`. Custom practice
submissions additionally follow the [problem contract](plugin-problem-contract.md).

## 1. Boundary

Frontend interceptors prepare actual learner content; they do not provide native send/
steer methods, mutable agents, backend hook registration or generic model-context events.
Existing action placements launch UI. Only explicit native image data is an image: paths
retain their ordinary text/attachment behavior. Host-native opening and in-session
composers and question/practice fields accept clipboard images as native submission content before
interceptors run. This does not extend plugin editor or SDK capabilities. There is no
image store, native file-picker/drop image importer, editable drawing format or new
export-asset service.

The host owns routing, exact occurrences, derived builtin grading, acceptance and model
capability. Plugins own external input, intentional transformations, UI and persistence.
Surfaces cover page bodies, not arbitrary regions; no transcript-only coverage or navigation
suspension/restoration of live mounts is provided. Registered right-panel entries can
remember layout intent only, as described in §9.

## 2. Learner content

`PluginSubmissionContent` is `{text: string, images: readonly ImageContent[]}`. Images
are Pi native `{type:"image",data:<base64>,mimeType:<string>}` blocks. Text precedes images;
arbitrary interleaving is not promised.

`PluginSubmission` is a readonly discriminated union:

| `type` | Mutable learner channels |
| --- | --- |
| `text` | `content` (send vs steer is host delivery) |
| `thinking` | `content` on a captured native practice problem |
| `answer` | `answer: PluginBuiltinSubmissionAnswer`, `thinking`, `readingThinking` |
| `plugin-question-answer` | JSON `answer`, `answerImages`, `thinking`, `readingThinking` |
| `plugin-problem-submission` | JSON `submission`, `submissionImages`, `thinking` |

`PluginBuiltinSubmissionAnswer` contains optional `dontKnow`, stable option `values`
(not display indices), `other`, `text`, `confidence`, plus `images`. Thinking stays
separate. Correctness, commitments, timestamps, identities, question snapshots and native
result envelopes are never mutable learner input. Preserve finite JSON/raw strings without
coercion, trimming or truthiness filtering.

## 3. Targets and context

`PluginSubmissionTarget` is the host-produced readonly target, sharing the input's `type`:
`sessionId`, `sessionKind`, applicable `channels`, opaque `surfaceTarget` and variant data:

| Target | Additional data |
| --- | --- |
| `text` | `channels:["content"]` |
| `thinking` | `problem:{occurrence,statement}`, `channels:["content"]` |
| `answer` | Learner-facing `ClientQuestion` plus `occurrence`, optional `questionType`, actual displayed options/stable values; applicable answer/thinking/reading channels |
| `plugin-question-answer` | `question:{questionId,occurrence,pluginId,typeId,contractVersion,label,variant,showThinking}`; applicable answer/thinking/reading channels |
| `plugin-problem-submission` | `problem:{problemId,occurrence,pluginId,typeId,contractVersion,label,statement}`; `channels:["submission","thinking"]` |

`PluginSubmissionOccurrence` is exactly `{messageId,contentIndex,toolCallId,toolName}`.
`PluginSubmissionChannel` includes content, answer, submission, thinking and readingThinking.
Learner-facing builtin presentation has no grading keys. Plugin presentation is not a
promise of generic sanitization of arbitrary plugin payloads.

`PluginSubmissionContext` adds detached/deeply readonly/frozen `messages`, preparation
`signal`, and `onAccepted(callback)`. Messages are complete current browser-native history,
including potentially streamed/not-yet-durable content, not rendered text or a canonical
persistence guarantee. Full history is trusted-plugin visibility, not a secrecy boundary.
Signals/opaque targets are live host references, not JSON to persist/clone.

`onAccepted` observes this attempt's acknowledged API acceptance, independent of later
model success. It is live/best-effort, not durable replay or exactly-once delivery. Lost
acknowledgment never fires it or authorizes clearing external input. Callback errors report
a plugin error, not failure of an accepted submission. Snapshot eligible callbacks before
delivery, invoke without blocking native stream consumption on async observers, and continue
after individual observer failure. Late registrations/canceled-owner callbacks do not run.

## 4. Registration and ordering

```ts
interface PluginSubmissionInterceptor {
  id: string;
  priority?: number;
  /** Also run in free sessions. Default: false. Teaching and practice sessions always run it. */
  freeSessions?: boolean;
  hasPendingInput?(target: PluginSubmissionTarget): boolean;
  intercept(input: PluginSubmission, context: PluginSubmissionContext):
    PluginSubmission | null | void | Promise<PluginSubmission | null | void>;
}
// Frontend context:
registerSubmissionInterceptor(definition: PluginSubmissionInterceptor): () => void;
refreshSubmissions(): void;
```

IDs are lowercase-hyphen identifiers unique per activation. Priority is a finite integer,
default 0; higher first, then plugin ID/interceptor ID. Capture the ordered hook set once
per attempt; later hooks see earlier output. `undefined` passes through, same-type replacement
transforms, `null` cancels without sending. Throws/rejection/invalid output fail closed.
Validate/clone/freeze replacements before proceeding; late mutation cannot alter payloads.

`freeSessions` is optional, default `false`, and must be a boolean when present. A target
whose `sessionKind` shape is `"free"` captures only interceptors with `true`; the others get
neither callback there, and unregistering or disabling them does not cancel an attempt.
Teaching and practice shapes capture every interceptor. See
[Free sessions and existing plugins](plugin-authoring.md#free-sessions-and-existing-plugins)
for the types that now include `"free"` and the app version requirement.

`hasPendingInput` is synchronous and side-effect-free. Call `refreshSubmissions()` when
external state changes. True enables preparation, not final validity: builtin answers may
prepare before native selection/text exists, but custom questions/problems still require
a current ready editor value. Context-only attachments need not advertise native readiness.
Predicate exceptions report errors and contribute no readiness. Captured unregister/unload
cancels preparation, not silent omission; new registrations join the next attempt.

## 5. Preparation, acceptance and retries

One runner covers normal/contextual/opening messages, busy steers, builtin/custom answers
and native/custom practice submissions:

1. Capture the native view/occurrence and reserve one attempt **before any await**.
2. Finish original-target dictation/editor publication. Recheck identity; capture final
   learner input, form draft and readonly history. Never switch targets after an await.
3. Keep preparation distinct from delivery; preserve visible drafts and prevent duplicates.
4. Run ordered interceptors serially, validating each output.
5. Recheck instance/occurrence/readiness/plugin ownership. Rebuild builtin derived answers
   through native grading using captured rendered question data, not plugin-supplied fields.
6. Create optimism from prepared content; use existing POST/admission/steer delivery.
7. Notify acknowledged acceptance once, including internal steer fallback; release the
   preparation/delivery lease on acknowledgment/refusal, **not** model-stream completion.
   Fresh busy steers may prepare while earlier accepted work streams.

Preparation is silent: no progress row, label, spinner or preparation Cancel control is
rendered. Existing submission-disabled states and preparation errors remain. Internal
pre-POST cancellation (for example view disposal or interceptor unregistration) ignores late
hook results, retains drafts/final dictated text, and works even if a hook ignores its signal.
When no interceptors were captured, no history snapshot is allocated; payload validation,
target capture, reservation and eligibility checks still run. With interceptors, the complete
detached/frozen history snapshot is captured before the first hook, at the same preparation
boundary, and shared by the ordered hooks.
Failure uses `Could not prepare submission ({plugin name}): {message}. Your input has been kept.`
Once POST starts, preserve native accepted-delivery/turn-abort semantics; preparation
cancellation no longer applies. Clear only captured draft revisions at confirmed boundaries;
newer edits remain. Host never clears plugin-private material: its acceptance observer does.

- Model Retry/Continue, malformed-question retry, control-only Next and silent dismissal
  do not intercept content. Submit of a restored unaccepted form is a fresh attempt.
- Busy-refusal resend / steer-to-send fallback reuse prepared content and observers.
- Lost acknowledgment requires canonical reconciliation/exact-question guards, not guessed
  clearing or automatic invention of another submission. A later explicit submission is
  fresh; no global deduplication/exactly-once transaction is added.
- Between problems, empty text with pending plugin content is a submission, not control-only Next.

## 6. Validation and host authority

Capture native `QuestionData` privately with its actual shuffle/resolved grading. Combine
final dictation/reading fields before hooks; afterward validate types, finite confidence,
known unique values, cardinality/combinations, meaningful content and channel applicability.
Reject unknown/duplicate selections rather than dropping them. Preserve legitimate existing
confidence rounding/clamping. Build derived answers through existing `buildAnswer` against
that same captured question. This is frontend recomputation, not a builtin HTTP grading migration.

Builtin text answers need text or answer images; thinking/reading images do not satisfy it.
Select answers need valid final selection/Other/dontKnow (possibly supplied by a hook).
Plugin JSON follows canonical saved-schema/refinement/availability/occurrence checks.

Builtin answer/thinking applicability follows native fields; reading follows existing reveal/
phase policy. Plugin questions always have answer content, thinking only with `showThinking`,
reading only on teach checks. Public DTOs have empty inapplicable channels; nonempty injected
text/images reject. Transport/envelopes omit inapplicable channels, preserving absence versus
presence. Practice custom submissions have submission/thinking, not reading-thinking.

## 7. Images, transport and model admission

Use additive optional native image fields beside existing strings; old records replay without
migration. Text/steer/native-thinking inputs carry optional `images`; builtin/plugin answers
carry channelled images; custom practice carries submission/thinking images. Empty arrays omit
on write. Strings remain each channel's sole text authority. New builtin/thinking UI requests
include exact occurrence; fresh image-bearing requests require that binding, while old
non-image callers remain compatible. Recheck canonical target after server awaits.

Require nonempty base64 native image blocks, not File/Blob/URLs/path strings. Accept PNG,
JPEG, WebP, GIF only, sniffing bytes against MIME. Reuse actual model resize policy (existing
defaults: 2000×2000 bounding box and 4.5 MiB processed base64 payload per image). Persist
normalized accepted bytes for history and model; originals/editable drawings remain plugin-owned.
No new arbitrary image-count setting/store is added. Processor failure refuses submission,
not image-omitted success or synthetic learner hints.

Optimistic previews remain immediate. Defer canonical adoption while their image-bearing
POST is unresolved to avoid duplicate normalized/original previews. On delivery settlement,
discard deferred snapshots and reconcile afresh, including refusal/lost acknowledgment.
Retire only that attempt's provisional entries; preserve drafts/external input and never
infer acceptance from reconciliation.

| Channel | Saved/UI placement | Model placement |
| --- | --- | --- |
| Message/steer | Native user image blocks | Native user images |
| Native practice thinking | Marker details / thinking block | Labelled text + native images |
| Builtin/custom question answer | Host answer container | Native answer tool result |
| Question thinking / reading | Separate host thinking containers | Separately labelled sections in tool result |
| Custom practice submission / thinking | Marker details / submitted card and thinking | Labelled submission/thinking + native images |

Model bytes must be native image content, never metadata-only or base64 inside answer JSON.
Question result channel order is answer, thinking, reading-thinking. Shared submitted images
are centered thumbnails bounded in both dimensions by five lines of configured session prose,
without cropping/upscaling or dimming with thinking text. Clicking opens the same accepted
bytes in the existing session figure viewer with fit/pan/zoom and Escape/X close; without a
session viewer, the preview remains noninteractive. Thinking images remain inside their
thinking disclosure. Image-only channels stay visible, labelled `Submitted image`; text uses
normal PathText/Markdown. Host images remain outside plugin-owned renderer slots.

Resolve the **actual effective dispatch engine**, not a parallel provider resolver. New-turn/
save-only admission rechecks canonical target and effective model/resize policy after awaited
preflight; no await intervenes before acceptance write/claim. Agent construction uses that
checked engine. Busy steers capture live-agent identity/model, not future session settings,
and synchronously verify it at handoff. Settled-run fallback prepares against the next engine
without re-intercepting; changed/replaced targets refuse stale rather than silently retarget.

Text-only engines refuse fresh images. Custom endpoints retain current attempt-transport
policy; remote refusal is provider failure. Historical model-switch omission placeholders,
ChatGPT/subscription/Claude CLI transport and CLI text-before-images ordering remain native.
Parked steers retain existing memory-only tradeoffs: acknowledged acceptance can notify,
but is not guaranteed durable history or a replayable notification.

## 8. Public surface contract

```ts
interface PluginSurfaceProps {
  title: string; // Accessible name, not a visible host heading.
  background?: "dimmed" | "opaque";
  content: PluginUiContent;
  onClose?: () => void | Promise<void>;
}
interface PluginFloatingWindowProps {
  title: string; // Accessible name and visible host caption.
  content: PluginUiContent;
  onClose?: () => void | Promise<void>;
}
interface PluginDockableWidgetOptions extends PluginWidgetOptions {
  dockable?: boolean;
}
openSurface(props: PluginSurfaceProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginSurfaceProps>;
openSurface(target: PluginSurfaceTarget, props: PluginSurfaceProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginSurfaceProps>;
openFloatingWindow(props: PluginFloatingWindowProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginFloatingWindowProps>;
openFloatingWindow(target: PluginSurfaceTarget, props: PluginFloatingWindowProps, options: PluginDockableWidgetOptions): PluginWidgetHandle<PluginFloatingWindowProps>;
```

`PluginSurfaceTarget` is opaque host identity, not DOM, a persisted session ID or backend
serializable token. Native action/submission context exposes it. Targetless invocation
captures the active page boundary **once synchronously** (plugin views, chat, Home, New Draft),
not a later page after awaits. Explicit targets identify one mounted native teaching/practice
view. Missing/expired live boundaries throw `Surface target is no longer active`; returning
to the same session never revives a token. Already-aborted signals return inert handles before
boundary resolution. Recheck expiry at mount commit; late expiry disposes/reports.

Coverage is only the page body. Top bars/sidebar remain usable; Home/New Draft preserve
floating sidebar toggle/window chrome while body graph/composer stay mounted but inactive.
Surfaces stack, retaining covered DOM/state/paint. Only eligible foreground content receives
body interaction. Ordinary siblings do not own one another's lifetime: removing a lower
plugin surface must not remove another plugin's foreground surface. Caller signals may
intentionally bind lifetimes.

Leave/hide of the owning page, unload, caller abort or dispose tears down the scope; re-entry
creates a new boundary. No suspension/restoration or arbitrary DOM-parent injection. Content
fills available width/height; controlled replacement disposes each old mount exactly once,
including late async cleanup. Existing view layers own ordering/paint and covered-input
routing, not another modal/overlay registry or viewport scroll lock.

Dialogs/Settings always remain in front, even if a surface opens from their content. That
surface belongs to the page, not the modal opener; it cannot inherit modal focus/Escape
eligibility. If the dialog closes and the signal remains live, the surface can emerge.
Do not dispatch submit/Tab/dictation into covered inputs. Closing/unloading a plugin removes
only its surfaces; global Settings is not lifetime-owned merely by being painted above one.

Entry preserves eligible existing/remembered focus, then a synchronously mounted visible
focusable `data-plugin-initial-focus` marker, then editable fields/headings/frame. No async
retry or autofocus-on-update. Without content targets, focus the painted labelled frame,
not its floating X/nonrendering wrapper. Late mounts cannot steal focus from newer layers.
On close restore eligible uncovered opener, otherwise the surviving region's remembered/
entry target. Covered disposal/page expiry cannot steal focus or restore into departed DOM.
No focus trap across the exposed top bar/sidebar is added.

Covering surface titles are accessible only. A quiet X floats over content without a header row or
inset scrollbar padding. Plugins own visible headings/actions. `dimmed` (default) uses native
tint/blur; `opaque` is solid background without blur; invalid values reject on mount/update.
Dialogs share headerless/X presentation within their modal bounds. `onClose` is notification,
not an async veto. Abort/programmatic disposal follows normal handle cleanup. Shared
Escape/focus ownership follows the [interaction contract](dialog-overlay-contract.md).

A floating window uses the same page capture, lifetime, content, update and dismissal
contract, but does not cover the page. Its nonblank title also appears in the host
caption. The host chooses initial placement; the learner may drag and resize it.
Its focused controls own their keys. Main covers and global modals stay in front.
The exception is `openSideQuestion` from a control inside a cover or floating window: it
stays in front of that one without making it inactive, also after either is pinned and
unpinned. Later covers and global modals still win, but unpinning a cover or side question
brings it in front of covers opened in the meantime. An ordinary floating window opened from
it while a cover is open stays behind that cover. It closes when its control is removed
or moved off the page.

`dockable` defaults to false and applies only at open time. The host offers Pin only
when it can show the exact page's matching companion. Pin moves the live content
into an ordinary right-panel tab named after its title; Unpin restores the original
cover or floating window. These moves retain the DOM, mount signal, editor drafts and
local state; scroll and window geometry are constrained by the available space.
Transient anchored popups retire with the old presentation. Where the browser
supports `Element.moveBefore()`, the host uses its state-preserving DOM move.
On browsers without it (including Safari on macOS and iOS), the host moves the
same nodes using ordinary DOM insertion. Embedded frames can reload, media can
pause, and editors can lose focus or selection; the host restores focus or
selection where safe and possible. No move calls the main widget's `onClose` or cleanup. Hiding or changing tabs, including temporary narrow
suppression, does not unpin or dispose it. The tab's X really closes the widget and
calls `onClose` once. These ad hoc instances do not restore after reload or page departure.
There is no docking option on dialogs, menus or anchored popovers.

### Registered page windows

```ts
interface PluginRegisteredPageWindow {
  id: string;
  title: string;
  presentation?: "floating" | "surface";
  background?: "dimmed" | "opaque";
  dockable?: boolean;
  mount(container: HTMLElement, context: PluginSidePanelContext):
    void | PluginCleanup | Promise<void | PluginCleanup>;
}
interface PluginPageWindowRegistration {
  open(target?: PluginSurfaceTarget): { dispose(): void };
  close(target?: PluginSurfaceTarget): void;
  dispose(): void;
}
// Frontend context:
registerPageWindow(window: PluginRegisteredPageWindow): PluginPageWindowRegistration;
```

Register a factory, not content or an opening. IDs follow the right-panel registration
syntax; windows and ordinary panels have independent ID namespaces. Titles must be
nonblank. `presentation` defaults to `floating`; `dockable` defaults to false.
An optional `background` selects the `dimmed` (default) or `opaque` cover before Pin
and after Unpin, using the same presets as `openSurface`. Floating and docked paint are
unchanged. `open()` synchronously captures the active page and `open(target)` requires
the exact live page; a repeated call reuses the opening for that registration and page. Explicitly opening a
pinned instance, including a restored pin, selects its tab and requests that the right
panel show, subject to narrow-width suppression. With no saved placement for this window
on the page, an explicit `open()` uses the learner's last Pin/Unpin choice for the plugin
and window ID. It starts in its declared presentation if docking isn't available, without
changing the choice. Only a successful learner Pin or Unpin changes the choice; it is kept
in browser storage with the same lifetime as the Side Questions preference. Registered
windows use the same context shape as registered panels, with a fresh mount container and
signal on each entry. Scope requests/child UI to the signal and return cleanup. Moving the live
content between float, cover and pinned presentations uses the same rules as ad hoc Pin.

Only layout survives view departure and app restart. A floating instance returns at its
remembered position and size, constrained by the current viewport. A pinned instance
returns directly into its remembered tab; selected tab, MRU, Hide/Show intent and split
width are shared with ordinary panel entries. Unpin goes back to the original presentation;
a full-page cover lives only for that page visit unless pinned. Restoring is not a request
to take focus or keyboard ownership. Factories, implementations, content and drafts do not
persist. The X or the opening handle's `dispose()` closes and forgets this page's opening,
not the last Pin/Unpin choice. A closed window does not restore when you return to its page.
Registration `close(target?)` does the same without selecting or revealing the tab, even
if the window was restored passively. It uses the same exact target rules as `open` and
is a no-op if the live page has no opening for this registration. Registration `dispose()`
aborts that registration's mounts and forgets its openings on all pages without changing
the last Pin/Unpin choice. An expired page handle does not close a fresh mount on return,
and an expired registration does not close a replacement.

The host reads historical right-panel preferences and still writes the same v1 format for
panel-only layout. When new window placement is saved, the profile/origin uses v2 in the
same preference. Versions before 0.9.3 cannot restore v2, and 0.9.3 and earlier cannot restore
a layout saved with anything newer than they know; they leave the saved value untouched, and
returning to a newer version restores it. Later versions use what they know and keep the rest.

## 9. Public right-panel contract

For an ordinary companion, register a restorable panel during activation and explicitly
open it as needed. Registering the factory does not create an opening.

```ts
interface PluginRegisteredSidePanel {
  id: string;
  title: string;
  mount(container: HTMLElement, context: PluginSidePanelContext):
    void | PluginCleanup | Promise<void | PluginCleanup>;
}
interface PluginSidePanelRegistration {
  open(target?: PluginSurfaceTarget): { dispose(): void };
  dispose(): void;
}
// Frontend context:
registerSidePanel(panel: PluginRegisteredSidePanel): PluginSidePanelRegistration;
```

`PluginSidePanelContext` has a `surface` discriminant and a fresh opaque `surfaceTarget`
and per-mount `signal` in every case:

| `surface` | Additional fields |
| --- | --- |
| `home` | None |
| `draft` | `kind: "teaching" \| "practice"` |
| `session` | `sessionId`, `kind`, readonly detached `view` snapshot |
| `plugin-view` | `pluginId`, `viewId` of the currently viewed plugin feature |

The session snapshot matches the [session view contract](plugin-view-context.md) and is
captured at the particular mount, not persisted as part of the layout or continuously
updated after mount. Scope child UI/work to the supplied mount signal and return cleanup.

For one-off content that should disappear when the learner leaves the page, the ad hoc
UI methods retain their controlled, transient contract:

```ts
interface PluginSidePanelProps {
  title: string;
  content: PluginUiContent;
  onClose?: () => void | Promise<void>;
}
openSidePanel(props: PluginSidePanelProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginSidePanelProps>;
openSidePanel(target: PluginSurfaceTarget, props: PluginSidePanelProps, options: PluginWidgetOptions): PluginWidgetHandle<PluginSidePanelProps>;
```

The shared right-hand pane is a full-height sibling of the entire active main column,
including its chrome, not an absolute overlay, modal, second session dock, or reserved
area injected by a plugin. Main-only covering surfaces occupy the main column's body
and leave the companion independently interactive.
Home/graph, new session, native teaching/practice and plugin views all offer it. Native
docked Side Questions and pinned Plans occupy the same pane. A native thread or Plan is
owned by its chat, not a plugin or global panel.

For ad hoc entries, target capture/expiry, controlled shallow updates, content mount
signals and late cleanup match `openSurface`. Ad hoc open calls create independent
entries, select the newest and return an exact-entry handle. Registered entries instead
use a stable plugin-local ID per panel and one opening per exact live view, with no
controlled props/update interface. Titles must be nonblank; they name the entry and label its tab.
Every entry uses the shared native-height header, with full-size Hide on the left, tabs
with exact-entry close buttons and the native unpin action when a Side Question is active.
Tabs truncate without scrolling; More lists overflow entries and selecting one makes its
tab visible. The active tab is always visible. The host adds no automatic content padding.
The host hide control keeps every entry mounted, including its draft and content signals;
show restores the active entry, and the main chrome exposes show only while hidden entries
exist. Explicit Hide/Show use the sidebar's 200ms transition, not X, desktop suppression,
initial opens or resizing. Explicit new opens select and request visible presentation. Desktop frames too narrow
for the panel minimum and a 320 CSS-pixel main column temporarily suppress the pane,
using the same hide eligibility and focus rules without changing the explicit open/hidden
choice. It automatically returns when there is sufficient room if requested visible;
a reveal click while suppressed requests a wider desktop window (allowing for native
frame insets and rounding drift), and only actual room restores it. If the work area
cannot fit the minimum, entries remain mounted and the reveal remains available.
The reveal keeps its own native-gutter-safe slot when the main session's
chrome overflows; the remaining controls can scroll horizontally. Plain browser tabs
remain freely openable at narrow sizes. Switching tabs retains mounted content but hides
and inactivates other entries. Closing/disposal removes only the exact entry; closing an
inactive entry preserves selection, while closing the active entry selects the most recently
active survivor, in the same panel if it has one.

The learner can drag tabs to reorder them, and onto the left or right of a panel's content
to split the pane into panels side by side, each with its own tabs and shown entry. In the
middle, a tab joins that panel, or if it is alone in its own, the two panels switch places.
The places keep their widths then. A new entry opens in the panel used last. The new panel
gets half of the one split, and a panel that loses its last tab leaves its width to the one
beside it, so the main column keeps its width unless the panels need more room for their
minimums. While none of a panel's tabs are available, the one beside it is shown in its
place, with the space of both. Each panel keeps at least 240 CSS pixels beside a 320-pixel
main column; without room for all, the last ones show as tabs of the one before them until
there is room again. An entry never needs to handle this: its content stays mounted at the
same place in the document, so frames don't reload, and it is only resized or hidden. More
than one entry can therefore be visible at once.

For ad hoc entries, user close invokes the latest `onClose` once;
disposal, caller abort, plugin unload and owning-page departure do not synthesize it.
Ad hoc entries do not reopen automatically; stale tokens cannot retarget.

**Registered lifecycle and restoration.** Register during activation, using a stable
plugin-local ID of 1–128 ASCII letters/digits/dots/underscores/hyphens, starting with a
letter or digit. Invalid or duplicate registrations throw. Registration alone opens
nothing. `open()` captures the live page synchronously; `open(target)` binds to that
particular live view, not the next view after an await. An expired explicit target throws
for a current registration; calls on expired registrations themselves are inert.
Repeated explicit opens of an already-open registered entry select it rather than
creating another tab. The handle's `dispose()` closes and forgets only that opening;
old/expired handles cannot affect later openings. Closing with X has the same effect.
Registration `dispose()` unregisters the factory, aborts its live mounts and forgets its
saved openings across all views. Registered factories use mount cleanup, not `onClose`.

Leaving a page expires its live mounts and opaque targets, even if a retained UI tree or
DOM node is reused. On return, registered entries can reopen through a **fresh** matching
factory and context. The host stores bounded layout intent for each view independently:
Home, teaching draft, practice draft, session ID or plugin-owner/view-ID pair. It remembers
opening identities (plugin owner/panel ID, not title), stable tab order, active/recent
selection, explicit Hide/Show intent, the split into panels and preferred widths. It does not store callbacks,
DOM, tokens, panel contents, learner drafts or plugin state. Plugins reload their own
state through their ordinary APIs. This private host layout preference can survive
same-origin browser reloads or desktop app restarts on the same device profile when its
storage is available. It is not a plugin storage API. Existing ad hoc opens remain transient.

Restoration resolves only actual, successfully activated registrations, and does not
reserve ghost tabs for unavailable entries. Present available entries in remembered tab
order, independent of activation/mount completion order. Choose the most recently active
available entry when the preferred one is not yet available. Later entries reconcile into the remembered order without being treated as
new explicit opens; the user's explicit selection and hidden/visible choice remain
authoritative. Restoration does not request window expansion or global focus. Definitive
disable/uninstall or a missing registration after successful activation forgets that
identity across all views. In-flight reads/activation, transient activation or mount
failure, and ordinary view/activation teardown do not prove that the learner closed it.
A failed mount leaves no live entry and is not retried on incidental notifications of
that same page/source generation; a new view/generation or explicit open can retry.

A native pinned Side Question remembers only its owning session's thread and segment
identities. Restoration checks those exact references against session data (including a
valid exact blank thread), not a guessed current step; confirmed absence forgets the
intent, while failed reads do not. Close/Unpin forgets the dock opening, not saved side
conversation history. Floating Side Questions are not restored by this layout preference.

Width belongs to the learner, shared by tabs in a particular view. An actual resize
or split remembers that view's preferred width; an unused view falls back to the previous global
browser width if valid, otherwise 22rem. The host temporarily clamps to available frame
width; a narrower viewport/sidebar does not overwrite that preference. Native window
controls can temporarily raise the minimum width so panel chrome remains reachable
beside the real overlay gutter (14rem usable header plus the actual overlay, or the
ordinary 240 CSS-pixel minimum, whichever is larger, determines desktop suppression).
The bare header minimum takes precedence over proportional browser clamping when it
physically fits; impossibly small frames cannot expose every hit target. No plugin width
option, arbitrary tab-order manipulation or global live panel lifetime is provided.

Opening a panel does not globally take focus or own Escape; the page remains interactive.
Unclaimed Enter and digits from the panel reach the page's main action and visible question,
so content must call `preventDefault()` on keys it handles. Tab does not cycle main-page fields
from the panel, and Tab and Shift+Tab do not traverse its controls. A focused control can
claim Shift+Tab; nested documents own their own key events.
Ctrl+Tab/Ctrl+Shift+Tab switch entries only inside the panel when those chords reach the
renderer; browser chrome can reserve them, so clicking a tab or using Left/Right/Home/End
on focused tabs remains available. Eligible app/page-scoped plugin action shortcuts retain their existing
scope even with panel focus. Escape in the active panel closes its entry after eligible
leaf handlers and higher modal/popup layers. Native side-question actions retain their existing thread and dictation destinations.
Owned menus and knowledge-picker origins expire on tab or whole-panel hide. Global
Settings and whole-pane pickers retain foreground priority and do not dispose the panel.
Main-only surfaces do not take ownership of panel-origin commands. A panel
may not steal focus from a modal or revive a detached/hidden control. See the
[interaction contract](dialog-overlay-contract.md).

## 10. Testing

Cover ordering/immutable transforms, readiness, final speech publication, stale occurrence/
model/view/registration, cancellation retaining drafts, busy fallback once-only interception,
acknowledgment uncertainty, native image bytes/UI/model channels and unsupported engines.
Surface checks include exact bounds, retained covered state, one-Escape ownership, focus return,
page expiry, modal ordering, owner-scoped cleanup and late mounts. Right-panel restoration
checks include independent view layouts, hidden intent, tab ordering/selection, fresh mount
contexts, stale handles, unavailable or failing registrations, confirmed removal, width
clamping, exact native thread restoration and unchanged ad hoc lifetime. Use isolated
storage and controlled providers when exercising the plugin in the app.
