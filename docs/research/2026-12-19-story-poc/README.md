# Story POC: explain a concept as a narrated short film

Voice, pictures that move on the spoken word, and captions that follow it. `cache` and `sql` end with one check question. The live player and the MP4 come from the same drawing.

| Story | Style | Length |
|---|---|---|
| `cache`: why caches go stale | A tale with characters: a milk stall and a warehouse | 1:32 |
| `sql`: SQL and NoSQL, and when to use each | For engineers: one real order followed through tables, queries, a transaction, a document and partitions | 2:19 |
| `index`: what a database index is | Minimal. No drawing code: a model wrote the scenes as data and ready-made parts draw them | 1:16 |
| `engine`: how the planned story engine works | Same parts. Written by a coding agent from our own measurements | 1:32 |

```sh
node build.mjs sql          # sql-story.html
node build.mjs sql --video  # and sql-story.mp4
node build.mjs sql --sheet  # one frame per second in .build/sql/sheet, to review the story at a glance
node check.mjs index.story.json   # draws every scene without a voice, reports overlaps and text off the canvas
```

| File | Job |
|---|---|
| `<name>.story.js` | Title and narration. `{name}` marks a word so a picture can move when it is spoken. |
| `<name>.art.js` | The picture, the moves tied to those marks, and the check question. |
| `<name>.story.json` | Used instead of the two files above: scenes as data, in the format of `contract.md`. |
| `contract.md` | The instructions a model gets to write such a story. |
| `parts.js`, `parts.css` | The six parts: table, code, flow, steps, bars, pair. The accent marks only what the voice is explaining. |
| `player.js`, `player.html` | Shared player. `render(t)` draws any moment, for playback and for film frames. |
| `voice.py` | Pocket TTS, voice `michael`. |
| `build.mjs` | Voice, word times, page, film. |
| `check.mjs` | Layout check for any number of data stories. |

The SQL, its results and its error text in `sql` come from a run in PostgreSQL 19 (PGlite). The on-screen error is shortened. The MongoDB and Cassandra behaviour was checked in their documentation, not run.

`index` is the model's text, unedited. Run in PostgreSQL 19 (PGlite) with a million rows, the lookup read 9,346 pages without the index and 4 with it; the story says 10,000 and 4. `lower(email)` did force a full scan. For the query matching half the rows, the story says a full scan is usually cheaper: PostgreSQL rated the two almost equal and still used the city index.

**Transcribe the film before you trust it.** The voice can drop a short sentence: it swallowed "Orders." in `sql`, and the word timing did not report it. A speech-to-text pass found it.

**Runs only on brick for now.** Word times come from the aligner inside T3 Code's local speech files. A real feature needs its own copy.

**Not answered yet:** whether people learn from a story a model wrote alone. `cache` and `sql` were corrected by a coding agent looking at frames; `index` was not, but nothing checks its facts automatically. Nothing is connected to LearnHarness.
