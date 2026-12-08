---
name: set-scope
description: "A relentless interview that settles the scope and design of a piece of work before any spec is written, then records the settled decisions in the local tracker."
disable-model-invocation: true
---

Interview the user relentlessly until you reach a shared understanding of the work named in the arguments (or, with no arguments, the work under discussion). Map this as a **design tree**: every decision branches into the decisions that hang off it.

The tracker conventions are in `docs/agents/issue-tracker.md`; the domain docs rules are in `docs/agents/domain.md`. Read both before the first round.

## Rounds

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round, then wait for the answers before the next round.

Ask each round with the ask-user-question tool:

- Up to 4 questions per call. A frontier larger than 4 is asked as consecutive calls in the same round, most consequential questions first.
- Every question carries your recommended answer as its first option, marked "(Recommended)", with the reason in its description. When you have no honest recommendation (the answer is a fact about the user, or a pure preference), say so and mark nothing.
- Each question must stand on its own: the user may see only the dialog, not the text before it. Name the thing you are asking about in the question itself.
- Options describe consequences, not just labels: what the user gets and what it costs.

Each round the user answers reshapes the tree: settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

An answer that is not one of your options is still an answer. Read it carefully: it may settle the question differently, redirect the interview, or tell you to stop. Follow what it says.

## Facts versus decisions

Finding _facts_ is your job, never the user's. When a frontier question needs a fact from the environment (the codebase, the filesystem, a dependency's documentation), look it up yourself, or dispatch a sub-agent with a fresh context window when the lookup means reading across many files. Do not ask the user for anything you could look up.

The _decisions_ are the user's. Put each one to them and wait. This repo's `AGENTS.md` forbids guessing a design or implementation decision; a decision you were "fairly sure" about is still a question for the frontier.

## Done

The session is done when the frontier is empty: every branch of the design tree visited, nothing left silently assumed.

Then:

1. Summarise the settled decisions back to the user and ask whether you have reached a shared understanding. Do not act until they confirm.
2. On confirmation, agree a short `<effort-slug>` for the work if one is not already in use, and write the decisions to `.scratch/<effort-slug>/scope.md` using the template below. This file is what `/to-spec` reads, so a later session can pick the work up without this conversation.

<scope-template>

# Scope: <effort title>

Settled with `/set-scope` on <date>.

## Destination

One paragraph: what this work is for and what "done" looks like, in the user's terms.

## Decisions

A numbered list. Each entry is one settled decision: the question, the answer the user gave, and the reason when they gave one. Record the user's answer, not your recommendation, where the two differ.

## Out of scope

What the user explicitly ruled out, and anything deferred to a later effort.

## Open facts

Facts you could not establish and that a spec will need. Leave this section out when there are none.

</scope-template>

Do not write a spec, tickets, or code from this skill. The next step is the user's: `/to-spec`.
