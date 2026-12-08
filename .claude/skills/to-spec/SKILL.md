---
name: to-spec
description: "Turn the settled scope and the current conversation into a spec and publish it to the local tracker: no interview, just synthesis of what has already been decided."
disable-model-invocation: true
---

This skill takes the settled scope, the current conversation context and your understanding of the codebase, and produces a spec. Do NOT interview the user; just synthesize what is already decided.

The tracker conventions are in `docs/agents/issue-tracker.md`; the domain docs rules are in `docs/agents/domain.md`. Read both first.

## Process

1. Find the effort. If the user passes an effort slug or a path, use it. Otherwise look for `.scratch/*/scope.md`; with exactly one effort that has a scope and no spec, use that one, and with several, ask which.

2. Read `.scratch/<effort-slug>/scope.md` in full. It is the record of what `/set-scope` settled and it outranks your memory of the conversation. If there is no scope file, tell the user and ask whether to run `/set-scope` first or to write the spec from the conversation alone.

3. Explore the repo to understand the current state of the code the spec touches, if you haven't already. Use the project's glossary vocabulary throughout the spec and respect any ADRs in the area you're touching (see `docs/agents/domain.md`).

4. Sketch out the seams at which the work will be tested. Existing seams are preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better; the ideal number is one. In this repo the usual seams are the framework-free handlers and services driven by injected engines, ports and fake transports (see "Verification starting points" in `docs/architecture.md`).

   Check with the user that these seams match their expectations.

5. If the scope leaves a decision open that the spec cannot be written without, stop and ask the user. Do not fill the gap yourself.

6. Write the spec using the template below and publish it to `.scratch/<effort-slug>/spec.md` with a `Status: ready-for-agent` line under the title.

<spec-template>

# Spec: <effort title>

Status: ready-for-agent

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, numbered list of user stories. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a learner, I want a turn that was interrupted by a crash to resume from what was already generated, so that I do not pay for the same explanation twice
</user-story-example>

This list of user stories should be extremely extensive and cover all aspects of the work.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built or modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Do NOT include specific file paths or code snippets. They may end up being outdated very quickly.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- The seams agreed with the user in step 4
- Which modules will be tested
- Prior art for the tests (similar tests already in `tests/`)

## Out of Scope

A description of the things that are out of scope for this spec.

## Further Notes

Any further notes about the work.

</spec-template>

Do not write tickets or code from this skill. The next step is the user's: `/to-tickets`.
