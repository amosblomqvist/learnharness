# Design proposal: one plugin record per session

A learner saves a note while studying algebra, switches to physics, then
deletes the algebra session. The physics note should stay. The algebra note
should not come back if a delayed autosave finishes after deletion.

Today a backend can [store files in `ctx.dataDirectory`](plugin-authoring.md#backend-and-data)
and read a session through `ctx.learning`. Each plugin has to connect the two:
choose a file layout, check that the session still exists, and decide how to
clean up when the plugin is disabled. [Discussion #965](https://github.com/amosblomqvist/learnharness/discussions/965)
is one example of a feature that needs session-specific state.

## Proposed backend contract

Should the host handle one small JSON record per plugin and saved session?
For discussion, the synchronous API on `PluginBackendContext` would look like this:

```ts
readonly sessionData: {
  read(sessionId: string): JsonValue | undefined;
  write(sessionId: string, value: JsonValue): void;
  delete(sessionId: string): void;
};
```

- The host binds the plugin identity at activation. Callers supply a session
  ID, never a path or another plugin's ID. This is namespacing, not a sandbox
  for trusted Node code.
- Every call checks that the activation is still live and the saved session
  exists. Invalid or stale IDs throw. A write must not recreate deleted data.
- A missing record returns `undefined`; stored `null` is a value. Reads and
  writes copy finite JSON. Deleting a missing record is a no-op. Deleting a
  record never deletes the session or another plugin's data.
- Replace a record atomically or keep the old one. Reject unsafe paths,
  corrupt records, mismatched owners and unknown format versions rather than
  treating them as empty. The host versions its envelope; plugins version
  their payloads. Plugins still coordinate edits across asynchronous work:
  atomic replacement is not a read-modify-write transaction.

## Decisions before implementation

1. **Lifetime.** Should confirmed session deletion also remove managed records
   for disabled plugins? I would have the host do this without activating
   plugins, report cleanup failures and keep stale writes blocked. This must
   not depend on a plugin receiving a deletion notification. Custom files and
   any optional lifecycle hook are separate questions.
2. **Limits.** What byte and nesting limits would keep synchronous access
   reasonable? Define how bytes are counted and reject oversized writes
   before replacement. If typical records are too large, prefer asynchronous
   access or keep them in plugin-owned files.

Keeping everything in `ctx.dataDirectory` avoids a new API but leaves session
lifetime to each plugin. The proposal keeps that API unchanged for global
settings, larger files and existing installations. No automatic migration,
path contract or duplicate writes. Plugins supporting older hosts would check
for the capability before using it.

Before shipping, test two plugins across two sessions, missing versus null,
a failed replacement, an unsupported record version, and a delayed save after
deletion. Verify that only the deleted session's records disappear, including
when a plugin is disabled.
