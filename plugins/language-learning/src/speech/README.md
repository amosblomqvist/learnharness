# Text-to-speech

The speech part of Language Learning, for **listening questions** and **dialogue questions**. The agent
poses a question that the learner can only answer by hearing synthesized speech. It works
for any language the selected voice model speaks. The spoken text stays hidden until the
learner answers; then it appears as a transcript with replay.

- A **listening question**: one voice says something, and the learner answers one
  question about it.
- A **dialogue question**: 2 or 3 speakers talk to each other. The learner overhears the
  conversation and answers 1–4 questions about what the speakers mean to each other.

Speech comes from **ElevenLabs** with your own API key. The provider sits behind a
small interface so others can be added later.

## Core plugin and setup

Language Learning is a Core plugin, off until you enable it in **Settings → Core plugins**. Then press **Language Learning** in the sidebar: it asks for your languages, then for your API key and a listening voice. Everything can be changed later on the plugin's settings page, which has:

1. **Provider**: ElevenLabs (the only provider in this version).
2. **API key**: open the row, paste an ElevenLabs API key and press **Save**. Only a
   format check runs on save; the key is not tested against ElevenLabs. A restricted key
   needs "Text to Speech" and "Models: Read". The voice lists also need "Voices: Read";
   everything else works without it. **Delete** removes the key.

Then come two parts that share the key.

**Listening questions**

3. **Model**: loaded live from your account (`GET /v1/models`), limited to models that
   can do text-to-speech without alpha access. The first choice defaults to
   `eleven_flash_v2_5` when your account lists it, otherwise the first model listed. A
   chosen model is never replaced automatically: if it later disappears from your
   account's list, it stays selected and the settings page warns you.
4. **Voice**: choose one of your ElevenLabs voices (`GET /v2/voices`, including the
   default voices, up to 300), or paste a Voice ID. A voice is listed by its name, without
   any description that follows a dash in it, and under that its gender, age and accent. A pasted ID is checked with
   `GET /v1/voices/{id}` and shown by name. Without "Voices: Read" the list is
   unavailable and a pasted ID is saved as it is. One voice speaks every listening
   question. No voice ships with the plugin.

**Dialogue questions**

5. **Model**: an Eleven v3 or v4 model from the same live list (model IDs starting with
   `eleven_v4` or `eleven_v3`). The first choice defaults to `eleven_v4`, otherwise v3.
   ElevenLabs voices dialogues only with these models. Conversational variants such as
   `eleven_v3_conversational` are left out, because the dialogue endpoint rejects them.
6. **Voices**: 2 or 3 voices, chosen from your voices or pasted as Voice IDs. ElevenLabs
   allows up to 10, but more than 3 voices is hard to follow. To use a Voice Library
   voice, paste its Voice ID; free ElevenLabs plans can't use Voice Library voices
   through the API. The agent picks which voice plays each role, using the voices'
   labels (gender, age, accent).
7. **Show questions**: **From the start** (default) or **After the first full playback**.
8. **Pause between lines**: 0–1.5 seconds of silence added between lines (default 0.4),
   on top of the speakers' own short pause. 0 keeps ElevenLabs' timing. It applies the
   next time a dialogue's audio loads.
9. **Show who's speaking**: on by default. While a dialogue plays, small moving bars mark
   the speaker who is talking, and the line that is playing is highlighted. Turn it off to
   show the plain list of speakers.

**Reset to defaults** restores the models, voices (also the voice per language) and
dialogue choices. It keeps the key.

Each kind of question is ready on its own:

- Listening questions need an API key, a voice and a loaded model.
- Dialogue questions need an API key, an Eleven v3 or v4 model and at least 2 voices.

Both question types and their instructions are offered only in the language sessions:
the lesson and practice kinds of each language listed in the repository settings. Native
sessions never get them. When the languages list changes, they follow it. With no
languages listed, they are offered nowhere.

Only a ready kind's instructions reach the agent, and only then are new questions of that
kind accepted. Changes apply from the next turn. Both question types stay registered
while the plugin is enabled and a language is listed, so a question that is already pending can always be
answered, even after speech stops being ready for it or the app restarts: cached audio
still plays, and otherwise **Continue another way** is available. While a kind is not
ready the agent can still see its two tool names, but any call is refused with a message
telling it to assess the goal another way.

Writable plugin files live under `<learning data>/core-plugin-data/language-learning/`:

| File | Contents |
| --- | --- |
| `settings.json` | Provider; the listening voice and model; the dialogue model, voices, "Show questions", pause between lines and "Show who's speaking"; an optional voice per language (`languageVoices`); snapshots of both selected models' name, text limit and languages. A v0.1.0 file loads unchanged, and a file without `languageVoices` has no language voices. |
| `credentials.json` | API keys per provider, owner-only (`0600`) on macOS and Linux, written atomically |
| `cache/speech/` | Generated audio (see below) |

Both files are read again at each use. While one cannot be read, speech runs on what
was last read from it (the defaults, if it was unreadable at startup), the settings page
names the file, and nothing is saved over it: fix or move it. A file that is moved away
counts as absent. Any change of the saved key, made here or in the file, forgets the
model and voice lists the old key saw.

### Why the key lives in the plugin

The plugin API gives backends no access to host credentials, so the key cannot sit in
**Settings → Providers**. The plugin stores it in its own data folder and never returns
it to the browser: the settings page only learns whether a key is saved, with its last four
characters and its length, as the app shows its own keys. The key is not
in `auth.json`/`LH_AUTH_FILE` and isn't covered by host credential tooling. Disabling the
plugin keeps the key; use **Delete** to remove it.

## Learner experience

- A listening question shows a player below the question, both when open and after answering.
  A square, outlined **Play** button sits beside the waveform at the same height,
  with the time directly below its left edge.
  Play becomes **Pause** while playing, then **Resume**. The waveform fills the available
  width with thin bars, even in a narrow panel. An empty waveform keeps its space before
  audio arrives. The **1× | Slower** switch sits at the end of the time row; in a
  player too narrow for that, **Regenerate audio** and the switch move below it. Slower is
  0.75×. Both speeds use the same recording with pitch preservation, and switching takes
  effect at once, also mid-play. Every question starts at 1× until the learner has chosen
  a speed. The waveform is drawn from the decoded clip; where the browser can't decode it
  a plain progress line stands in. Before the first full listen, click
  the waveform while playing or paused to jump within the part already heard. After a
  full listen (or when replaying an answered card), click anywhere in the clip.
  Single-line replay remains separate.
- An open question asks for its clip once the learner has the card open (a card that is collapsed, or waiting for its
  reveal, asks for nothing), once per question
  (a remount plays the same clip). The four most recently shown open cards keep their
  clip; a card whose clip was let go asks again when it shows, and the speech cache
  answers without a new generation. An answer lets the clip go, and a new **Pause between
  lines** lets every kept dialogue clip go. If that early request fails, nothing is shown:
  **Play** asks again, and only tries started by the learner count as failures. An
  answered card checks for a saved clip once when it nears the visible area (immediately
  if the browser cannot observe visibility). The empty waveform stays in place until the
  clip can be decoded. The preview only draws the waveform and duration, without
  generating speech or keeping the clip loaded. Press **Play** at any time to ask for
  audio with the current settings, including the current dialogue pause. The preview
  stays visible while the playable clip's waveform is drawn. If you click the preview
  before **Play**, playback starts there only if the playable audio matches the
  preview; otherwise it starts at the beginning.
- The status shares the **Regenerate audio** slot, between the time and speed switch.
  A slow load may show **Preparing audio…** there; if the preview found saved audio,
  Play shows its waiting state without that message. Errors can wrap. After two failed
  plays, **Continue another way** is offered while playing still fails, also after a new take fails.
  Open cards keep a separate reserved line for the Submit reminder. Answered cards, submitted drills and the word
  page use the same transport without the reminder. Dictogloss uses it without speed,
  seeking or Regenerate. Lesson summary rows and individual dialogue lines keep the small
  **Play** and **Slower** buttons, with no waveform or time.
- The answer is single-answer multiple choice or free recall, chosen by the agent.
  Options are shuffled per question.
- **Submit** unlocks only after one **full playback**: one play from start to end at
  any speed. Pausing, resuming, replaying an already heard part and switching speed
  mid-play still count; you cannot skip any unheard part. If playback stops before
  the first full listen (for example, because another card starts playing), the next
  **Play** starts from the beginning. Replay is unlimited, and an earlier full playback
  still counts. `playbackRates` lists every speed a
  whole playback ran at: the speed it started at, and a speed switched to while it played
  (or chosen while paused and then resumed).
- If audio fails, use **Retry**. After two failures, **Continue another way** lets the
  learner submit without listening. The agent then assesses the goal another way and
  leaves listening **unassessed**; it is never a wrong answer. A later successful
  playback undoes this choice.
- **Regenerate audio**: speech models are non-deterministic, so each take of the same text
  sounds a little different, and now and then one comes out wrong. **Regenerate audio**
  is available before the first Play, unless you chose **Continue another way**. The
  button's slot shows progress while a take is made, then the action returns. A reopened
  card joins an outstanding request rather than asking for another clip. The word tile
  and word panel share outstanding requests for the same speech identity. At the backend,
  Play uses a saved clip if it finds one; on a miss it waits for an overlapping new take,
  or for an ordinary generation already in progress, rather than buying another generation.
  Regenerate asks ElevenLabs for a new
  take of the same spoken text and replaces the saved clip, so later replays use the new
  one. It doesn't play by itself; press **Play**. On a pending question, Submit locks again
  once the new take is ready, and unlocks after one full playback of it. In a dialogue,
  single-line replay stays available, and questions set to show after playback stay
  visible. If a new take fails, its error shows and nothing else changes: **Play** still
  plays the saved clip, and the failure doesn't count toward **Continue another way**.
  Regenerate is also
  offered in the answered card's replay. Each new take uses ElevenLabs credits, and there is
  no confirmation or limit. The agent is not told.
- Free recall has an **I don't know** button beside **Submit**. Tab skips it on the way out of the box;
  once it is pressed, Tab goes from it to the player. Use Down with the caret at the end of the box and
  nothing selected to reach it, and Up to return while the box is unlocked. Space toggles the press.
  Pressing it locks the box; pressing it again brings the typed text back. The press also waits for one
  full playback. The agent receives `dontKnow`, a genuine gap and never a wrong answer, and the
  repository records it as "does not know" for the items in `payload.target`.
- Multiple choice uses the app's option rows and **Confidence** slider. Up/Down moves between options;
  Left/Right changes Confidence for the focused question. Tab leaves the option list without stopping on
  the slider; it still reaches other questions and audio controls. Free recall has no Confidence slider.
  Once the audio is unavailable the slider is grayed out and no confidence is sent.
- Single-select lists with at most 26 options show letters in their shuffled order. The tutor sees the
  map to its original options, one map per choice question in a dialogue. Answered cards saved before
  the map was recorded keep their shuffled order but show no letters.
- After answering, multiple choice shows correct/incorrect, ✓/✗ marks, Confidence, and a **Why** section
  if the tutor gave an explanation. Free recall shows the app's **Your answer** block or muted skip line
  and an **Answer** section with the tutor's committed answer. Both sections follow the app's Why setting
  and shortcut and sit in the footer, below **Your thinking**. The transcript follows
  the learner's answer and precedes Confidence, when there is one. If audio was unavailable,
  the player stays in place but no answer is shown.

### Dialogue questions

- The card shows the scene (the visible question) and the speakers by role, such as
  **Friend 1 · Friend 2 · Waiter**, above the same player. It never shows
  the lines. The whole dialogue gets the same player.
- **Submit** unlocks only after one full playback of the whole dialogue, with the same
  rules as above.
- After that first full playback, each line gets its own **Play** and **Slower** (0.75×) buttons,
  labeled only with the line number and the speaker's role. Playing a single line never
  counts as a full playback.
- With **Show who's speaking** on, each speaker's name has a thin underline in their own
  colour. While the whole dialogue or a single line plays, small bars move next to the
  speaker who is talking, and that line is highlighted in the line list. The mark stays
  on the last speaker during the pause between lines. On **Pause** it dims and stops
  moving; at the end it clears. No speaker is marked while a line plays
  that has no usable timing from ElevenLabs. With reduced motion turned on in your
  system, the bars stand still. The same row and marks appear during replay on the answered card.
- The 1–4 questions are shown from the start, or after the first full playback when
  **Show questions** says so. Each is multiple choice or free recall; they are submitted
  together. Each free recall question keeps its own **I don't know** button under its box; multiple choice has none.
- After answering, each **Why** or **Answer** section stays with its own question. Free recall shows **Your answer**
  or the muted skip line just above its **Answer**. The header shows how many multiple
  choice questions were right, such as **2 of 3 correct**. The transcript follows the questions
  and lists each line with its speaker, with audio tags such as `[sarcastic]` styled apart from the words.
  Whole-dialogue and single-line replay stay just below the speaker row.

### Read aloud

Select tutor text in a teaching or practice session, then press **Read aloud** in the
selection toolbar. The plugin speaks the selection with the listening voice and model, at
normal speed.

- No language is sent. ElevenLabs works out the language from the text, so mixed text
  such as "你好 means hello" can be read. Code and math are read as written.
- A selection longer than the model accepts shows **Shorten selection** instead, and the
  button is disabled. Spaces and line breaks count as the backend counts them: runs
  become one space, and the ends are trimmed.
- If listening questions are not ready yet, the button opens Text-to-speech settings. This
  happens even when the selection is too long.
- **Stop reading** in the session top bar stops it. It also cancels a read that is still
  loading, so that read never plays. The button only appears while a read is loading or
  playing.
- Only one clip plays at a time. A new read stops the one before. Playing a question's
  audio also stops a read, and a read stops a question's audio.
- Read-aloud clips use the same cache as question audio. A clip is kept apart from
  question clips of the same text.
- If the audio can't be made, the error shows in Text-to-speech settings.

**Dictation:** plugins cannot see whether dictation is active, so audio does not pause
on its own. Pause the audio before you dictate.

Concealing the spoken text is ordinary interface behavior, not exam security: the tool
arguments and audio requests remain visible in browser developer tools.

## Limits

| Limit | Value |
| --- | --- |
| Spoken text | The selected model's `maximum_text_length_per_request` (for example 40,000 characters on Flash v2.5) |
| Dialogue | 2–3 speakers, 1–4 questions, all lines together at most 2,000 characters (or the model's limit if lower), voiced in one request |
| Generated audio | 2 MiB plus 1 MiB per 1,000 characters |
| Generation time | 30 s plus 20 s per 1,000 characters |
| Concurrent generations | 2 across listening and dialogue audio (identical requests share one generation) |
| Disk cache | 256 MiB, least recently used clips removed first; dialogue clips are cached with their line timings |

There are no automatic retries, because a failed request may already have been billed. Disabling
the plugin cancels a generation that is still running.

Cached clips that can't be read at startup (locked or no permission) stay on disk and don't
count toward the 256 MiB until they can be read again. While one stays unreadable, playing
it shows the cache warning and generates the audio again.

## Privacy and cost

An open listening question, an open dialogue question, an open drill that plays audio and an open dictogloss ask for
their audio once the card is open, not while it is collapsed or waiting for its reveal (a dictogloss only while a listen is left and its text is not shown). Answered listening and dialogue cards, submitted drills and the word page near the visible area look for already saved audio to draw their waveform. That lookup does not call ElevenLabs, change the cache, or show an error on a miss.
Otherwise audio is asked for when the learner presses a button: **Play** on an answered card, a dialogue line,
a lesson summary row or the word page, **Play all** in a correction scene, **Regenerate audio**, or **Read aloud**.
The spoken text, voice, model and, where it applies, language are sent to ElevenLabs when that exact audio is not
already cached. **Regenerate audio** skips the cache. Read aloud sends no language, and nor does a model that takes
no language code, such as Multilingual v2. Most spoken text is the tutor's, but your own words are
sent too when their audio is asked for: a sentence of yours played on the word page, and in a correction scene your
line, which goes with the scene's lines, and your reply. **Read aloud** sends the text you selected. A
dialogue is sent as one request with all its lines and voices
(`POST /v1/text-to-dialogue/with-timestamps`).
Cached audio plays without a key or network connection. Generation uses your ElevenLabs
quota, and so can **Regenerate audio**, which skips the cache.

## Question contract

Both question types carry a required `target` in their payload. It has the same shape and
check as `payload.target` in the repository's own questions: each entry is
a saved item's `{id}` or a word's `{form}`, or the list is `[]`. An unknown id or a form
with a placeholder sends the call back to the agent. The repository reads this `target`
when it extracts the chat.

The plugin contributes `listening_probe` to the **prober** and `listening_question` to
the **teacher** (contract version 1, thinking shown). Practice drills are the repository's
`drill` tool, which uses this player for its hear forms. Besides the host's common fields, the payload is:

```ts
{
  target: ({ id: number } | { form: string })[]; // the items it tests, or []
  audio: { text: string; language: string }; // ISO 639-1, optional region (pt-BR)
  format: "choice" | "recall";
  options?: { label: string; value?: string }[]; // choice only, 2 or more
  explanation?: string;                          // choice only, shown as Why
  correctAnswer: string; // choice: the option's value (or label); recall: full answer
}
```

The language tag is saved as written and labels the transcript. ElevenLabs receives its
base code (`pt` for `pt-BR`), which also keys the cache.

Validation rejects spoken text longer than the model accepts, a language whose base code
the model does not list, mismatched options, and options/explanation on recall.

Saved answers are `{status: "answered", choice | text | dontKnow: true, playbackRates}` or
`{status: "audio_unavailable"}`. `dontKnow` is for recall only. `playbackRates` lists the speeds at which playback
started. Grading returns observations: `modality: "listening"`, `correct` for choice,
`playbackRates`, `slowPlaybackUsed`, `dontKnow: true` for an "I don't know" press, or
`outcome: "audio_unavailable"` with `assessment: "unassessed"`. Free recall is judged by
the teacher. A choice answer also
saves `confidence`, the slider's value (0, 30, 50, 70, 90 or 100). The agent's instructions say
how to read it.

### Saved playback

A question or practice problem with audio keeps its speed switch and the speeds it was heard at,
so a reload doesn't turn a slowed answer into an unaided one. Each has one file per session,
`playback/<chatId>.<questionId>.json` in the plugin's data folder:
`{version: 1, chatId, speed, rates, lineReplays}`. New questions start at 1×. The full-playback
gate is not saved: after a reload, an open question needs one more full playback. A file that
can't be read is left unchanged. Deleting a session with its traces deletes its files.

### Dialogue question contract

The plugin contributes `dialogue_probe` to the **prober** and `dialogue_question` to the
**teacher** (type `listening-dialogue`, contract version 1, thinking shown). The visible
question sets the scene. The payload is:

```ts
{
  target: ({ id: number } | { form: string })[];      // the items it tests, or []
  language: string;                                   // one language for every line
  speakers: { role: string; voiceId: string }[];      // 2–3; unique roles and voices
  lines: { speaker: string; text: string }[];         // 2+; speaker is a role; audio tags allowed
  questions: (                                        // 1–4
    | { format: "choice"; prompt: string; options: { label: string; value?: string }[]; explanation?: string; correctAnswer: string }
    | { format: "recall"; prompt: string; correctAnswer: string }
  )[];
}
```

Each speaker's Voice ID is saved in the question, so an old card keeps its voices after
the dialogue voices change. Validation rejects duplicate roles or voices, voices that
aren't current dialogue voices, lines by unknown speakers, speakers without lines, lines
with only audio tags and no words, more than 64 lines, a dialogue over the length limit,
a language the dialogue model does not list, and the same option mistakes as listening
questions.

ElevenLabs returns where each line starts and ends. It places each boundary where the next
speaker starts, so the silence between turns counts as part of the earlier line, and the
boundary can fall on the next speaker's first sound. When a dialogue's audio loads, the
browser therefore finds the real quiet moment at each boundary, cuts there and inserts
the **Pause between lines**. The clip then plays as WAV. Single lines start and end inside
silence, so replaying a line never plays the start of the next one. If the browser can't
decode the audio, the original clip and timings are used. If ElevenLabs gives no usable
timing for a line, the dialogue still plays and counts as usual; only that line can't be
replayed on its own.

Saved answers are `{status: "answered", answers, playback}` with one `{choice, confidence}`,
`{text}` or `{dontKnow: true}` per question and `playback: {playbackRates, lineReplays}`, or
`{status: "audio_unavailable"}`. `lineReplays` lists the lines played on their own, by
1-based number, with a count and the speeds used. Grading returns
`modality: "listening"`, `kind: "dialogue"`, a result per question (`correct` for
choice, `dontKnow: true` for a recall question the learner did not know), `playbackRates`, `slowPlaybackUsed` and `lineReplays`, or
`outcome: "audio_unavailable"` with `assessment: "unassessed"`.

## Where the code is

Paths are under `src/speech/`.

- `backend.ts`: what the part registers: the listening and dialogue question types, their instructions, and the handlers the browser calls (status, key, settings, models, voices, `synthesize`, `synthesize-dialogue`).
- `engine/`: the speech service behind the backend: the provider seam (`provider.ts`), ElevenLabs (`elevenlabs.ts`), the audio cache (`cache.ts`), limits and errors (`limits.ts`), and the service that joins them (`service.ts`).
- `contract.ts` and `dialogue-contract.ts`: the listening and dialogue question contracts.
- `settings-store.ts`, `settings-shape.ts` and `settings-view.ts`: the saved settings, the constants both sides share, and the settings section.
- `main.ts`: the browser side. It registers the cards and Read aloud, and hands the word page its sound.
- The cards: `views.ts` and `editor.ts` (listening), `dialogue-views.ts` and `dialogue-editor.ts`, `drill-editor.ts`, `dictogloss-card.ts`, with `dont-know.ts` and `dom.ts`.
- The player: `player.ts` plays; `practice-audio.ts` is the cards' gated player; `audio-control.ts` wires the control from `audio-control-state.ts`, `audio-control-parts.ts` and `waveform-view.ts`; `waveform.ts` draws the bars; `playback-state.ts` holds what each card has played; `dialogue-audio.ts` spaces a dialogue's lines; `bridge-audio.ts` reads the backend's audio reply.
- `read-aloud.ts`: the **Read aloud** action.

## Development

```sh
npm run sdk && npm ci   # or npm run plugins:setup from the repository root
npm test
npm run typecheck
npm run build           # writes dist/
```

Tests use fake providers; no key or network is needed.
