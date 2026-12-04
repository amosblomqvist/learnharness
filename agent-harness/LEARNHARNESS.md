# LearnHarness backend

The Electron shell and browser interface use the Next.js App Router in
`workspace/`. The application keeps sessions, jobs, and knowledge graph ledgers
in a filesystem profile. Its route handlers own the schema, write semantics,
and projections. The Python CLI sends requests to those handlers.

| CLI action | LearnHarness route |
| --- | --- |
| List sessions | `GET /api/chats` |
| Show session | `GET /api/chats/{id}` |
| Create session | `POST /api/chats` |
| Rename session | `PUT /api/chats/{id}` |
| Export session | `GET /api/chats/{id}/markdown` |
| Inspect graph | `GET /api/graph` |

Next.js owns the session writes and graph projection. The Markdown endpoint
uses LearnHarness's session renderer and the CLI writes its returned bytes.
The working profile persists across commands. Each invocation owns the child
server and a temporary auth file. The REPL reuses one process for its commands.
LearnHarness has no undo or redo contract for these routes. A separate CLI
project file and session serializer are unnecessary.

The HTTP client sends a per-launch desktop capability through loopback. Startup
uses the existing isolated Next.js cache setting and strips inherited service
configuration from the child environment. Learning turns, extractors, and
destructive routes are outside this CLI's surface.
