# Scripts teach the 3Blue1Brown way, sequenced simple to complex

Status: approved by the owner (2026-12-01).

## Intent

Owner: the narration is still hard to follow — "how it's explained doesn't make sense". The writer should teach the
way 3Blue1Brown does (the owner's guide, below) and full videos should follow Elaboration Theory
(instructionaldesign.org/theories/elaboration-theory): an epitome first, then elaborations simple to complex, with
summary and synthesis along the way.

## Decided by the owner

- The owner's 3Blue1Brown guide **replaces** the old teaching rules, for shorts and full videos; the clarity editor checks
  against it. Format mechanics stay (segments, cues, word counts, the Python check).
- **Keep the "If you do X, you get Y" chain** in shorts, as today: a tool wherever it sounds natural.
- Tone: **"Calm and curious, never flat: talk to the viewer, use contractions, and let the idea carry the energy. No
  hype or jokes for their own sake."**
- Notation: shorts say the *term* aloud once the idea is clear; notation only on screen. Full videos may say a symbol
  aloud only after its meaning has been explained in words.
- Elaboration Theory, **mapped onto today's two parts** (no code or format change): the Concepts part = the epitome then
  the elaborations; the Worked example part = the fullest elaboration, worked end to end, ending in the synthesis.

## Approaches considered

1. **The guide replaces the teaching rules (chosen, keeping the chain).**
2. Add the guide on top of the old rules — rejected: the old rules contradict it.
3. Rewrite the writer prompts from scratch — rejected: biggest change, risks the format the code relies on.

For the structure: map onto today's parts (chosen) vs. new first-class epitome/elaboration parts (code changes to the
script format, checks, review outline, time split) — rejected.

## The new text

### `writer.md` — the TOP RULE (replaces the "Explain it like a normal person…" bullet and its sub-bullets)

- **Teach it the way 3Blue1Brown does (TOP RULE, owner).** Above everything else, the script must make sense on first
  hearing to someone with no background.
  - Start with a question or puzzle, not a definition. Make the viewer want the answer before giving it.
  - Build intuition first, formalism last. Show what's happening with a concrete example, then introduce the notation or
    term as a name for something the viewer already understands. Shorts: say the term aloud; notation stays on screen,
    never read aloud. Full videos: say a symbol only after its meaning has been explained in words.
  - Use one specific, small example (one number, one shape, one knob) and work it through fully before generalizing.
  - Think visually. Describe ideas in terms of what you'd see moving on screen: things sliding, stretching, rotating,
    accumulating.
  - Let the viewer feel like they could have discovered it. Pose the natural next question ("but how far should we
    step?") and answer it, so each idea seems inevitable rather than handed down. Every sentence follows from the one
    before.
  - Name the confusing part out loud. Acknowledge where people usually get stuck and address it directly.
  - Calm and curious, never flat: talk to the viewer, use contractions, and let the idea carry the energy. No hype or
    jokes for their own sake.
  - Precise language. Don't simplify into something false; if a detail is being skipped, say so briefly.
  - Say only the numbers the viewer needs to follow the example, each with what it means the moment it appears.
  - End by connecting back to the bigger picture: why this matters, or how the simple case scales up.
  - Read it aloud before TTS: would a friend with no background follow every sentence on first hearing? If a line needs
    the picture or a re-listen to make sense, rewrite it.

Removed with the old bullet: the story recipe ("set up the situation → give the facts → show the obvious choice → show
the better one → then name the method"), "every number is said with what it means" (now "only the numbers the viewer
needs"), "keep it interesting through the story, not tricks" (now the tone line), and its list of past failures (which
called the "If you…, you get…" formula stiff — the owner keeps the chain).

### `writer.md` — Video Structure (replaces "Concepts First, Then a Worked Example")

## Video Structure: Simple to Complex (MANDATORY)

Every full video is sequenced simple to complex (Elaboration Theory) and keeps two parts, in this order. Shorts do the
same in miniature: the smallest case, then "If you do X, you get Y" steps up to the named idea (see Quick Mode).
`plan_<project>.md` shows the two parts as separately headed sections.

1. **Concept part: the epitome, then the elaborations.**
   - **Epitome first.** Open with a question, then show the whole idea in its simplest complete form, worked on one small
     concrete case: a working version of the idea, not an overview or a definition.
   - **Elaborations, simple to complex.** Each later scene adds one layer: a harder case, an extra condition, the general
     rule. Teach anything the viewer needs first just before it's needed. Each layer is shown concretely first, then
     generalized and named.
   - **Summary and synthesis.** End each scene by saying how this version relates to the earlier ones.
   - **Analogies** only where they help and don't need translating back.
2. **Example part: the fullest version.** Opens with a clear transition ("Now let's put it all together on a real
   case."). Works the most complete version end to end, then closes with the synthesis: the full picture, and how the
   simple case scales up. Examples must be clean: *(the four existing sub-bullets stay word for word: small numbers
   checked in Python, the setup stays on screen, one step per beat, the answer boxed then one sentence tying it back)*.

### Short and coder prompts

- `writer-short.md` and `coder-short.md`: "Follow the Step 3 TOP RULE: talk like a person explaining to a friend, and
  explain every number with its meaning." → "Follow the Step 3 TOP RULE: teach it the way 3Blue1Brown does, and say only
  the numbers the viewer needs, each with its meaning."
- Everything else in the short prompts stays (smallest case first, the chain, clarity over math, the term named last).

### Code (wording and anchors only)

- `writer.ts` and `clarity.ts` find the TOP RULE by its first words: the anchor becomes
  `- **Teach it the way 3Blue1Brown does`.
- `writer.ts` closing heading: "# Most important: plain, clear English … clear to a friend with no background" →
  "# Most important: it makes sense on first hearing" with "Above every other rule here, the narration must make sense
  to a viewer with no background on first hearing, taught the way the rule below says. A clarity editor will read it
  aloud before anything is recorded and send back every sentence that breaks it." *(my call)*
- `writer.ts` time split line: "2 motivation → 5 concepts → 4 worked example → 1 wrap" → "2 opening question → 5
  epitome and elaborations → 4 fullest worked case → 1 synthesis" (same minutes from `allocation`). *(my call)*
- `writer.ts` short line "never more than 160" → `never more than ${SHORT_MAX_WORDS}` (147). A leftover from the 150 WPM
  change that tells the writer the wrong cap.
- `clarity.ts`, the editor's list of what to report, adds: "a definition or formula before a concrete case; a jump to a
  harder case without the simpler one first; a scene that doesn't connect back to what came before". *(my call)*

## Non-goals

- The owner's `~/.claude/skills/notes-to-video` skill is not edited (the app's prompts are edited directly, as before).
- No change to the script format, the checks, the review screen or the coder's rules beyond the one TOP RULE line.

## Tests (owner: minimal)

- Update the three assertions that look for the old TOP RULE heading to the new one.
- One assertion that a short's writer prompt states the 147-word cap.
