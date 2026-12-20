# Story POC: explain a concept as a narrated short film

Voice, pictures that move on the spoken word, and captions that follow it. `cache` and `sql` end with one check question. The live player and the MP4 come from the same drawing.

| Story | Style | Length |
|---|---|---|
| `cache`: why caches go stale | A tale with characters: a milk stall and a warehouse | 1:32 |
| `sql`: SQL and NoSQL, and when to use each | For engineers: one real order followed through tables, queries, a transaction, a document and partitions | 2:19 |
| `index`: what a database index is | Minimal. No drawing code: a model wrote the scenes as data and ready-made parts draw them | 1:16 |
| `engine`: how the planned story engine works | Same parts. Written by a coding agent from our own measurements | 1:32 |
| `rattle`: what Anthropic's Rattle language proves, and what it can't | Same parts. Researched and written by a coding agent with the question-first brief | 2:28 |
| `blood`: what Anomaly's Blood language makes a function admit | Same as `rattle` | 2:16 |
| `crash`: the same subject as `blood`, told as one experiment on one picture | Drawn by hand (`crash.art.js`), no ready-made parts | 2:49 |
| `blood2`: why engineers are excited about Blood | Written by the live engine from facts it was given; one sentence changed by a coding agent | 2:12 |
| `blood3`: what Blood is, and why engineers are excited | Written by the live engine from a fuller set of facts, unedited. No length limit: eight chapters with context first | 7:32 |
| `system`: how the engine works and what each part is good for | Live engine, from facts; two scenes corrected by hand | 7:32 |
| `tech`: the engine under the hood, and its speed against AI video generators | Live engine, from facts, unedited. Exported with `engine/export.mjs` | 9:36 |
| `stream`: how a story streams while it is made, against AI video, fframes, Remotion and Manim | Live engine, from facts, unedited. Sound after 61 s, MP4 51 s after the last scene | 8:52 |
| `fframes`: what fframes is, how it works inside, and how our export uses it | Live engine, from facts, unedited. Playable after 48 s, MP4 in 26 s. Its numbers are from the test before the switch | 7:50 |
| `deadlock`: how two transfers block each other | Written by the live engine alone, unedited: one stage, one guess, an answered ending | 1:38 |

```sh
node build.mjs sql          # sql-story.html
node build.mjs sql --video  # and sql-story.mp4
node build.mjs sql --sheet  # one frame per second in .build/sql/sheet, to review the story at a glance
node check.mjs index.story.json   # draws every scene without a voice, reports overlaps and text off the canvas
```

## Live engine: type a topic, watch while the rest is still being made

```sh
bash engine/setup.sh      # once: builds the voice from ~/code/pocket-reader into .build/voice (544 MB)
node engine/server.mjs    # http://127.0.0.1:8796
```

It listens on this computer only. There is no login, and every story uses the signed-in Claude account, so only put a private proxy such as `tailscale serve` in front of it.

| File | Job |
|---|---|
| `engine/server.mjs` | Runs a story: scenes are checked, voiced and sent to the page one by one. Logs the times of each story. |
| `engine/write.mjs` | The one model call (Opus, low effort, no tools): first a plan, then the scenes. Checks each scene; Sonnet rewrites a broken one, because it answers in seconds. `MODEL=sonnet` starts sooner with weaker scripts. |
| `engine/sound.mjs`, `listen.py` | Voice (PocketTTS.cpp), word times, and a listening check that speaks a scene again if words are missing. The check only uses time left before the scene is needed. |
| `engine/export.mjs` | An MP4 of a story the engine still has: `node engine/export.mjs <address>`. It reuses the sound and word times; a browser writes each frame that differs as SVG (`engine/frames.js`) and fframes draws and encodes them (`engine/film`, built once with `engine/setup-film.sh`). |
| `engine/live.js`, `ask.html`, `live.css` | The page. It survives a lost connection. When a story is complete, **Save** beside the play controls has the engine make the MP4 and downloads it. |

Measured on brick in a phone-sized Chromium, from the tap on the button, for stories of 59 to 65 seconds:

| | Sound starts | Whole story ready | Waiting while playing |
|---|---|---|---|
| Five topics in a row | 2.5 to 6.7 s | 20.5 to 23.9 s | none |
| One with scene 2 broken on purpose (`BREAK=2`) | 3.1 s | 19.0 s | none |

These runs used Sonnet and an older brief. With the current brief and Opus, five stories of 95 to 113 seconds started after 16 to 27 s, were all ready after 39 to 59 s, and never had to wait.

With the fourth brief, "What is Kubernetes for?" started after 25 s, was all ready after 123 s and is 310 s long; `blood3` took 46 s, 182 s and 450 s. No waiting in either. Telling the model to use the plan line as its place to think halved the start of broad topics.

**Scripts.** `contract.md` is the whole brief. It went through four versions:

1. What a thing is for and when not to use it. It gave small encyclopedia entries.
2. Question, obvious guess, where it breaks, the idea, a new question. Better, but every story took the same path and changed the picture in each scene.
3. One stage, a shape picked per topic (follow, experiment, grow, mystery, duel, break), at most one real guess with 3 to 6 seconds of silence, and an ending that settles the opening case. It borrows from the teaching guide in the `video-editing` skill, but not its single fixed path. At most 10 scenes, and no history: too little context for anything new.
4. Now: no limit on length. The plan lists every question a curious engineer would ask, and each is answered in a chapter with its own stage. Context comes before mechanism. A deadlock took 14 scenes, Kubernetes 21 and Blood 30.

**One stage per chapter.** Its first scene brings all the parts and lists in `hidden` what isn't there yet. Later scenes have only moves, so whatever changed stays changed. `send` moves a label along an arrow, and a change on the same mark waits until it arrives. `wait` adds the silence, with a line that runs out under the question. A scene with its own `parts` starts a new chapter; stories from the older briefs do that in every scene and still draw the same.

**Links and export.** **Save** on the page, or `node engine/export.mjs <address>`, makes the MP4; the engine makes one video at a time and keeps it until the story is dropped, so a second tap downloads it at once. An 83 s story took 2.7 s, and the phone-sized page had the file 3 s after the tap. Older stories with sound: `tech` (9:36) in 15 s and `stream` (8:52) in 13.5 s, against 57 and 51 s with the screenshots. The page address ends in the story's id, so it can be opened again or sent to someone, until the engine restarts or has made 30 newer stories. The MP4 needs `engine/setup-film.sh` once (5 to 10 minutes; new stories never need it again). The 470 s story `fframes` has 14,091 frames, 3,513 of them different, and took 26 s with sound: 2 s to write the frames as SVG, 16 s to draw and encode them, the rest waiting for the sound to be levelled. Without a graphics card the processor draws, in about the same time but with more than twice the processor work (142 s against 63 s).

Before this, eight browsers took screenshots. For the 532 s story `stream`, without sound, that cost 411 s of processor time and 52 s of waiting, against 37 s and 32 s for the first fframes version. At 60 moments of the `fframes` MP4 the pictures matched the live drawing code. `build.mjs` still photographs every frame.

Facts are not checked. For something newer than the model, send the facts under the question, up to 6,000 characters: `blood2` was made that way, and started after 44 s instead of 16 to 27 s.

## Films

| File | Job |
|---|---|
| `<name>.story.js` | Title and narration. `{name}` marks a word so a picture can move when it is spoken. |
| `<name>.art.js` | The picture, the moves tied to those marks, and the check question. |
| `<name>.story.json` | Used instead of the two files above: scenes as data, in the format of `contract.md`. |
| `contract.md` | The instructions a model gets to write such a story. |
| `parts.js`, `parts.css` | The eight parts: table, code, flow, steps, bars, pair, count (a number and a grid drawn to scale) and tree (a search from the top down). What the voice is explaining fills with the accent and the rest goes grey. Table rows the story never points at are grey bars, not text. |
| `icons.js` | 28 Lucide icons a flow or a pair can use. |
| `stage.js` | Motion and captions at any moment. Used by films and the live engine. |
| `player.js`, `player.html` | Film player. `render(t)` draws any moment, for playback and for film frames. |
| `voice.py` | Pocket TTS, voice `michael`. |
| `speech.mjs` | Marks in the narration, and the time of each word. |
| `build.mjs` | Voice, word times, page, film. |
| `check.mjs` | Layout check for any number of data stories. |

The SQL, its results and its error text in `sql` come from a run in PostgreSQL 19 (PGlite). The on-screen error is shortened. The MongoDB and Cassandra behaviour was checked in their documentation, not run.

`rattle` follows Anthropic's README, guide and threat model (commit 3237c149) and the write-up of the three parser bugs. Its arithmetic was run in Rust 1.100. Rattle itself was not built or run. `a / 2 + b / 2` is the `average` in `compiler/proving/proof-terms/tests/examples/claims`; the contract and the sort example are ours.

`blood` follows blood-lang.org, the README of `anomalyco/blood` and the Blood source in `anomalyco/thorn`, `casket` and `bpack`, read on 2026-12-20. The compiler was not public, so nothing about the language itself was tested. `send` and `store` and the fingerprints are ours. The 280 and 201 ms are medians of 13 runs of `fn ` over 57,855 files on a Ryzen 5 4650GE, ripgrep 15.2.0 against bgrep 0.1.7, with identical output.

`blood2` and `blood3` use the same facts as `blood` and `crash`, with the site read again on 2026-12-20: the compiler was still not out. The functions and the edit in it are invented.

`crash` is a test of another script shape: one stage that never changes, a run you watch, one long silence to guess in, and no closing question. What each crash leaves behind comes from `node crash.sim.mjs`, a worst-case model where unflushed writes are lost. It is not Blood running. Why people are excited comes from posts on X read on 2026-12-20, above all [this one](https://x.com/harsh_ps2003/status/2133261003047526641) by a reader of the team's code; the 32 ms is the team's own number.

`index` is the model's text, unedited. Run in PostgreSQL 19 (PGlite) with a million rows, the lookup read 9,346 pages without the index and 4 with it; the story says 10,000 and 4. `lower(email)` did force a full scan. For the query matching half the rows, the story says a full scan is usually cheaper: PostgreSQL rated the two almost equal and still used the city index.

**Transcribe the film before you trust it.** The voice can drop a short sentence: it swallowed "Orders." in `sql`, and the word timing did not report it. A speech-to-text pass found it.

**Runs only on brick for now.** Word times come from the aligner inside T3 Code's local speech files. A real feature needs its own copy.

**Not answered yet:** whether people learn from a story a model wrote alone. `cache` and `sql` were corrected by a coding agent looking at frames; `index` was not, but nothing checks its facts automatically. Nothing is connected to LearnHarness.
