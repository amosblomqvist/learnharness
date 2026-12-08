# Domain docs

How the agent skills consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root: the project's vocabulary.
- **`docs/adr/`**: decision records. Read the ones that touch the area you're about to work in.
- **`docs/architecture.md`**: the runtime reference, and the current source for runtime vocabulary (conversation, engine, turn, marker, job, delivery).

`GLOSSARY.md` and `docs/adr/` do not exist yet. While they don't, **proceed silently**: don't flag their absence and don't create them unasked. Creating either is a decision for the user.

## Use the project's vocabulary

When your output names a domain concept (in a spec, a ticket title, a test name), use the term as `GLOSSARY.md` defines it, or as `docs/architecture.md` uses it while there is no glossary. Don't drift to synonyms.

If the concept you need has no established term, that is a signal: either you're inventing language the project doesn't use (reconsider), or there is a real gap (raise it with the user).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly instead of silently overriding it:

> _Contradicts ADR-0003, but worth reopening because…_
