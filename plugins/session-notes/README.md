# Session Notes

Use **Open Notes** on a saved teaching or practice session to open its Notes tab in the right panel. The same action can be bound under Settings → Keyboard. Selecting tutor text and choosing **Add to Notes** appends the native selection to that session’s note, even when the panel is closed. It does not send anything to a model.

Notes are a single editable Markdown document. Click or move the caret into rendered syntax to edit it in place. The editor keeps the Markdown source for undo, paste and copying selections; it uses the host’s Markdown renderer for rich ranges outside the caret or selection. Use `$…$` for inline math and `$$` on separate lines for display math. Unfinished fences and document-dependent syntax (such as references to definitions elsewhere in the note) can stay in source rather than render as misleading standalone fragments. The host’s Markdown mount does not include transcript controls or contributed fence widgets.

Notes autosave after 500 ms without edits and flush on tab close or session departure. A note is one UTF-8 `<sessionId>.md` in the plugin’s data directory; opening a blank note does not create a file. If another window has changed it, this editor keeps your unsaved text instead of overwriting the saved file. Copy any unsaved text you want to keep before disabling the plugin or quitting the app.

## Develop against a matching host

From the repository, run `npm run plugins:setup`, then `npm --prefix plugins/session-notes run build`. The package bundles the editor and Markdown span parser; no npm install is needed to enable the built package. To try the standalone build, use a scratch learning-data directory and copy the built `dist/` under `plugins/session-notes/` in it; enable the package in Settings. This does not add Session Notes to the shipped core catalog. See [the plugin authoring guide](../../docs/plugin-authoring.md#package-and-installation) for the install layout.

Run `npm --prefix plugins/session-notes test` for the store and editor source ranges. After building Notes and running `npm run plugins:build-core`, use `npm --prefix plugins/session-notes run test:browser` for the native right-panel behavior with local Chrome (`CHROME_PATH` if needed). The browser check uses a fresh temporary profile and does not assess appearance.
