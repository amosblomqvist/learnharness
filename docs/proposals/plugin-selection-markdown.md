# Design proposal: Markdown for selected tutor text

A learner highlights **Set** `limit = 3` in the middle of a reply and clicks a
plugin action to save it. Today the action gets `Set limit = 3`. The words are
right, but the distinction between prose and code is gone. Saving a passage
from a lesson, as in [#965](https://github.com/amosblomqvist/learnharness/discussions/965),
should not require a plugin to read the whole reply or inspect the page.

## One optional field

Add `readonly markdown?: string` to [PluginSelection](../../src/core/plugins.ts).
Only a user-invoked, accepted `registerSelectionAction` **run** would receive
it. In this example the value would be `**Set**` followed by a space and
`` `limit = 3` ``. This is a proposed contract, not a shipping API.

- Keep `text`, the selector, session and page identity, and cancellation
  semantics unchanged. Do not compute or send Markdown to `visible` or
  `disabledLabel`, or run a disabled, busy or stale action.
- Reconstruct a standalone fragment from the same bounded selection before
  calling `run`. Pass a detached string, never a DOM node, range or transcript.
  The selector's UTF-16 offsets refer to normalized **rendered text**.
  Using them to slice the original Markdown can include unselected words.
- Preserve supported formatting, not the author's exact source spelling.
  Balance emphasis and code delimiters around only the selected characters.
  Keep a selected formula as one TeX expression, as in the
  [current capture logic](../../components/selection-text.ts).
- Leave out neighboring words, selector context, link targets, image sources,
  hidden content, controls and raw HTML. A selected link label is just text.
  Treat the fragment as untrusted Markdown, not HTML safe to insert.

## What happens when conversion is uncertain?

Keep rejecting invalid selections (including multiple ranges, streaming text
and selections across messages). For a valid selection with ambiguous or
disconnected content, unsupported formatting or a conversion error, omit
`markdown` entirely. Never silently return half the selection. Plugins can
store `text` as plain text, escaping it if they embed it in Markdown. This
fallback also works on older hosts.

Before shipping, test partial emphasis, code containing backticks, atomic
math, repeated phrases, Unicode and collapsed whitespace. Verify that a
partial table never pulls in unselected headers, that hidden link targets
stay out, and that rejected actions never trigger conversion.

Would this small addition be preferable to keeping selection actions
text-only and asking learners to copy and paste formatted passages manually?
