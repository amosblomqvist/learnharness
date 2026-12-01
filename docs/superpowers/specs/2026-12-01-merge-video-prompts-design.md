# One prompt file for the writer, one for the coder

Status: approved by the owner (2026-12-01). Small change.

## Intent
Owner: the video prompts are hard to edit; merge `writer.md` + `writer-short.md` and `coder.md` + `coder-short.md`.
Approach 1 (owner): one file each, with a marked shorts section that full videos don't see.

## Design
- `writer.md` ends with the whole of today's `writer-short.md`, under the heading
  **`# Shorts only: this video is a vertical short`** (replacing its `# This video is a vertical short`). Everything
  from that heading to the end of the file is for shorts only. Same for `coder.md` with `coder-short.md`.
  `writer-short.md` and `coder-short.md` are deleted.
- After the shorts content, `writer.md` also carries the shorts clarity ruling (today `SHORT_CLARITY_RULING` in
  `clarity.ts`), word for word, so every rule a short's writer reads is in the file. *(my call: its "about
  {SHORT_WORD_TARGET} words" becomes the literal "about 142 words"; the existing test that the writer's prompt states the
  current short target catches drift.)*
- One helper `promptFor(file, kind)`: a full video gets the text before the `# Shorts only:` heading; a short gets the
  whole file. `writer.ts`, `coder.ts` and `clarity.ts` use it. The clarity editor finds the shorts' narration rules and
  the clarity ruling in `writer.md` instead of the deleted file.
- What each writer, coder and clarity editor receives is **unchanged** (same text, same order), apart from the
  heading's new name.

## Approaches
1. One file with a marked shorts section (chosen). 2. One file, both kinds see everything — rejected: more text and
conflicting rules for each writer. 3. Keep two files.

## Tests (owner: minimal)
- One test: a full video's writer and coder prompts don't contain `# Shorts only:`; a short's do.
- Existing prompt tests stay green (they check the same content).
