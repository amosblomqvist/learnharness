# Issue tracker: GitHub (fork)

Issues and specs for this fork live as GitHub issues on **`rinopatrick/learnharness`**. Use the `gh` CLI for all operations.

This clone has two remotes:

- `origin` → `rinopatrick/learnharness` (the fork; all issues, maps and branches go here)
- `upstream` → `amosblomqvist/learnharness` (the original project; read-only for agents)

`gh` picks the repo from the remote, and with two GitHub remotes it may ask or guess. **Always pass `--repo rinopatrick/learnharness`** to `gh issue`, `gh label` and `gh api repos/...` calls. Never create issues, comments, labels or branches on `upstream`. Opening an upstream PR is a separate, explicit human decision.

## Conventions

- **Create an issue**: `gh issue create --repo rinopatrick/learnharness --title "..." --body-file <file>`. Write multi-line bodies to a temp file first.
- **Read an issue**: `gh issue view <number> --repo rinopatrick/learnharness --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --repo rinopatrick/learnharness --state open --json number,title,body,labels,comments` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --repo rinopatrick/learnharness --parent <parent> ...`, or `gh issue edit <parent> --repo rinopatrick/learnharness --add-sub-issue <child>` afterwards (`gh` 2.94+).
- **Comment on an issue**: `gh issue comment <number> --repo rinopatrick/learnharness --body-file <file>`
- **Apply / remove labels**: `gh issue edit <number> --repo rinopatrick/learnharness --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --repo rinopatrick/learnharness --comment "..."`

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/rinopatrick/learnharness/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue on the fork.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --repo rinopatrick/learnharness --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**. Add an edge with `gh api --method POST repos/rinopatrick/learnharness/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/rinopatrick/learnharness/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open sub-issues (`gh api repos/rinopatrick/learnharness/issues/<map>/sub_issues`), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`) or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> --repo rinopatrick/learnharness --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --repo rinopatrick/learnharness --body-file <file>`, then `gh issue close <n> --repo rinopatrick/learnharness`, then append a context pointer (gist + link) to the map's Decisions-so-far.
