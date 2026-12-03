# Discord public progress feed

Maintainer reference for [`.github/workflows/discord-progress.yml`](../../.github/workflows/discord-progress.yml). This is a filtered public GitHub → Discord notification feed, not a bot or an application feature. Preparing/reviewing this workflow does **not** authorize enabling it, configuring secrets, or sending test messages.

## What gets announced

Only events from the exact public, non-fork `amosblomqvist/learnharness` repository:

- `pull_request_target: closed`, **actually merged into `main`**: `Merged:` followed by the linked PR number and title, then `By` and the PR author's GitHub login (not the merger). Public fork contributions are included; private head repositories are excluded. **Merged does not mean released/shipped.** Local-only integrations have no public merge event and are not announced.
- `release: published`, non-draft with a publication timestamp: `Released:` or `Prerelease:` followed by the linked `LearnHarness <tag>` and a separate [Download](https://learnharness.ai/download/) link. Prefixes are plain text, outside the links.

Other branches/repositories, private repositories, unmerged closures, PR opens/updates, issues, pushes, tag creation alone, draft/unpublished releases, and CI events are ignored. The sender rechecks the event/action, repository identity/public visibility and event-specific conditions from `GITHUB_EVENT_PATH`, beyond the workflow filters.

No PR bodies, release notes, comments, attachments, private advisory details, or automatic reactions are sent. Link labels are bounded to 256 UTF-16 units, stripped of controls, and escaped for Markdown. Link destinations use fixed official GitHub shapes, not event-supplied URLs. Mentions are disabled. Messages use the webhook's Discord name and avatar; no bot or channel permission change is needed.

## Release publication audit and trigger caveat

The current local release code **prepares but never publishes**:

- [`release.yml`](../../.github/workflows/release.yml) creates/reuses a draft through `actions/github-script` (default repository `GITHUB_TOKEN`). Packaging steps pass `secrets.GITHUB_TOKEN` as `GH_TOKEN` to Electron Builder.
- [`electron-builder.yml`](../electron-builder.yml) specifies `releaseType: draft`. The final verification job is read-only.
- The [release runbook](desktop-release.md#release-runbook) requires explicit owner publication after checking the draft.

A human publishing the completed draft in GitHub's UI can trigger this `release: published` listener, even though `GITHUB_TOKEN` originally created the **draft**. Draft creation and final publication are different actions. Local configuration establishes the intended owner-publication mechanism, not the credential used in a particular past publication; no live publication/auth audit was performed as part of offline preparation.

**A future automated publication performed with `GITHUB_TOKEN` normally will not start another release-triggered workflow.** Do not claim this listener supports that mechanism. Before changing publication automation, obtain approval for one explicit post-publication invocation path that uses the same formatting/filtering logic, without double-announcing human publications. No release-pipeline changes, PAT, GitHub App, or extra credentials are included here. The existing website notifier is unchanged.

## Secret setup — owner only, after rollout approval

1. Open the official repository's **Settings → Secrets and variables → Actions → New repository secret**.
2. Use the exact name **`DISCORD_GITHUB_WEBHOOK_URL`**.
3. The owner privately enters the channel's **normal native incoming webhook URL**, not the GitHub-compatible `/github` endpoint. The sender accepts the HTTPS `discord.com/api/webhooks/.../...` endpoint without query/fragment or suffix.
4. Save without sharing the value in chat, source, screenshots, files, logs, or command arguments. Do not retrieve an existing value to verify setup.

The secret is exposed only through the sending step's environment. Adding it alone does not post a message. The workflow has `permissions: {}`, performs no GitHub API requests, uses no checkout/actions/downloads/artifacts, and installs no dependencies. Its privileged PR trigger executes only inline trusted workflow Python standard-library code, never code from a PR or another checked-out ref.

## Delivery and limitations

The sender makes one HTTPS POST with a 10-second network-operation timeout; the job has a two-minute limit. Redirects and ambient proxies are disabled. Only sanitized failures/status codes are logged, never webhook URLs, response bodies, or exception details. Missing/invalid configuration fails safely on eligible events.

There are **no automatic retries**, including HTTP 429. A timeout or server error may occur after Discord accepted the message; delivery is then uncertain. **Rerunning a notification job can duplicate a message. There is no durable deduplication or exactly-once guarantee.** Missed events before activation are not backfilled automatically.

Notification failure is a separate Actions failure, not a reversal of an already-completed merge or publication. Do not configure it as a required merge check or a release prerequisite. A notification's success confirms HTTP acceptance, not installation availability, website deployment, or the correctness of the merged feature.

## Manual validation — only after separate explicit approval

Offline checks can verify the payload and filters, not Discord rendering, live delivery, or actual publication credentials.

1. Complete independent review and obtain owner approval for rollout; the coordinator owns integration/push. Secret configuration and any real webhook test/post also require that approval. No change to Discord channel permissions is needed by this implementation.
2. The owner configures the named secret privately as above. Do not probe the webhook, post a seed message, or create a release/PR just to exercise it without permission.
3. At the next authorized real merged-main PR, inspect the notifier run and channel: exactly one concise **Merged** notification, correct author and PR link, no pings, normal member reactions. Do not mistake this for a release announcement.
4. At the next authorized owner-published release, check the **Released**/**Prerelease** label, release link and Downloads link. Confirm the publication mechanism, not just the presence of a draft, is compatible with the trigger.
5. If delivery fails, inspect only sanitized status/configuration information. Do not rerun automatically: check the channel and obtain authorization before a retry that might duplicate a message. Revoke/replace credentials only through the owner's separate secret-management process if needed.

There is no manual dispatch trigger or automatic test message. Live validation remains separate from source preparation and offline tests.
