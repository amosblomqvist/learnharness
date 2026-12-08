---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code, ticket by ticket, on one integration branch."
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The tracker conventions are in `docs/agents/issue-tracker.md`; the domain docs rules are in `docs/agents/domain.md`. Read both first. If the user passes an effort slug or path, use it; otherwise look for a `.scratch/*/spec.md` whose tickets are not all `done`, and ask when there is more than one.

The goal is the entire spec implemented on a single **integration branch**, with every ticket marked `done` in its file.

The tickets are not a list of steps. They are a **task graph** with blocking relationships between them. This means there is always a **frontier** of tickets which are ready to be grabbed: `Status: ready-for-agent` with every blocker `done`.

Delegate all hands-on work, including debugging, to subagents, each started with a fresh context window.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, the ticket file, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## No guessing

This repo's `AGENTS.md` gives all design authority to the user. That binds every subagent you start, so say it in every brief:

- An implementer that meets a decision the spec and ticket do not settle (naming, behaviour, data shape, default, scope boundary, prompt wording) **stops and reports the question back**. It does not pick an answer and carry on.
- When that happens, set the ticket to `Status: blocked-on-user`, put the question to the user with the ask-user-question tool, record the answer under `## Comments` in the ticket file, set it back to `ready-for-agent`, and start a fresh implementer for it.
- Other frontier tickets keep moving while one is blocked.

## Steps

1. Read the spec and every ticket to understand the task graph. If the spec or a ticket contradicts another, or a blocking edge is plainly wrong, ask the user before starting.

2. (optional) Use an **exploration subagent** to do any exploration the tickets need: relevant code, or external documentation such as the Next.js guides in `node_modules/next/dist/docs/` that `AGENTS.md` requires before writing Next.js code. It saves its markdown notes in a directory outside the repo that every later subagent can read. This lets **implementer subagents** focus on implementation rather than exploration.

3. Create the integration branch `rework/<effort-slug>` from the branch the user is on. Do not push it unless the user asks.

4. Use a fresh **implementer subagent** for each frontier ticket, each in its own worktree on its own branch. Before dispatching, set the ticket to `Status: in-progress` on the integration branch. Each implementer subagent:
   - confirms its worktree is based on the integration branch before starting, and resets onto it if not;
   - installs dependencies in its worktree before the first check (`npm ci`, then `npm run plugins:setup`; a fresh worktree has neither);
   - calls the Skill tool with `tdd` to build the ticket, at the seams the spec's Testing Decisions name;
   - runs `npm run typecheck`, the test files that cover its seams, and `npm run lint`, and reports their real results;
   - commits in small steps, imperative mood, and never edits files under `.scratch/`;
   - merges the integration branch tip into its own branch before reporting done.

5. Once an **implementer subagent** completes, merge its work to the integration branch with a **merger subagent**. After the merge lands, tick the ticket's acceptance criteria that the implementer's report evidences and set `Status: done`. If a criterion is not met, the ticket is not done: start a fresh implementer with a pointer to what is missing.

6. If this changes the **frontier** of available tickets, kick off more **implementer subagents** to work on the new tickets. This allows for maximum concurrency.

7. Once all tickets are `done`, run the full suite (`npm test`) on the integration branch in a subagent, then call the Skill tool with `code-review` (Claude Code's built-in review) on the integration branch against the branch it was created from, giving it the spec path. Fix every issue the tests and the review raise in a single fresh **implementer subagent**.

8. Report to the user: the integration branch name, the tickets completed, the check results as they actually came out (including anything failing or skipped), and the review's findings with what was done about each. Merging the integration branch is the user's decision.

9. Clean up all **implementer subagent** worktrees and their branches.
