# Dialog, popup, and interaction contract

Core UI and plugin UI share interaction ownership, keyboard routing, focus and dismissal
rules. Plugins use public `ctx.ui` helpers; the implementation modules described below
are private host infrastructure, not plugin imports.

## Plugin presentation

Public plugin dialogs and page-body surfaces have no visible host title/header row.
Their required title supplies the accessible name. A compact corner X floats above
edge-aligned scrolling content; plugins own visible headings and bottom actions.
Surfaces fill their page-body bounds. `background?: "dimmed" | "opaque"` controls the
surface background; the default `"dimmed"` uses the native translucent/blurred paint.
Native Plan and expanded diagram/figure/image covers use the same host frame and corner
close control. Plan's headerless canvas fills the cover edge to edge. The corner close,
pan/zoom hint, and zoom controls float above it without reducing the fit area. Click the
corner X or press Escape to dismiss Plan. Activating a linked node closes the live Plan
and jumps to its teaching passage; otherwise, clicking or dragging the canvas does not
close it. Frozen Plan blocks do not link to passages.
Expanded diagram/figure/image covers use an edge-to-edge canvas with no visible heading;
the close, pan/zoom hint, and zoom controls float above it. The X and Escape dismiss
these covers; clicking or dragging the canvas does not. The corner
control clears the floating companion reveal and native window controls on chrome-less
pages. Chains retains its existing native TopBar and bounds, with the same compact close
button in its rightmost toolbar slot. The floating Side Question also uses the compact close.
The right panel's persistent header retains its own tab-specific X, pin and Hide controls.

## Interaction ownership

### Escape: one event, one owner

Only the topmost active interaction responds to a physical Escape event. This includes
a focused editor that owns Escape, a menu above a dialog, or a child dialog above its parent.

- Leaf handlers get their normal opportunity before a containing surface dismisses.
- A handled Escape cannot also dismiss a parent, cancel dictation or abort a turn.
- Ownership is captured at the start of the event. Closing one surface does not let
  the newly exposed surface handle that same key.
- A surface that refuses dismissal still consumes Escape.
- Explicit editor cancellation, including source/folder/session renaming, retains its
  own semantics. There is no generic search-clear-first rule: model/provider/font/language
  menus close, while sidebar search retains its query and leaves the field.

### Selection toolbar

The transient tutor-text toolbar shares one native/plugin action list. It is local
selection chrome, not a blocking modal or popup layer (Cite must keep its destination
field eligible). It dismisses when its exact page or source interaction becomes
ineligible; it cannot admit a click into a covered or retained background page. Local
Escape consumes the event from an eligible selected transcript or its toolbar, but
never supplants a foreground owner or another focused field/right-panel control.
The toolbar provides explicit Tab entry and arrow/Home/End navigation, not native Tab
traversal. Accepted actions dismiss only that selection, never a selection made later
while a plugin operation settles. Plugin result surfaces and panel entries use the
existing opaque page target and page/registration signal, not a toolbar DOM anchor.

### Provider and model setup

Provider setup uses the first three groups from Settings → Providers. A
connection update does not close setup or replace the provider screen. Once
the catalog contains models from a connected provider, **Next** opens the
model pickers (or **Done** closes setup if all slots are already saved). Both
setup dialogs use an explicit Tab/Shift+Tab cycle for their eligible controls;
an open menu keeps its own key handling. Changing setup screens focuses the
new title. Closing restores the eligible invoker, or the composer when
provider setup replaced its own invoking button.

### Dictation setup and runtime errors

A failed Dictate command with missing setup opens **Set up dictation** only
while the originating input is eligible and focus hasn't moved to a newer
owner. It uses the model setup frame and the Dictation controls from Settings.
The recorder releases capture before setup opens. Closing returns focus to the
originating input (or its mic) if still eligible; it never restarts capture.
Other errors stay in the originating layout, including in a docked or floating
Side Question, without acquiring a new layer or changing the Tab cycle.

### Recording sign over a dialog

While the mic is on and the recording's own Stop button is out of sight, an open
dialog holds a Stop button at the top centre, in the dialog's popup host, so it is
within the modal's focus and accessibility boundary. A view the dialog holds with
its own top bar, such as the chain picker, takes the button in that bar instead. Clicking it neither closes
the dialog nor moves focus. Escape still only closes the dialog, and recording
goes on. Tab cannot reach the button: the **Toggle dictation** shortcut is its
keyboard route, and only stops while the button shows.

### Passive tooltips

Tooltips do not own interaction layers or intercept Escape. They remain associated with
their owning modal so their paint, hover/focus behavior and accessibility relationships
remain valid above its frame.

### Tab: no native navigation

Native browser Tab and Shift+Tab navigation is disabled, including in dialogs and popups.
Explicit application bindings still apply within their eligible scope:

- Plain Tab invokes the configured forward field-cycle action or question-choice row/thinking action.
- Shift+Tab invokes the thinking-level cycle.
- Shortcut rebinding can record Tab as a binding candidate.
- A registered editor can claim plain Tab or Shift+Tab before any of these host
  actions. It must be the exact focused editable node in an eligible plugin mount.

Modal focus scopes do not add boundary looping. Covered fields and thinking controls
cannot receive these actions. Unclaimed keys still propagate with the native default
prevented; a claimed editor key is consumed in capture.
Tab and Shift+Tab do not move focus across Browse controls. While Sort is open,
arrows navigate the menu and Escape, Tab or Shift+Tab dismiss it and return focus to
its trigger without closing Browse, as with other shared settings dropdowns.

Tab and Shift+Tab do not traverse controls in the right panel or reach the main page's
field cycle. The exception is a plugin's side question: plain Tab cycles its input and
buttons, pinned or floating, and its dictation shortcut records into that question.
A focused host input can still claim its own Shift+Tab thinking shortcut.
Nested browsing contexts (such as iframes) have their own document key events.
Ctrl+Tab/Ctrl+Shift+Tab cycle the panel entries only while focus is in that panel and the
chords reach the renderer. Browser chrome may reserve them for browser-tab navigation;
clicking or Left/Right/Home/End on focused panel tabs remains available. Native browser
traversal remains disabled in the host document.

### Settings fields: Escape retains and commits

Escape in a focused settings text/number field claims the event, leaves the field through
its normal blur/save path, and saves a valid value using the domain's validation and
normalization. It does not close Settings or discard the typed value.

Invalid values are not persisted; unsuccessful drafts and validation errors remain.
Accepted saves display acknowledged canonical values, including normalization/clamping.
A later Escape outside the field can close Settings. Explicit rename/cancel workflows
remain separate.

Credential/custom-provider editors retain explicit Save/Cancel actions. Escape folds
the expanded editor without saving credentials or closing Settings, after a focused leaf
or higher menu has its turn. Unsaved drafts survive folding and switching editors until
Settings closes.

A response without a valid canonical saved-settings record displays “Could not confirm
saved settings. Your input has been kept.” Other HTTP/network errors retain their own
messages. Late older responses cannot replace a newer acknowledged snapshot or its
appearance. A pending save finishing after Settings reopens updates the current instance;
older Settings/startup reads cannot undo an acknowledged save.

### Initial focus and return

Explicit initial-focus targets take precedence. Otherwise a modal focuses:

1. Its first eligible editable text/number field.
2. Its eligible content heading, if no field exists.
3. Its accessible boundary or painted frame, not the close action.

Disabled, read-only, hidden and inactive controls are ineligible. Headerless surfaces do
not focus non-rendering `display: contents` wrappers. This does not enable native Tab.

Closing a child returns focus to its eligible invoking element in the resumed parent.
Detached, disabled, hidden or superseded targets cannot steal focus; if the invoker is
unavailable, the active surface uses its initial-focus policy. Popups retain their
explicit focus-return rules.

### Nested modal parents

A child modal does not close, remount or hide its parent with `display: none`. Parents
remain painted and retain state and scroll position. Only the active modal and its owned
interactive children receive interaction/accessibility access. A child may naturally
cover its parent's paint.

### Scroll geometry

Scrollbars are quiet, transient UI chrome. They should not change content width or
make the right padding look wider than the left. When a scroller already has a
right inset, keep a layout-consuming native scrollbar within that inset by reducing
the padding by its actual occupied width; overlay scrollbars consume no width and
need no compensation. Preserve the intended content bounds when overflow appears
or disappears. Keep fixed headers/search and scrolling content aligned, and let
scrolling panes reach their intended surface boundaries.

### Busy operations and close guards

Source/folder/session/node deletion confirmations consume Escape without closing while
deletion is in progress, matching their disabled Cancel/backdrop dismissal paths.
A generic `busy` flag does not imply a dismissal lock: abort confirmations, setup and
provider connection/cancellation flows retain their domain-specific behavior.
Closing a surface does not implicitly cancel an accepted write or other domain operation.

### Settings singleton and return-to navigation

There is one Settings instance. Opening Settings places it above the current surface
without discarding that surface. Returning to Settings beneath child layers requests
closure top-down through normal callbacks:

- Stop if a layer refuses, handles the request without closing, or remains open during
  asynchronous cancellation.
- Invoke each close callback at most once per request. Do not force cancellation, spin
  until a layer disappears or queue deferred navigation.
- Retarget Settings only after return-to succeeds, preserving section/deep-link state.

Paint order is not lifetime ownership: unloading a plugin dialog below global Settings
does not destroy Settings.

## Surface families

| Family | Examples | Behavior |
| --- | --- | --- |
| Modal dialogs | Settings, setup, confirmations, provider connections, plugin dialogs, keyboard cheat sheet | Modal focus/accessibility/scroll isolation and domain-specific close guards. |
| Anchored menus/popups | Model/thinking/provider/font/language menus, context menus, plugin menus, graph/statistics panels | Owner-scoped interaction with each popup's geometry, search/arrows, outside-pointer, scroll-close and focus-return rules. |
| Anchored content | Plugin `openPopover`, mixed top-bar More, extraction coverage, citation comment | Shared anchored geometry and scoped dismissal without menu styling or a new Tab exception. Native clients retain their private focus and commit rules. |
| Content-area views | Chains browser, expanded diagrams/figures, expanded full plan | Main-content bounds with sidebar interaction, not viewport-modal isolation. |
| Nonmodal right panel | Docked Side Questions, plugin companion tabs | Full-height sibling split of main column and chrome; main-body views cover only main, not companion; global modal/picker precedence unchanged. It can be split into panels side by side, each showing one tab. Inactive tabs or hidden panel stay mounted but hidden/inert; focused panel commands do not fall through to main submit/field cycling. |
| Inline/noninteractive UI | Activity disclosures, notifications/update banners, drag previews | No modal interaction layer. |

### Plugin menu repeated-anchor toggle

Within one plugin UI owner, repeated `openMenu` calls for the exact same anchor element
toggle the existing menu closed, synchronously even before React mounts it. Closing calls
the existing menu's latest `onClose` once and returns an inert handle for the repeated call.
The incoming props/callback do not create another menu. Different owners and anchors
retain independent behavior.

Outside clicks (including another button), action dismissal, Escape-only anchor focus
return and error/async behavior retain their normal semantics. Caller/plugin/surface
expiry or explicit disposal clears the anchor registration without synthesizing `onClose`;
stale handles cannot affect a later menu.

A plugin content popover has a separate same-owner/same-element toggle registry. It
captures its actual origin and portal owner; it never rehomes to the body when the
owner retires. Aborts and detachment expire it without firing `onClose`. It does not
lock the parent's scrolling, trap focus or inherit menu arrow keys. Escape returns
to the original eligible invoker, unless focus or layer authority has moved elsewhere.

### Plugin knowledge picker

The controlled `mountKnowledgePicker` uses the real Chains interface and selection/source
organization operations. Presentation depends on the invocation owner:

- A plugin/native page or page-body surface opens a main-content-pane `view`, excluding
  the sidebar and leaving it interactive.
- A dialog, Settings or another modal ancestor opens a full-window modal, with its parent
  painted and the background/sidebar inactive.

The host captures owner and bounds; plugins do not supply an origin option. Navigation
away from the source page or expiry of the exact owner/widget closes pending/open pickers.
Covering a live origin retains mounted state. A global-modal origin follows its actual
modal/widget lifetime, not an unrelated background route.

Both presentations reserve native-window control clearance without adding a sidebar-reopen
control or changing the background sidebar preference. The selection action is **Done**.
Local view paint follows interaction order, including surfaces and owned popups; global
modal dialogs remain above this main-local stratum. Deck/library ownership stays with the
plugin, not the picker.

## Host implementation

Private implementation modules are `components/interaction-layers.tsx`,
`components/host-dialog.tsx`, `components/menu-shell.tsx`, `components/anchored-popover.tsx`,
`components/popover-dismiss.ts`, `components/page-surface-frame.tsx` and
`components/host-close-button.tsx`. They coordinate ownership and paint without owning domain
validation, authentication cancellation, source mutations or plugin business logic.
The page-cover frame does not add another interaction stack or impose modal focus, scroll,
popup-portal or dismissal policies: native and plugin adapters retain their own policies.

Modal composition uses non-looping Radix FocusScope containment, outside-content
accessibility isolation, nested scroll isolation and host-owned portals/backdrops.
Leaf-first dismissal replaces stock capture-phase Escape dismissal. Passive tooltips use
Popper/Presence without registering an interaction owner.

Escape ownership is observed before routing unconsumed events after leaf handlers. Native
Tab defaults are prevented without stopping propagation. Find, Enter submission,
model/thinking shortcuts and fallback Escape actions use eligible interaction owners.
Close outcomes distinguish closed, blocked, handled-without-closing and pending; pending
cancellation never authorizes deferred stack traversal.

Settings commits distinguish acceptance, validation rejection, blocked writes and
persistence failure. Revision tickets protect newer drafts; native number inputs retain
steppers and `badInput` handling so incomplete tokens are not mistaken for empty values.
Disposed or superseded opening requests cannot activate after late responses. Covering a
parent does not dispose its content. Portaled popup ownership keeps focus, accessibility,
scrolling and paint aligned without manual React DOM relocation or unrelated z-index jumps.

Interaction providers live in the client AppShell. Module initialization/server rendering
does not access browser globals or import private server/store code into the client graph.
