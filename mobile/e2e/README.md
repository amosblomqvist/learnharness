# Simulator smoke

Install the iOS Release build, pair it to your desktop using Settings, then run:

```sh
maestro --device <simulator-UDID> test mobile/e2e/smoke.yaml
```

The flow verifies saved pairing on relaunch, filters, search, new-session
navigation, draft persistence and connected settings. It creates no model turn
and clears only the draft it entered. Use an otherwise empty new-session draft.

This flow is a reproducible recipe, not a claimed passing automation result.
The implementation's simulator acceptance was performed with app-targeted native
controls. Maestro 2.4.0 can reuse another simulator's existing driver on port 7001
even when `--device` selects a different simulator. Check the returned hierarchy
belongs to LearnHarness before running; do not terminate another project's driver.

For a live acceptance pass, also create teaching and practice sessions, answer a
native quiz, submit practice reasoning and request Next. Confirm the same records
on desktop. Toggle desktop sharing off/on to check offline state and saved-token
reconnect. Camera scanning and speech recognition require a physical device.

Do not store pairing URLs or device tokens in flows or exported screenshots.
