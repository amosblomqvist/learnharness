# Story POC: explain a concept as a narrated short film

Voice, pictures that move on the spoken word, captions that highlight each word, then one check question. The live player and the MP4 come from the same drawing.

| Story | Style | Length |
|---|---|---|
| `cache`: why caches go stale | A tale with characters: a milk stall and a warehouse | 1:32 |
| `sql`: SQL and NoSQL, and when to use each | For engineers: one real order followed through tables, queries, a transaction, a document and partitions | 2:19 |

```sh
node build.mjs sql          # sql-story.html
node build.mjs sql --video  # and sql-story.mp4
node build.mjs sql --sheet  # one frame per second in .build/sql/sheet, to review the story at a glance
```

| File | Job |
|---|---|
| `<name>.story.js` | Title and narration. `{name}` marks a word so a picture can move when it is spoken. |
| `<name>.art.js` | The picture, the moves tied to those marks, and the check question. |
| `player.js`, `player.html` | Shared player. `render(t)` draws any moment, for playback and for film frames. |
| `voice.py` | Pocket TTS, voice `michael`. |
| `build.mjs` | Voice, word times, page, film. |

The SQL, its results and its error text in `sql` come from a run in PostgreSQL 19 (PGlite). The on-screen error is shortened. The MongoDB and Cassandra behaviour was checked in their documentation, not run.

**Transcribe the film before you trust it.** The voice can drop a short sentence: it swallowed "Orders." in `sql`, and the word timing did not report it. A speech-to-text pass found it.

**Runs only on brick for now.** Word times come from the aligner inside T3 Code's local speech files. A real feature needs its own copy.

**Not answered yet:** whether the tutor can write a good story by itself. Both were written and corrected by a coding agent looking at frames. Nothing is connected to LearnHarness.
