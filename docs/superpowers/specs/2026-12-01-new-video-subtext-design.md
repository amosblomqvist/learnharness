# New video page: remove the subtext

Status: approved by the owner (2026-12-01). Small change.

## Intent
Owner: the New video page should be redesigned; first step, "the subtext should be removed" → "All of them".

## Removed (components/videos/create-form.tsx)
- "A lesson, fields or claims, or your notes" beside **From**.
- "Started from {lesson}, so it's filled in." under the sources.
- Full video: "~{n} min: motivation → concepts → worked example → wrap. About {n} words." and
  "1080p at 30 fps, captions burned in, .srt alongside."
- Short: the grey box "About a minute, vertical (1080×1920 at 30 fps)…".
- "Optional: otherwise the most exam-relevant one" beside **Concept**.
- The line under the review toggle (both versions).
- The time estimate beside the button.

## Kept
Labels (From, Length, Concept, Voice), the toggle text, the "Add notes, slides or a paper…" button, field
placeholders, setup warnings, errors. Layout, order and behavior are unchanged.

## Approaches
One sensible way: delete the lines and the code that only fed them. No setting to toggle them (nobody asked).

## Left to the builder
Removing what becomes unused (the `from` state, `allocation`, the button's `hint` prop). Tests: none needed
(owner: minimal tests; no test reads these strings).
