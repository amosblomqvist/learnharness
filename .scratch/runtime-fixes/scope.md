# Scope: runtime fixes

Settled with `/set-scope` on 2026-12-08.

## Destination

The fork exists so its owner can learn subjects with a tutor that is reliable and fits how he studies. The order is: fix the harness, adapt it to his learning style, then use it. This effort is the first step only: fix the weaknesses a review of the agent runtime found, so that sessions cannot be corrupted, lost or silently broken. It is done when every decision below is implemented on one integration branch with the existing suite green. Reworking the harness is not a goal in itself and is not an exercise in harness engineering.

## Decisions

1. **Who builds.** Agents implement the tickets; the owner reviews the spec, the tickets and the resulting diffs.

2. **Depth.** Keep the Pi SDK (the inner agent loop and the provider layer) and rework LearnHarness's own code around it. Reason: the owner's goal is a fixed tutor, not learning the loop's internals, and every weakness in scope is in LearnHarness's own code.

3. **Restructure the turn handler first, behaviour unchanged.** The turn handler is one function of roughly 790 lines whose correctness depends on invariants stated only in comments (for example that no await may sit between the final check and the write). Split it into enforced steps before any other fix, proving with the existing chat-flow tests that behaviour did not change. The same step removes the branches in production code that skip work when running under tests.

4. **Turn lock: renewed, fenced, and a 10-minute silence abort.** Today the per-chat turn lock is a timestamp set once and treated as expired after 30 minutes, and an ordinary turn releases it without an owner check. A turn that outlives the expiry lets a second turn start on the same chat; when the first settles it interleaves the transcript and clears the second turn's lock and handle. Settled behaviour:
   - the lock is renewed while the turn is alive, and every release is fenced by owner;
   - a turn that is completely silent (no model output, no tool activity) for 10 minutes is aborted by the server, its output so far is saved, and only then is the session freed;
   - a second turn can never start while the first is still alive.

5. **Save each finished message.** Today a turn's output is written only when the turn settles, so a crash loses everything the turn generated. Settled: save after every completed assistant message and every completed tool result. Partial, half-written messages are not saved.

6. **After a restart: "interrupted", then Resume.** A session whose turn was cut off (by a crash, or by the silence abort in decision 4) shows what was saved, is marked as interrupted, and continues only when the owner clicks Resume. No model spend happens on restart without him. The existing automatic continuation after the learner answers a question stays automatic; only cut-off turns wait for Resume.

7. **Interrupted background jobs re-run once, then fail.** Today a job (research, demo, visual, PDF) that was running when the app died is re-run from scratch on every recovery sweep with no limit. Settled: it is re-run one time; if interrupted again it is marked failed and the tutor is told.

8. **Chats stored as split plain files.** Today each chat is one JSON file with images embedded as base64, re-read and rewritten whole on every save, and the sidebar list parses every chat file in full. Settled: keep human-readable files, with messages appended to a per-chat log, images moved to their own files, and a small cached index for the sidebar. Reason: it keeps the promise that learning records are plain files the owner can inspect, and it makes the per-message saves of decision 5 cheap.

9. **No migration from the old chat format.** The fork reads only the new format and refuses old-format files with a clear message. Reason: the data folder is empty, so there is nothing to lose, and it avoids building and testing a migration path.

10. **Storage change covers the chat store only.** The background-job store keeps its current form.

11. **File access restricted by default.** Today the tutor's file tools accept any absolute path on the machine unless the optional restricted mode is switched on; the only protection is a denylist. Settled:
    - restricted mode is on by default, so the tutor reads only folders the owner has listed;
    - a file the owner attaches or drags into a session is readable as that exact file, in that session only;
    - the denylist stays as a second layer and its known gaps are closed (`~/.claude.json`, `~/.config/gh`, shell histories, `.envrc`, env files named like `prod.env`).

12. **Honest failures.** Today compaction fails silently and the turn proceeds, subscription errors are rewritten into canned messages by loose pattern matching with the original discarded, and a stalled background delivery is invisible. Settled: the session shows a plain one-line message, the provider's original error text is available in an expandable detail, and the original is always written to the log. Compaction failures and stalled deliveries get the same treatment.

13. **Context overflow offers "Compact and retry".** Today a request too long for the model's context window just fails. Settled: the session says the context was too long and offers one button that compacts the history and retries. Nothing is compacted or retried automatically.

14. **Docs updated in each ticket.** Every ticket that changes runtime behaviour also updates the matching passage of the architecture document.

15. **Surface and providers (context for later efforts).** The fork keeps the desktop app run in development mode and will not distribute it. The owner uses API keys, the Claude Code CLI and subscription connections; he does not use a custom or local model endpoint.

## Out of scope

- **Run bounds.** Step, time and cost limits on the tutor's loop and on background workers were offered and not selected. A looping model or worker can still spend until stopped; only complete silence is handled (decision 4).
- **Replacing the Pi SDK** loop or provider layer.
- **The background-job store** (full-scan reads, no cleanup of finished jobs).
- **The custom-endpoint provider code**: left untouched and unused.
- **Removing distribution**: signing, installers, auto-update and the release, Discord and website-notify workflows are left for a later cleanup effort. This is safe only while GitHub Actions stays disabled on the fork.
- **Teaching behaviour, prompts and UI**, beyond what these fixes force. Adapting the tutor to the owner's learning style is the second effort, to be scoped with `/set-scope` after this one ships and he has used the fixed app.

## Open facts

- Whether the Claude Code CLI emits any stream activity during a long silent think. The 10-minute window in decision 4 assumes a healthy call is never silent that long; this was not verified.
- The crash trace behind decision 6 was established by reading the code, not by running it: after a crash following a plain text message the record ends in a user message, which qualifies for neither automatic continuation nor Retry.
- None of the review's findings were exercised against a running app or the test suite.
