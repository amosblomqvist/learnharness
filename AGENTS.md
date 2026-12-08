<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, one question per call. The one exception is a `/set-scope` round, which asks its whole frontier together, up to four questions per call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

## Agent skills

Work on this fork runs through four user-invoked skills in `.claude/skills/`, in order: `/set-scope` (interview until the scope is settled), `/to-spec`, `/to-tickets`, `/implement-spec`. Each stops at its own output; the user starts the next one. They are adapted from mattpocock/skills (see `.claude/skills/CREDITS.md`).

### Issue tracker

Scopes, specs and tickets are local markdown files under `.scratch/<effort-slug>/`, committed with the code. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root, neither created yet; `docs/architecture.md` is the current vocabulary source. See `docs/agents/domain.md`.
