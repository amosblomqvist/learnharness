# The knowledge graph follows the lesson plan

Status: approved by the owner (2026-11-30). Small change.

## Intent
Learners couldn't tell when anything was added to the knowledge graph: updates fired after ~4,096 hidden tokens of
teacher prose. Tie updates to the lesson's plan map instead, so the graph grows step by step with what the learner has
shown they understand, and show that progress plainly.

## Decided by the owner
- **Every lesson has a plan map.** After the quick check, the teacher must create the plan (`plan_init`) before teaching;
  the server refuses teaching messages (`send_to_user` and teaching tools) in a teach-phase session with no plan.
- **A plan step is added when its check is passed:** when the learner answers a check question tied to that step's
  `nodeId` correctly, the teacher prose for that step is extracted into the graph (background job, same
  extractor → auditor → merge pipeline).
- **Teaching not belonging to a passed step is added when the lesson ends.**
- **The ring** in the lesson's top bar: `(◔) {n} of {total} in your graph`; clicking lists the plan's steps —
  `✓` for steps in the graph, `○` with `pass its check to add` for the rest — and an `Open graph` button.
- The "Every 4096 tokens" rule and its setting are removed. Imports still add immediately; practice never adds.
- Accepted shift: the graph now reflects what the learner has shown they understand, not every idea taught.

## My calls (approved with the design)
- **Lesson end** = the plan's goal (sink) step is passed, or the learner starts a different lesson or practice.
- While an update runs the ring's label reads `Adding to your graph…`.

## Left to the builder
- How teacher prose is attributed to a step (e.g. messages between a step's first teaching and its passed check, or
  the teacher tagging prose with the step's slug) — choose the simplest reliable rule and document it.
- Migration: existing coverage ledgers stay valid (already-extracted messages aren't re-extracted).
- Tests: minimal (owner) — one per behavior.
