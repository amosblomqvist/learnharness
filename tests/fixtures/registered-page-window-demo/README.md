# Registered page window demo

Manual, frontend-only fixture for the branch that adds `registerPageWindow`. It has no
backend, dependencies, external requests, or plugin data writes. Drafts are DOM-only;
the host, not the plugin, remembers supported window layouts.

## Preview setup (coordinator, after independent review)

Use a disposable home, data root, empty auth file, and browser/Electron profile. Do
not use a real profile or learning data. Copy the fixture into the scratch data root;
there is no build or install script:

```sh
mkdir -p "$LH_DATA_DIR/plugins"
cp -R tests/fixtures/registered-page-window-demo "$LH_DATA_DIR/plugins/"
```

Run the reviewed branch against that scratch environment. In **Settings → Community
plugins**, allow community plugins in this scratch copy and enable **Registered page
window demo**. Open the sidebar if needed; choose **Window demo A**. **Window demo B**
is a second independent page; neither page needs a session or model credentials.

## Try it

1. **Same live mount:** On A, click **Open registered float**, type a distinctive
   draft, and open it again. There should be only one float and the draft and mount
   number should be unchanged. Drag it to a recognizable position. Pin it to the
   right panel, select its tab, then **Unpin**. The draft and mount number should
   survive; it returns as a float. Do the same with **Open registered cover**: it
   covers the page body, then pins as a tab and unpins back to a cover. If a float
   overlaps the page buttons, drag it aside or pin it. Without `Element.moveBefore()`
   (e.g. Safari), the same nodes move and the textarea draft should survive, but
   focus/selection can be lost and embedded frames or media may reset.
2. **Compare:** On A, pin **Registered float** and open **Registered panel**. They
   are separate tabs despite sharing local ID `scratchpad`. The panel's **Open
   registered cover here** passes its live page target explicitly. Pin that cover
   too. Open both ad hoc widgets and pin them; their drafts survive live moves,
   but they won't restore after leaving A.
3. **Leave and return:** Go to B via the sidebar; nothing from A should appear
   there. Return to A. The registered float and cover should be pinned again, with
   blank drafts and new mounts; the registered panel should also return, and neither
   ad hoc tab should reappear. Unpin the float (leave it open) and keep the cover
   pinned. Reload A at the same origin in the same browser profile, or quit and
   relaunch Electron with the same scratch profile and open A again. Expect a fresh
   float near its saved geometry (clamped to fit) and a fresh pinned cover, both
   with blank drafts. Unpin the cover, leave A, and return: an unpinned cover does
   not reopen over the page.
4. **Forget one vs. all:** Leave an open registered float on A and on B. In A,
   click **Open registered float** again to obtain its current opening handle, then
   **Forget this page’s float** to dispose it. Leave and return: A stays closed; B
   still restores its float. Open A's float again, then click **Forget float on all
   pages**. This disposes the registration and re-registers the same factory. On
   both pages (and after reload), the float should stay closed until opened again;
   the same-ID registered panel should remain on A. The float's own **X**, the
   cover's corner **X**, and a pinned window tab's **X** also forget the corresponding
   opening rather than just hiding it.

**Downgrade caveat:** The new app reads historical v1 layouts and writes v2 when
needed for the new window intents. The older app cannot restore a v2 layout and
will not overwrite it; even its ordinary remembered panels won't restore from
that v2 layout until you return to a compatible build. Keep downgrade previews on
scratch profiles as well.
