---
name: to-tickets
description: "Break a spec, a plan, or the current conversation into tracer-bullet tickets, each declaring the tickets that block it, published as one markdown file per ticket in the local tracker."
disable-model-invocation: true
---

# To Tickets

Break a spec, plan, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

The tracker conventions are in `docs/agents/issue-tracker.md`; the domain docs rules are in `docs/agents/domain.md`. Read both first.

## Process

### 1. Gather context

If the user passes an effort slug or a spec path, read that spec in full, including any `## Comments`. Otherwise look for `.scratch/*/spec.md`; with exactly one spec that has no `issues/` directory yet, use it, and with several, ask which. With no spec at all, work from the conversation and say so.

### 2. Explore the codebase (optional)

If you have not already explored the code the spec touches, do so. Ticket titles and descriptions should use the project's glossary vocabulary and respect ADRs in the area you're touching.

Look for opportunities to prefactor the code to make the implementation easier. "Make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer it needs (storage, server, agent, UI, tests): vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must complete before it can start. A ticket with no blockers can start immediately.

**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a record field, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks many call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per directory, per layer), each batch its own ticket blocked by the expand, keeping the checks green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share the integration branch and all block a final integrate-and-verify ticket; green is promised only there.

### 4. Quiz the user

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: short descriptive name
- **Blocked by**: which other tickets (if any) must complete first
- **What it delivers**: the end-to-end behaviour this ticket makes work

Ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
- Should any tickets be merged or split further?

Iterate until the user approves the breakdown. Do not publish an unapproved breakdown.

### 5. Publish the tickets

Write one file per ticket under `.scratch/<effort-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers and titles it depends on. One ticket per file, never a single combined file.

Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom.

Do NOT modify the spec file.

<ticket-template>

# <NN>: <Ticket title>

**Spec:** `.scratch/<effort-slug>/spec.md`

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

**Blocked by:** the numbers and titles of the tickets that gate this one, or "None (can start immediately)".

**Status:** ready-for-agent

- [ ] Acceptance criterion 1
- [ ] Acceptance criterion 2

</ticket-template>

Avoid specific file paths or code snippets: they go stale fast. Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

Do not write code from this skill. The next step is the user's: `/implement-spec`.
