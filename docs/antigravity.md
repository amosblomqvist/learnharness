# Google Antigravity provider

This is a desktop-only subscription adapter for Google Antigravity. It
uses Google OAuth and Antigravity's `cloudcode-pa` service protocol through
the MIT-licensed `@cortexkit/antigravity-auth-core` package. The ordinary
Google Gemini API-key provider remains separate.

Google's [Antigravity FAQ](https://www.antigravity.google/docs/faq) and
[Terms](https://www.antigravity.google/terms) explicitly say third-party
software access violates the Terms and may result in suspension or termination
of the Antigravity or Gemini CLI account. Google does not support or endorse
this adapter. Do not use it unless you accept that account risk. The web/dev
subscription path does not support this provider.

## Model catalog

There is no bundled model list. The picker offers what `agy models` offers for
the connected account, read from `v1internal:fetchAvailableModels`:

- Only IDs listed in `agentModelSorts` whose entry is not `disabled`. The
  response's `models` map also holds internal, tab, command and image routes.
- IDs that `groupedModels` ties together become one model,
  `antigravity-<group>`, whose thinking selector offers the listed levels. The
  request sends the exact catalog ID for the selected level.
- An ungrouped ID becomes `antigravity-<id>` with no thinking selector. This
  path is covered only by fixtures.
- Name, context window, output limit and image support come from the response.

The catalog is read for the active account at app startup, sign-in, account
switch and token refresh, and stored with that account. If a read fails, the
last stored catalog is used. An account with none has no Antigravity models.
The app reports authorization, quota and unavailable-model failures without
switching providers. It forwards usage counts and reports zero cost because the
service does not provide API billing rates to this adapter.

Dictation does not use this catalog: it still requests Gemini 3.8 Flash.

OAuth and credentials are owned by Electron main and stored in the existing
owner-only, atomic subscription file. During sign-in, LearnHarness listens on
`localhost:51121/oauth-callback`, checks the OAuth state, and exchanges the
code. If the port is busy, the sign-in prompt accepts the callback URL or code.
The Antigravity request format, OAuth client details, endpoint, metadata and
model routing are private and may change without notice. No live Google
account flow or teaching session has been verified by automated tests; tests
use injected OAuth/network doubles.

The MIT dependency retains its own license and copyright notice in
`node_modules/@cortexkit/antigravity-auth-core/LICENSE`; LearnHarness does not
copy CortexKit's Pi extension or its Pi coding-agent API.
