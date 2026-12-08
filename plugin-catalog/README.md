# Community plugin catalog v1

The website repository owns `community-plugins.json`, the sole catalog data source. The app repository owns the reader and package verification contract, not the listings. The desktop Browse dialog reads the public feed at `https://learnharness.ai/community-plugins.json`; adding or updating listings requires no app release.

```sh
./node_modules/.bin/tsx scripts/sync-community-catalog.ts <website-checkout>
./node_modules/.bin/tsx scripts/sync-community-catalog.ts --check <website-checkout>
```

The sync command validates the website-owned feed in place and generates `plugins/catalog-contract.js` from the desktop parser and Core ID list. It never copies or changes the website's catalog data. Check in the generated contract; `--check` verifies it byte-for-byte. Use the existing website deployment path after separately authorized publication. Catalog changes are independent of desktop releases. For initial rollout, deploy and verify the website feed before distributing the app feature. Create the `community-plugin` label in the app repository before launch so listing reports can be labeled. GitHub may require sufficient permissions to apply labels to a new issue; the issue still carries the ID and source in its body.

## Listing format

The public UTF-8 JSON object has `schemaVersion: 1` and a `plugins` array. Each item has `id`, `name`, `author`, `description`, `repository` (`owner/name` on GitHub), and `releases`. Use existing manifest display fields where available and credit the repository author when the manifest omits `author`. Core IDs are reserved. Seeded from the [awesome list by RA!DEN (tn-lorenz)](https://github.com/tn-lorenz/awesome-learnharness); thanks to the plugin authors.

For each verified package, record `version`, `apiVersion`, `minAppVersion`, UTC `publishedAt` (`YYYY-MM-DDTHH:mm:ssZ`), GitHub release `tag` (version with optional `v`), exact uploaded ZIP `asset` filename, and `sha256` (64 lowercase hex digits for the exact public download). Record only public stable GitHub Releases whose uploaded asset, digest, manifest, compatibility and built entry files have been verified. Do not list GitHub-generated source archives. Launch seeds must have at least one verified installable release. Give candidates a light static trust check and leave out anything with unresolved signs of malicious behavior. Neither package verification nor that check is a code review or a safety endorsement. The feed format still supports `releases: []` (a source link but no Install), but launch seeds do not use it.

The supported archive has built files at ZIP root or inside the exact `<id>/dist/` prefix. `manifest.json` identifies the plugin, version, minimum app and plugin API. Only built root files and the `assets/` tree are installed, not package wrappers, plugin data, or nested documentation. Use portable slash-separated paths and ordinary stored/deflated ZIP files (no links, encryption, ZIP64, or conflicting names). Compressed downloads are capped at 16 MiB; expanded entries are capped at 48 MiB total and 16 MiB per file. Use the application’s existing `dist/` build convention; there is no npm install or source build on the user's machine.

## Checks

`npm run catalog:check -- <website-checkout>` checks the website-owned `community-plugins.json` in a website checkout, so the website repository can run it before publishing a listing. With no argument, `npm run catalog:check` checks the live feed; this repository does that on every pull request that changes the checks or `check-exceptions.json`, and weekly (`.github/workflows/plugin-catalog.yml`). For every listed release it downloads the pinned asset, verifies it exactly as Install does (sha256, archive, manifest, entry files), and scans the files Install would write. It fails on:

- `release-invalid`: the download, checksum, archive or manifest does not verify;
- `native-binary`: native or executable files, by signature (ELF, PE, Mach-O, WebAssembly) or type (`.node .exe .dll .so .dylib .wasm .jar .msi .sh .bash .bat .cmd .ps1`);
- `obfuscation`: in scripts, `eval(…)`, `new Function(…)`, `Function("…")` or string timers, 20+ javascript-obfuscator `_0x…` names, or a 4096+ character base64/hex blob that is not an image or font `data:` URI (ordinary minified bundles pass);
- `secret`: provider keys and tokens (Anthropic, OpenAI, OpenRouter, Groq, xAI, Google, Hugging Face, Tavily, Firecrawl, Deepgram, GitHub, AWS, Slack), private-key blocks, or a hard-coded `*_API_KEY`/`*_TOKEN` value; reports show only the first 4 characters;
- `malicious-dependency`: a package in the repository's `package-lock.json` at the release tag (dev dependencies included) has an OSV malware advisory (`MAL-…`); ordinary CVEs do not fail;
- `missing-lockfile`: the repository has a `package.json` but no `package-lock.json` at the tag. A repository with no `package.json` has no npm dependencies to check.

These checks gate a listing; they are not a review and do not make plugin code safe. A maintainer can approve a specific hit in `check-exceptions.json` with `id`, `version`, `rule`, optional `file`, and a written `reason`. An exception excuses only that release, so a new version is checked afresh, and an exception that no longer matches anything fails the run until it is removed.

## README snapshots

The website serves `community-plugins/<id>/<release.sha256>.json` for each listed release. This independent, bounded UTF-8 JSON document contains `repository` (matching the listing), `commit` (40 lowercase hex digits for the GitHub commit resolved from the release tag), `path` (repository-relative README filename), and `markdown` (the snapshot of that file at the commit). For a missing or unavailable snapshot, both `path` and `markdown` are `null`. The encoded JSON is limited to 256 KiB and Markdown to 128 KiB of UTF-8. Publish snapshots only with appropriate redistribution permission and required notices; link to the repository rather than copying files without permission. A truncated snapshot links to the complete README at the pinned commit. The app loads only the chosen compatible release's snapshot when its details open; errors do not affect installation. Relative links resolve against the pinned README; remote images, raw HTML and executable embeds are not loaded.

## Install, update, and removal

The desktop picks the highest compatible version, fetches the current catalog again when the user initiates installation, and downloads the pinned asset directly from GitHub. Install leaves the plugin off. Updates require a disabled, unchanged catalog installation from the same repo, replace only `dist/`, and require restart and explicit Enable. Uninstall removes only a disabled, unchanged catalog-managed `dist/`; adjacent saved data and other files are kept. The retained data can be reused by an explicit install from the same repository, which remains disabled and requires restart before enabling if code from the removed build was admitted in this process. Local removal does not depend on a listing remaining published. The host preserves its existing plugin-code lifetime model: turning community plugins off disables host registrations and invokes cleanup. It is not a sandbox and cannot undo side effects or stop arbitrary third-party code that ignores cleanup. If in doubt, turn community plugins off and restart.

Publication is serialized within a single host, not across processes or editors sharing the same profile. Do not modify plugin files or run a second host against the same data root during an update. Validation and rename are not a filesystem compare-and-swap. A caught publication failure attempts rollback, but a crash between local renames can leave `.catalog-stage-*/old-dist` in the plugins directory, potentially with no live `dist/`. Before any manual recovery, close all hosts for that profile; preserve both the staging directory and plugin data until the installed build and state are understood. Staging dirs are never loaded as plugins.

Delist by removing the item or unsupported release in the website repository and deploying the updated feed. The desktop has no offline install fallback: a delisting takes effect for subsequent catalog installs after the new feed is served. It does not disable, revoke, or erase any existing local copy. Ordinary plugin bugs belong to the author; listing errors go to the LearnHarness issue link; suspected malicious plugins or security problems go through [private reporting](../SECURITY.md).
