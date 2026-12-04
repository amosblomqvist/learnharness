# LearnHarness for iPhone

A native Expo companion for the LearnHarness app running on your computer. One
session list, teaching and practice, and no tab bar. It uses the desktop's models,
provider credentials and saved sessions. This initial version supports iOS.

## Development

Use Node 22 or newer and Xcode with an iOS simulator installed.

```sh
cd mobile
npm ci
npm run ios
```

This creates a native development build. Expo Go does not contain the speech
recognition module, so it cannot run this app. After the first native build,
`npm start` starts Metro; reopen the installed development app to connect to it.
For a specific simulator, use `npm run ios -- --device <simulator-UDID>`.

```sh
npm run typecheck
npm test
npm run lint
```

## Pairing

1. Keep LearnHarness desktop open and awake. Open **Settings → Mobile**, enable
   mobile access, and choose the local Wi-Fi or Tailscale address.
2. Put the phone on the same Wi-Fi, or connect both devices to Tailscale.
3. Open mobile Settings, scan the desktop QR code, review the computer name and
   address, and connect. A pasted pairing link works too.

No LearnHarness account or relay service is involved. Pairing pins the desktop's
public key; all WebSocket messages are encrypted using NaCl with fresh session
keys derived by HKDF-SHA256. Single-use QR tickets expire. The resulting device
credential is held in iOS Keychain through Expo SecureStore; API/OAuth credentials
never leave the computer. The desktop can revoke access. See the repository's
`docs/mobile-api.md` and `electron/mobile/protocol.cjs` for the wire contract.

The app reconnects on foreground and retries an offline computer. It saves unsent
composer text locally and does not automatically replay writes after a network
failure. If a send times out, refresh the session before sending again.

## What works in this first version

- Search and filter teaching/practice sessions, start a new one, and read replies.
- Answer native single/multiple choice, preference and free-recall questions,
  including confidence, reasoning and “I don't know”; work through practice
  problems, skip, continue, retry, stop, and request the next problem.
- Native iOS dictation into editable text. Speech availability and permissions
  depend on iOS; a simulator cannot verify physical microphone recognition.

Replies refresh as completed turns; token streaming is not part of this version.
Custom desktop plugin editors, interactive artifacts, image upload, and typeset
LaTeX remain desktop features. The app identifies unsupported interactive items
and directs the learner to the computer. Markdown prose, lists and code are
native views; the app is not a WebView shell.

Camera QR scanning and real Tailscale routing need a physical iPhone check. A
simulator can pair using a pasted link or a `learnharness://pair?code=…` deep link.
Never commit generated pairing links, device tokens, or simulator credentials.

The repository's root license applies to this companion. The original Expo
scaffold notice is retained separately in `LICENSE.expo-template`; the bundled
Computer Modern font notice is in `assets/fonts/OFL.txt`.

## Offline example sessions

Open **Settings → Explore example sessions** to try five curated conversations using
these same native screens: a lesson, a quiz with prepared right/wrong feedback,
a practice problem with a worked reveal, free recall, and an interactive-artifact card.
The persistent banner labels this as a scripted preview; no AI model is called.
Free recall and practice compare with a prepared answer rather than pretend to grade
arbitrary input. Open-ended chat and new live sessions are unavailable in this mode.

Examples and their actions live only in memory. Their draft scope is separate and
is not written to storage. Entering demo mode disconnects the transport but preserves
the saved computer; leaving reconnects it. Requests from stale screens are invalidated,
and example routes cannot be forwarded to the live computer. Reset examples in demo
Settings to replay them. Restarting the app returns to the normal live connection.

Generated interactive demos and visual artifacts still run on the **desktop**.
The pendulum example is a labeled artifact card showing that current boundary, not
a mobile WebGL implementation. Responsive web and mobile artifact rendering remain
future work.
