# iOS companion

The Expo app in `mobile/` is a native companion to the desktop application. The
computer remains the only session store and agent runner. There is no account,
hosted relay, duplicate model configuration or synchronization service.

## Connect

1. Start the updated desktop application and open **Settings → Mobile**.
2. Enable mobile connections and choose the computer's Wi-Fi/LAN or Tailscale
   address. The two devices need a route to each other; Tailscale must already be
   installed and connected when used away from the same local network.
3. Choose **Connect an iPhone**. In the phone's Settings, scan the QR code or paste
   the pairing link, check the computer's name/address, then connect.

Pairing codes expire after ten minutes and work once. Generating another code
invalidates the previous one. Paired phones appear in desktop Mobile settings;
**Disconnect** revokes their access immediately. Disabling sharing closes all
mobile connections. Re-enabling sharing lets still-paired phones reconnect.

Keep the computer awake. Closing its window leaves mobile sharing running;
quitting LearnHarness stops it. A changed LAN address may require a new pairing
code. A stable Tailscale address avoids that local-address dependency.

## Design and behavior

One native stack, no tab bar: sessions, search, Teaching/Practice/All filters,
new session, session and Settings. CMU Serif titles, JetBrains Mono controls,
Source Sans 3 prose and the default desktop dark palette are shared visually.

The phone can start teaching/practice sessions, read replies, answer native
questions, submit practice reasoning, request the next problem, stop, retry and
continue. Dictation uses iOS speech recognition and produces editable text.
Unsent drafts persist locally; network retries never automatically replay writes.

The first version refreshes completed-turn snapshots instead of streaming tokens.
Desktop plugin editors, interactive artifacts, attachments and typeset math stay
on the computer. Unsupported interactions are identified in the phone UI. Web and
Android are future work, outside this iOS iteration.

### Explore without a computer

Settings → **Explore example sessions** opens five scripted, in-memory examples:
a lesson, quiz, practice problem, free-recall question and desktop-artifact card.
They reuse the native session UI and make no model calls. Reset them in Settings
or use **Exit demo** to reconnect to the saved computer. Example requests and
drafts are isolated from real sessions; the mode ends on a cold app launch.

Generated desktop demos are single-file HTML/JavaScript, commonly Canvas 2D or
SVG, displayed in a sandboxed iframe. They are not native mobile simulations.
Mobile shows a title-only desktop fallback for delivered demos and SVG figures;
generated code, machine-facing steer context and private paths are not sent.

## Boundary and protocol

Electron main owns a separate, opt-in WebSocket listener. Next stays on loopback
behind its existing private desktop capability. The gateway permits only GET/POST
on `/api/mobile/chats` and `/api/mobile/chats/:id`; provider keys, OAuth tokens,
settings administration and filesystem routes are unavailable remotely.

The QR pins the desktop's Curve25519 public key. Ephemeral client keys and fresh
nonces derive directional keys using HKDF-SHA256. NaCl secretbox authenticates and
encrypts payloads; strictly increasing counters reject replay. Authentication
happens inside encryption. Desktop device tokens are stored only as hashes, and
the phone stores its token/identity in iOS Keychain via Expo SecureStore. Browser
origins, oversized frames and unpaired requests are rejected.

This independent versioned protocol follows Orca's LAN/Tailscale pairing design;
it is not wire-compatible with Orca. See `electron/mobile/NOTICE.md` for attribution,
`electron/mobile/protocol.cjs` for the protocol, and `docs/mobile-api.md` for the
safe session projection and structured input contract.

## Development and verification

Follow `mobile/README.md` for native builds. Use the root project's documented
Node version for desktop checks, then run `npm test`, `npm run typecheck` and
`npm run lint`. Run the mobile checks separately inside `mobile/`.

Desktop verification must use the normal standalone child/IPC architecture.
External `LH_DEV_URL` development mode cannot expose this gateway. After building
and curating the standalone server, an isolated run can set both absolute
`LH_TEST_PROFILE` and `LH_TEST_SERVER_ENTRY` paths before launching Electron.
The launcher refuses the installed profile, its children and its ancestors.
Never run multiple backends against the same profile.

Automated coverage includes real encrypted socket pairing/reconnect/revocation,
the production Expo client against the gateway, safe projections and stale
question targets, grading and a native model turn through the mobile route.
Simulator acceptance must additionally cover native UI, real desktop model turns,
saved-token reconnect and offline drafts. Physical camera, microphone and
off-network Tailscale routing require an iPhone check.
