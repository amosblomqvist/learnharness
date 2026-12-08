# Issue tracker: local markdown

Scopes, specs and tickets for this repo live as markdown files under `.scratch/`, committed with the code. There is no GitHub Issues workflow.

## Layout

- One effort per directory: `.scratch/<effort-slug>/`
- The settled scope is `.scratch/<effort-slug>/scope.md` (written by `/set-scope`)
- The spec is `.scratch/<effort-slug>/spec.md` (written by `/to-spec`)
- Tickets are one file each at `.scratch/<effort-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order, never a single combined file (written by `/to-tickets`)

## Ticket fields

- `**Blocked by:**` lists the numbers and titles of the tickets that gate this one, or "None (can start immediately)". A ticket is unblocked when every ticket it lists is `done`.
- `**Status:**` is one of:

| Status | Meaning |
| --- | --- |
| `ready-for-agent` | Fully specified; an agent may pick it up once it is unblocked. |
| `in-progress` | An implementer has been dispatched for it. |
| `blocked-on-user` | Work stopped on a design question only the user can answer. |
| `done` | Merged to the integration branch with its acceptance criteria met. |

- Comments, questions put to the user and their answers append to the bottom of the file under a `## Comments` heading.

## Operations

- **Publish**: create the file under `.scratch/<effort-slug>/`, creating the directory if needed.
- **Fetch a ticket**: read the file at the referenced path. The user normally passes the effort slug, the path or the ticket number.
- **Frontier**: the tickets in `.scratch/<effort-slug>/issues/` that are `ready-for-agent` and unblocked; lowest number first.
- **Close a ticket**: tick its met acceptance criteria and set `**Status:** done`. Only the orchestrating session edits ticket files, on the integration branch; implementer subagents never do.
