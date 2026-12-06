# Companion verification

Verified locally on Apple Silicon with Node 26, Xcode 27.2, Expo SDK 58,
an iPhone 17 / iOS 27.0 simulator, and the real Electron standalone-child runtime.

## Automated checks

- Root test suite: 5,757 passed, two existing skips, zero failures on the final
  full run, including practice-transcript and payload-curation regressions.
- Gateway lifecycle/security: ten integration tests, including replay, wrong pin,
  ticket expiry/reuse, native/browser origins, credential persistence, revocation,
  stopping sharing and isolated desktop startup.
- Real production Expo transport against the real gateway: pairing, Unicode,
  GET/POST, consumed-ticket rejection and saved-token reconnect. Also passed in
  a fixture with root dependencies only, without a mobile dependency installation.
- Mobile session projection/routes: sixteen tests, including hidden solutions,
  server-side grading, stale occurrences, practice reasoning chronology and
  successful native model turns returning JSON acknowledgements.
- Desktop payload: fourteen tests; actual packaged gateway dependencies also
  loaded and completed an encrypted round trip from `app.asar`.
- Mobile helper tests: nine passed. Mobile typecheck, lint, production JS export
  and Expo Doctor (20/20) passed.
- Root typecheck/lint, optimized standalone build and unsigned local desktop
  packaging passed. Native iOS Release build succeeded.

## Live desktop and simulator

Performed with the actual ChatGPT subscription through Electron main, with a
single desktop process owning the existing profile:

1. Desktop Settings → Mobile enabled sharing and generated a QR. Disabling
   sharing removed the code. A separate isolated profile was used first.
2. Simulator opened the generated LAN pairing link, reviewed the computer and
   established an encrypted connection; the existing session list appeared.
3. A teaching session created on the simulator produced a real photosynthesis
   quiz. Selecting and submitting the correct choice yielded a graded result and
   model acknowledgement, visible in the desktop version of the same session.
4. A practice session produced a problem. Submitting reasoning returned the model
   solution; the explicit Next action was accepted. Learner reasoning persisted
   in the correct transcript position after the projection fix.
5. The self-contained Release app relaunched with saved pairing, without Metro.
   Teaching/Practice/All filters and search returned the expected sessions.
6. Disabling desktop sharing displayed the offline state and disabled sending
   while preserving an entered draft. Re-enabling sharing restored the connection
   automatically with that draft intact.
7. A new Release-build teaching session received a prompt-derived title and a
   real native quiz, confirming the corrected new-session and question layouts.
8. With all desktop windows closed, the Release app submitted that quiz answer
   and received a live model reply. The desktop was then reopened and restarted
   without remote debugging; mobile reconnected again.

Native simulator controls were used for acceptance. The optional Maestro flow
was **not** counted as passing: local Maestro 2.4.0 reused a driver belonging to
another simulator despite `--device`. See `mobile/e2e/README.md`.

## Physical-device acceptance still required

Camera QR recognition, microphone speech recognition, and Tailscale connectivity
from a phone outside the local Wi-Fi require a physical iPhone. Their native
permissions and configuration are present in the Release app, but simulator
results do not establish real hardware/network behavior.

The initial scope is iOS only. Replies refresh on completed turns; desktop plugin
editors, interactive artifacts, uploads and typeset math are not native mobile
features in this iteration. The proposal remains a draft while physical-device acceptance and maintainer
review are pending.

## Scripted example mode follow-up (2026-12-04)

Five in-memory sessions were added for native UI exploration. They are labeled
scripted and make no model calls. Sixteen mobile tests passed, including seven
new feedback/reset/source-isolation checks; mobile typecheck and lint passed.
Eighteen targeted desktop contract tests, root typecheck/lint, the optimized
standalone build and payload curation passed. The updated iOS Release build
passed with zero errors.

Native simulator acceptance verified selectable quiz feedback, practice
reasoning and the prepared solution with the original statement retained, reset
restoring the problem, and exit reconnecting the saved computer with the original
four live sessions. The simulator was then returned to fresh example sessions.

Separate local, hand-authored desktop sample artifacts (spring, probability,
vector addition) were verified in sandboxed Chromium and the actual desktop
renderer. These are preview materials, not generated AI conversations or shipped
lesson presets. Native mobile still shows desktop-only artifact fallback cards.

## Upstream proposal refresh (2026-12-06)

Merged upstream `58553c6a` before opening the proposal. The refreshed full root
suite passed 5,864 tests with two existing skips and zero failures; root lint
and typecheck passed (the stale incremental compiler cache was regenerated). The existing bridge-key tests were reconciled to retain both mobile
and upstream plugin-folder support.

The signed iOS Release was also installed and launched on a physical iPhone 16
Pro Max. Installation/launch alone does not establish camera, dictation or
off-network Tailscale behavior; those acceptance checks remain outstanding.
