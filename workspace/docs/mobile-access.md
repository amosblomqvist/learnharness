# Use LearnHarness on an iPhone

The phone browser uses the running desktop app's server, models, settings, graph, plugins, and saved sessions. Keep LearnHarness open on the PC. The interface follows the current theme and adapts to portrait, landscape, safe areas, and the on-screen keyboard.

## Connect through Tailscale

The phone opens LearnHarness through a direct link that uses the PC's Tailscale IPv4 address, so it works with **Use Tailscale DNS** off on the phone.

1. Connect the PC and iPhone to Tailscale using the same personal account.
2. In LearnHarness on the PC, open **Settings → General → Mobile Access** and enable it.
3. Run the setup command shown there on the PC:

   ```sh
   tailscale serve --bg --tcp=9081 --proxy-protocol=1 tcp://127.0.0.1:4398
   ```

4. Select **Check connection**, then **Copy direct link**. The link looks like `http://100.x.y.z:9081`. Paste the full `http://` link into Safari on the iPhone. You can also use Safari's **Add to Home Screen**.

While Mobile Access is on and the direct link is ready, the home page also shows the link at the top middle of the window. Select it to copy, or select the QR button beside it and scan the code with the phone's camera. Settings → Mobile Access shows the same QR code beside the link. The home link is hidden until the direct link is ready.

Traffic still travels inside Tailscale's encrypted connection, but the page itself is plain HTTP, so the browser may label it not secure, and browser features that need a secure context (such as the browser clipboard API) are unavailable on the phone. Tailscale passes each connection's tailnet address to LearnHarness using the PROXY protocol. LearnHarness accepts a connection only from untagged devices on the PC's Tailscale account, and it checks that list on every request. Access has no expiry of its own and no pairing code: a phone keeps access until you remove it from Tailscale's device list, which also takes effect at the next check. Funnel, LAN addresses, and tagged devices are not supported, and the PC must be untagged itself.

Turn **Mobile Access** off to stop phone connections and close active streams. The preference is remembered on this PC, and an enabled gateway starts when the desktop app starts. Remove only this Tailscale endpoint with:

```sh
tailscale serve --tcp=9081 off
```

### Earlier HTTPS link

Earlier versions also showed an HTTPS link (`https://<your-PC>.<your-tailnet>.ts.net:9443`). The app no longer serves it, and the gateway no longer listens for it, so that link stops working once Mobile Access is on. If you configured it before, remove the old Tailscale rule with `tailscale serve --https=9443 off`.

## Use the phone interface

Open the sidebar with the header button. It becomes a drawer containing teaching/practice, session search, folders, plugin actions, background activity, and settings. The **•••** buttons expose session/folder actions, including a folder selector for moves. Opening a session closes the drawer.

Settings fill the screen with a horizontally scrollable section selector. Side conversations fill the available screen, preserving their content and drafts. Graph gestures support touch; the full lesson plan supports pinch zoom and the existing zoom buttons. Wide code and tables scroll within their content area.

Model calls and native operations run on the PC. Existing provider connections work from the phone. Sign-in flows that require a PC browser open there; finish those flows on the PC. Update controls, when available, apply to the PC app.

With the **Chinese pronunciation** core plugin enabled and its voice downloaded on the PC, tap Chinese text to hear it. The PC's GPU generates the audio and the phone plays it, even with the ring/silent switch on silent. The first tap after the app starts can take a few seconds while the voice loads; "Preparing audio…" appears meanwhile. See the [plugin README](../plugins/pronunciation/README.md#on-a-phone).

## Upload photos and files

Use the paperclip to choose **Photos or camera** or **Files**. Upload up to 32 files totaling **25 MiB per request**. The composer waits for an upload to finish before sending. Uploaded files are retained under `<learning data>/attachments/`, and the message uses their server-side paths so the existing file-reading tools can use them later.

Uploads preserve the configured file-access restrictions. If file access is restricted, allow the attachments directory in **Settings → Agent → Tools → File access** before uploading. File decoding and image formats supported by the configured tools/models still apply. Phone uploads do not provide a browser for the PC filesystem.

## Low-resource idle mode

**Settings → General → Low-resource idle mode** is on by default with a 5-minute timeout (whole minutes, 1–120). One timer covers the app: input in the desktop window (click, key, wheel, scroll, touch, focusing the window) and input in the phone interface (including scrolling and opening the link) restart it. Status polls, stream keepalives and stream data do not.

When the timer expires:

- The desktop window closes its `/api/events` channel and pauses its 1-second activity ticker, the 2-second extraction-coverage polls and CSS animations. Desktop input reopens the channel, and every consumer refetches through the existing resync path, so no state is lost.
- Mobile Access pauses its 15-second Tailscale check while no phone connection is open. The gateway listeners, the saved link and pairing stay as they are. A phone connection after a long idle first re-checks Tailscale (when the last check is older than 25 seconds, today's worst case), then the usual identity checks apply. While any phone connection is open, the 15-second check and pruning of revoked devices continue.
- Phone activity ends idle for the app but does not wake the desktop window; only desktop input does.

Turns, background jobs, writes and open streams keep running. Idle mode never suspends the computer, freezes a process, or closes the server. Turning it off, explicit Quit, Mobile Access on/off and the update checks behave as before. After the computer sleeps, the timer resumes from wall-clock time and Mobile Access re-checks Tailscale once. Browser-only servers (no desktop app) have no idle mode.

## Open a local phone viewport

In **Settings → General → Mobile Access**, choose Compact (320 × 568), Phone (390 × 844), or Large (430 × 932), then select **Open phone viewport**. This opens a separate, resizable window connected to the current workspace. Tailscale and Mobile Access can stay off for this window. Changes in it are real changes to the shared workspace.

This window uses the browser upload path rather than the desktop file-path picker. Resize it to test intermediate widths or landscape. Actual iPhone Safari testing is still needed for iOS keyboard behavior, safe areas, and Home Screen mode.

## Verification

After building, run `node scripts/smoke-mobile.mjs --desktop` to check portrait and landscape layouts, drawer actions, settings, real uploads, session composers, plan access, desktop layout, and the connected native viewport using temporary learning data and an installed Chrome browser. Override `LH_TEST_CHROME` for another installed Chrome-compatible executable. No models are invoked. Set `LH_MOBILE_SCREENSHOTS` to a directory to save screenshots.
