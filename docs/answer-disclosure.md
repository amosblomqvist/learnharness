# Let learners reveal the reference answer when they are ready

**Design proposal for Explain and Recall cards.** This note describes a change in presentation, not a change to how the tutor teaches or grades.

## The moment this matters

A learner answers “Both names refer to the same list.” LearnHarness immediately prints the reference answer underneath. By the time the learner thinks “What happens if I change that list?”, the next line has already told them. The same thing happens when they revisit the card later.

## Proposed behavior

- Keep the question and the learner’s own reply visible. If a completed Explain or Recall card has a reference answer, put it behind **The Answer**, collapsed by default.
- Open or close just that card with a click, Enter, or Space. Comparing one answer should not reveal the next.
- Add **The Answer** to **Settings → Appearance → Start expanded**, alongside the existing controls from [#801](https://github.com/amosblomqvist/learnharness/pull/801). Changing the switch updates open cards immediately and sets the default for later visits. Opening one card does not change that preference.
- Leave cards without a reference answer alone. Keep quiz results, **Why**, practice solutions, tutor feedback, and exports as they are.

The answer is already part of the completed card. Revealing it needs no new model call or change to the saved response. The tutor can still mention the solution in ordinary feedback. This covers the reveal control suggested in [#237](https://github.com/amosblomqvist/learnharness/issues/237), not the separate request for hints and retries.

## Which default?

Starting closed gives learners a moment to think before seeing the solution. Starting open would preserve today’s behavior for people who prefer an immediate comparison. I favor closed, with the switch for anyone who wants answers visible right away.
