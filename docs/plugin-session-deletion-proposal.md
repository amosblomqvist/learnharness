# Should active plugins hear about session deletion?

A plugin keeps one search index across many lessons. I delete a folder with
three lessons in it. The next search should stop suggesting those three, but
leave the rest of the index alone.

Today, [`chats-changed`](../src/core/events.ts) tells the plugin to refresh.
It doesn't say which session changed or why. A plugin could rebuild the index
after every rename, or guess from a missing list entry. Neither is a good
reason to erase data. [Discussion #965](https://github.com/amosblomqvist/learnharness/discussions/965)
describes another case where plugin data follows a session or folder.

## Proposed contract

Add one optional subscription to [`PluginBackendContext`](../src/core/plugins.ts).
This is a proposal, not a shipped API.

```ts
const off = ctx.onSessionDeleted?.(({ sessionId }) => {
  index.evict(sessionId); // Harmless if absent.
});
```

- **Trigger:** Use the successful [session record removal](../src/server/chats.ts),
  not the request, HTTP status or a list diff. Notify once per removed session
  in either graph mode, including [folder and bulk deletes](../src/server/source-deletion.ts).
  A partial batch reports only actual removals. Renames, blocked deletes,
  missing records, failed unlinks and cleanup-only retries do not count.
- **Payload:** A read-only `{ sessionId: string }` for the backend only. No
  transcript, title, path or copy of deleted data. This reports record removal,
  not successful cleanup of every associated file.
- **Lifetime:** Only already active, subscribed backends. Return an unsubscribe
  function. Skip pending calls after unsubscribe, disable or restart. Never load
  plugin code to deliver this event. Work already started must honor `ctx.signal`.
- **Failure:** Queue callbacks outside the synchronous deletion block. A
  callback can return void or a promise. Never await it, let it veto deletion,
  or let a throw or rejection prevent other callbacks. No retry queue or replay.
  A crash or inactive plugin can miss the event. Keep handlers idempotent and
  rebuild derived data from authoritative records on startup.

## Is a hook worth adding?

For one record per session, prefer host-managed storage with automatic cleanup:
that must work even when a plugin is disabled. A notification cannot replace it.
The narrower use case here is invalidating shared indexes and in-memory caches.
If rebuilding those on every change is cheap enough, keep the current API.

Before shipping, test both graph modes, a partially failed batch, a disabled
backend, a listener removed before delivery, and two listeners where one fails.
Verify cleanup retries never emit a second notification.
